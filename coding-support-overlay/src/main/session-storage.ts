import { app } from 'electron'
import path from 'path'
import fs from 'fs/promises'
import { existsSync } from 'fs'

export interface Message {
  id: string
  role: 'user' | 'assistant'
  content: string
  timestamp: number
  isError?: boolean
  isStreaming?: boolean
  hasScreenshot?: boolean
}

export interface Session {
  id: string
  title: string
  createdAt: number
  lastActive: number
  messages: Message[]
  metadata?: {
    totalQuestions: number
    totalScreenshots: number
  }
}

export interface SessionSummary {
  id: string
  title: string
  createdAt: number
  lastActive: number
  messageCount: number
  metadata?: {
    totalQuestions: number
    totalScreenshots: number
  }
}

const SESSIONS_DIR = path.join(app.getPath('userData'), 'sessions')
const ACTIVE_SESSION_FILE = path.join(app.getPath('userData'), 'active-session.txt')
const MAX_MESSAGES = 5000
const MAX_MESSAGE_CHARS = 100_000
const MAX_TOTAL_CHARS = 10_000_000
const MAX_TITLE_CHARS = 200

// All mutations go through one queue. clearAllSessions() therefore cannot
// unlink a file while an earlier updateSession()/saveSession() is about to
// write it back (which previously resurrected deleted conversations).
let storageQueue: Promise<unknown> = Promise.resolve()

function withStorageLock<T>(task: () => Promise<T>): Promise<T> {
  const run = storageQueue.then(task, task)
  storageQueue = run.then(() => undefined, () => undefined)
  return run
}

function validSessionId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9]+$/i.test(value) && value.length <= 64
}

async function ensureSessionsDir(): Promise<void> {
  if (!existsSync(SESSIONS_DIR)) {
    await fs.mkdir(SESSIONS_DIR, { recursive: true, mode: 0o700 })
  }
  try { await fs.chmod(SESSIONS_DIR, 0o700) } catch { /* best effort */ }
}

async function writeFileAtomic(file: string, data: string): Promise<void> {
  const temp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`
  await fs.writeFile(temp, data, { encoding: 'utf-8', mode: 0o600 })
  try {
    await fs.rename(temp, file)
  } catch {
    // Windows can refuse rename over an existing file; fall back to a direct
    // write while still holding the storage lock.
    await fs.writeFile(file, data, { encoding: 'utf-8', mode: 0o600 })
    await fs.unlink(temp).catch(() => {})
  }
}

function generateSessionTitle(messages: Message[]): string {
  if (messages.length === 0) return 'New Session'
  const firstUserMsg = messages.find(m => m.role === 'user')
  if (!firstUserMsg) return 'New Session'
  const preview = firstUserMsg.content.slice(0, 40).trim()
  return preview.length < firstUserMsg.content.length ? `${preview}...` : preview
}

function normalizeMessage(value: unknown): Message | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Partial<Message>
  if ((raw.role !== 'user' && raw.role !== 'assistant')
    || typeof raw.content !== 'string'
    || typeof raw.id !== 'string' || !raw.id
    || typeof raw.timestamp !== 'number' || !Number.isFinite(raw.timestamp)) {
    return null
  }
  return {
    id: raw.id.slice(0, 64),
    role: raw.role,
    content: raw.content.slice(0, MAX_MESSAGE_CHARS),
    timestamp: raw.timestamp,
    ...(raw.isError === true ? { isError: true } : {}),
    ...(raw.isStreaming === true ? { isStreaming: true } : {}),
    ...(raw.hasScreenshot === true ? { hasScreenshot: true } : {})
  }
}

function normalizeSession(value: unknown, requestedId?: string): Session | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Partial<Session>
  const id = validSessionId(raw.id) ? raw.id : requestedId
  if (!id) return null
  const messages = (Array.isArray(raw.messages) ? raw.messages : [])
    .map(normalizeMessage)
    .filter((message): message is Message => !!message)
  const createdAt = typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now()
  const lastActive = typeof raw.lastActive === 'number' && Number.isFinite(raw.lastActive) ? raw.lastActive : createdAt
  const metadata = raw.metadata && typeof raw.metadata === 'object'
    ? {
        totalQuestions: Number.isFinite(raw.metadata.totalQuestions) ? Number(raw.metadata.totalQuestions) : 0,
        totalScreenshots: Number.isFinite(raw.metadata.totalScreenshots) ? Number(raw.metadata.totalScreenshots) : 0
      }
    : { totalQuestions: 0, totalScreenshots: 0 }
  return {
    id,
    title: typeof raw.title === 'string' ? raw.title.slice(0, MAX_TITLE_CHARS) : 'New Session',
    createdAt,
    lastActive,
    messages,
    metadata
  }
}

function normalizeMessages(value: unknown): Message[] | null {
  if (!Array.isArray(value)) return null
  const messages: Message[] = []
  for (const item of value) {
    const message = normalizeMessage(item)
    if (!message) return null
    messages.push(message)
  }
  // Over the caps, drop the oldest messages instead of refusing the whole save,
  // so new turns of a very long session are never silently lost.
  let total = messages.reduce((sum, message) => sum + message.content.length, 0)
  let drop = Math.max(0, messages.length - MAX_MESSAGES)
  for (let i = 0; i < drop; i++) total -= messages[i].content.length
  while (total > MAX_TOTAL_CHARS && drop < messages.length - 1) total -= messages[drop++].content.length
  return drop ? messages.slice(drop) : messages
}

async function saveSessionUnlocked(session: Session): Promise<void> {
  if (!validSessionId(session.id)) throw new Error('Invalid session id')
  await ensureSessionsDir()
  const sessionPath = path.join(SESSIONS_DIR, `${session.id}.json`)
  await writeFileAtomic(sessionPath, JSON.stringify(session, null, 2))
  await fs.writeFile(ACTIVE_SESSION_FILE, session.id, { encoding: 'utf-8', mode: 0o600 })
}

export async function saveSession(session: Session): Promise<void> {
  await withStorageLock(() => saveSessionUnlocked(session))
}

async function loadSessionUnlocked(sessionId: string): Promise<Session | null> {
  if (!validSessionId(sessionId)) return null
  const sessionPath = path.join(SESSIONS_DIR, `${sessionId}.json`)
  try {
    const data = await fs.readFile(sessionPath, 'utf-8')
    return normalizeSession(JSON.parse(data), sessionId)
  } catch (error) {
    console.error(`Failed to load session ${sessionId}:`, error)
    return null
  }
}

export async function loadSession(sessionId: string): Promise<Session | null> {
  return await loadSessionUnlocked(sessionId)
}

async function readAllSessions(): Promise<Session[]> {
  await ensureSessionsDir()
  try {
    const files = await fs.readdir(SESSIONS_DIR)
    const sessions: Session[] = []
    for (const file of files.filter(name => name.endsWith('.json'))) {
      const session = await loadSessionUnlocked(file.replace(/\.json$/, ''))
      if (session) sessions.push(session)
    }
    return sessions.sort((a, b) => b.lastActive - a.lastActive)
  } catch (error) {
    console.error('Failed to get all sessions:', error)
    return []
  }
}

export async function getAllSessions(): Promise<Session[]> {
  return await readAllSessions()
}

function summaryFromRaw(value: unknown, requestedId: string): SessionSummary | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Partial<Session>
  const id = validSessionId(raw.id) ? raw.id : requestedId
  const messages = Array.isArray(raw.messages) ? raw.messages : []
  const createdAt = typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now()
  const lastActive = typeof raw.lastActive === 'number' && Number.isFinite(raw.lastActive) ? raw.lastActive : createdAt
  return {
    id,
    title: typeof raw.title === 'string' ? raw.title.slice(0, MAX_TITLE_CHARS) : 'New Session',
    createdAt,
    lastActive,
    messageCount: messages.length,
    metadata: raw.metadata && typeof raw.metadata === 'object'
      ? {
          totalQuestions: Number.isFinite(raw.metadata.totalQuestions) ? Number(raw.metadata.totalQuestions) : 0,
          totalScreenshots: Number.isFinite(raw.metadata.totalScreenshots) ? Number(raw.metadata.totalScreenshots) : 0
        }
      : { totalQuestions: 0, totalScreenshots: 0 }
  }
}

// The sidebar only needs counts; parse metadata without normalizing every
// message body, then never ship those bodies over IPC.
export async function getSessionSummaries(): Promise<SessionSummary[]> {
  await ensureSessionsDir()
  try {
    const files = await fs.readdir(SESSIONS_DIR)
    const summaries: SessionSummary[] = []
    for (const file of files.filter(name => name.endsWith('.json'))) {
      const id = file.replace(/\.json$/, '')
      if (!validSessionId(id)) continue
      try {
        const raw = JSON.parse(await fs.readFile(path.join(SESSIONS_DIR, file), 'utf-8'))
        const summary = summaryFromRaw(raw, id)
        if (summary) summaries.push(summary)
      } catch {
        // Unreadable/corrupt session is skipped, not fatal for the sidebar.
      }
    }
    return summaries.sort((a, b) => b.lastActive - a.lastActive)
  } catch (error) {
    console.error('Failed to get session summaries:', error)
    return []
  }
}

export async function getActiveSessionId(): Promise<string | null> {
  try {
    if (!existsSync(ACTIVE_SESSION_FILE)) return null
    const sessionId = (await fs.readFile(ACTIVE_SESSION_FILE, 'utf-8')).trim()
    if (!validSessionId(sessionId) || !existsSync(path.join(SESSIONS_DIR, `${sessionId}.json`))) {
      await fs.unlink(ACTIVE_SESSION_FILE).catch(() => {})
      return null
    }
    return sessionId
  } catch (error) {
    console.error('Failed to read active session:', error)
    return null
  }
}

export async function createNewSession(): Promise<Session> {
  return await withStorageLock(async () => {
    const session: Session = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2),
      title: 'New Session',
      createdAt: Date.now(),
      lastActive: Date.now(),
      messages: [],
      metadata: { totalQuestions: 0, totalScreenshots: 0 }
    }
    await saveSessionUnlocked(session)
    return session
  })
}

export async function updateSession(
  sessionId: string,
  updates: {
    messages?: Message[]
    addMessage?: Message
    title?: string
  }
): Promise<Session | null> {
  if (!validSessionId(sessionId)) return null
  if (!updates || typeof updates !== 'object') return null
  return await withStorageLock(async () => {
    const session = await loadSessionUnlocked(sessionId)
    if (!session) return null

    if (updates.addMessage !== undefined) {
      const addMessage = normalizeMessage(updates.addMessage)
      if (!addMessage) {
        console.error('Rejected invalid addMessage payload')
        return null
      }
      session.messages.push(addMessage)
      session.metadata ??= { totalQuestions: 0, totalScreenshots: 0 }
      if (addMessage.role === 'user') {
        session.metadata.totalQuestions++
        if (addMessage.hasScreenshot) session.metadata.totalScreenshots++
      }
      if (session.messages.length === 2 && !updates.title) {
        session.title = generateSessionTitle(session.messages)
      }
    }

    if (updates.messages !== undefined) {
      const messages = normalizeMessages(updates.messages)
      if (!messages) {
        console.error('Rejected invalid messages payload')
        return null
      }
      session.messages = messages
      // The renderer saves the whole message list (not addMessage), so generate
      // the first title here too. Never overwrite a user-supplied title.
      if (updates.title === undefined && session.title === 'New Session') {
        const generated = generateSessionTitle(messages)
        if (generated !== 'New Session') session.title = generated
      }
    }

    if (updates.title !== undefined) {
      if (typeof updates.title !== 'string') return null
      session.title = updates.title.slice(0, MAX_TITLE_CHARS)
    }

    session.lastActive = Date.now()
    await saveSessionUnlocked(session)
    return session
  })
}

export async function deleteSession(sessionId: string): Promise<boolean> {
  if (!validSessionId(sessionId)) return false
  return await withStorageLock(async () => {
    try {
      await fs.unlink(path.join(SESSIONS_DIR, `${sessionId}.json`))
      const activeId = await getActiveSessionId()
      if (activeId === sessionId) await fs.unlink(ACTIVE_SESSION_FILE).catch(() => {})
      return true
    } catch (error) {
      console.error(`Failed to delete session ${sessionId}:`, error)
      return false
    }
  })
}

export async function clearAllSessions(): Promise<boolean> {
  return await withStorageLock(async () => {
    await ensureSessionsDir()
    let ok = true
    try {
      const files = await fs.readdir(SESSIONS_DIR)
      for (const file of files.filter(name => name.endsWith('.json'))) {
        try { await fs.unlink(path.join(SESSIONS_DIR, file)) }
        catch { ok = false }
      }
      try { await fs.unlink(ACTIVE_SESSION_FILE) } catch { /* already gone */ }
    } catch (error) {
      console.error('Failed to clear all sessions:', error)
      ok = false
    }
    return ok
  })
}

export async function exportSession(sessionId: string): Promise<string | null> {
  const session = await loadSession(sessionId)
  if (!session) return null
  return JSON.stringify(session, null, 2)
}
