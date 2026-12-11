import { app } from 'electron'
import path from 'path'
import fs from 'fs/promises'
import { existsSync } from 'fs'
import type { Utterance } from './suggester'

export interface MeetingMeta {
  id: string
  title: string
  createdAt: number
  jsonlPath: string
}

export interface MeetingAnswer {
  question?: string
  reply: string
  model?: string
  kind: 'meeting' | 'coding'
  ts: number
}

let meetingStorageQueue: Promise<unknown> = Promise.resolve()

function withMeetingStorageLock<T>(task: () => Promise<T>): Promise<T> {
  const run = meetingStorageQueue.then(task, task)
  meetingStorageQueue = run.then(() => undefined, () => undefined)
  return run
}

function meetingsDir(): string {
  return path.join(app.getPath('userData'), 'meetings')
}

function safeMeetingPath(meta: MeetingMeta): string {
  const dir = path.resolve(meetingsDir())
  const file = path.resolve(meta.jsonlPath)
  if (path.dirname(file) !== dir || !/^[a-z0-9]+\.jsonl$/i.test(path.basename(file))) {
    throw new Error('Invalid meeting path')
  }
  return file
}

async function ensureDir(): Promise<void> {
  const dir = meetingsDir()
  if (!existsSync(dir)) {
    await fs.mkdir(dir, { recursive: true, mode: 0o700 })
  }
  try { await fs.chmod(dir, 0o700) } catch { /* best effort */ }
}

export async function createMeeting(): Promise<MeetingMeta> {
  await ensureDir()
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8)
  const jsonlPath = path.join(meetingsDir(), `${id}.jsonl`)
  const meta: MeetingMeta = {
    id,
    title: `Meeting ${new Date().toLocaleString()}`,
    createdAt: Date.now(),
    jsonlPath
  }
  // Header line so the file is self-describing
  await fs.writeFile(jsonlPath, JSON.stringify({ type: 'meta', ...meta }) + '\n', { encoding: 'utf-8', mode: 0o600 })
  return meta
}

export async function appendUtterance(meta: MeetingMeta, u: Utterance): Promise<void> {
  const line = JSON.stringify({ type: 'utterance', ...u }) + '\n'
  await withMeetingStorageLock(async () => {
    const file = safeMeetingPath(meta)
    // Do not recreate a meeting that was deleted while a late transcript
    // final was still in flight.
    try { await fs.access(file) } catch { return }
    await fs.appendFile(file, line, 'utf-8')
  })
}

// AI answers are part of the interview record, not just renderer state.
export async function appendAnswer(meta: MeetingMeta, answer: MeetingAnswer): Promise<void> {
  const line = JSON.stringify({ type: 'answer', ...answer }) + '\n'
  await withMeetingStorageLock(async () => {
    const file = safeMeetingPath(meta)
    // A late answer after the user deleted the meeting must not recreate a
    // header-less log. Deletion and append are serialized by this lock.
    try { await fs.access(file) } catch { return }
    await fs.appendFile(file, line, 'utf-8')
  })
}

/**
 * Export the meeting log as readable Markdown next to the .jsonl file.
 * Returns the path to the generated .md file.
 */
export async function exportMarkdown(meta: MeetingMeta): Promise<string> {
  return await withMeetingStorageLock(async () => {
  const jsonlPath = safeMeetingPath(meta)
  let raw = ''
  try {
    raw = await fs.readFile(jsonlPath, 'utf-8')
  } catch {
    raw = ''
  }

  const lines = raw.split('\n').filter(Boolean)
  const utterances: Utterance[] = []
  const answers: MeetingAnswer[] = []
  for (const line of lines) {
    try {
      const obj = JSON.parse(line)
      if (obj.type === 'utterance') {
        utterances.push({ speaker: obj.speaker, text: obj.text, ts: obj.ts })
      } else if (obj.type === 'answer' && typeof obj.reply === 'string') {
        answers.push({
          question: typeof obj.question === 'string' ? obj.question : undefined,
          reply: obj.reply,
          model: typeof obj.model === 'string' ? obj.model : undefined,
          kind: obj.kind === 'coding' ? 'coding' : 'meeting',
          ts: typeof obj.ts === 'number' ? obj.ts : 0
        })
      }
    } catch {
      // skip malformed line
    }
  }

  const body = utterances
    .sort((a, b) => a.ts - b.ts)
    .map((u) => {
      const time = new Date(u.ts).toLocaleTimeString()
      return `- **[${time}] ${u.speaker}:** ${u.text}`
    })
    .join('\n')

  const answerBody = answers
    .sort((a, b) => a.ts - b.ts)
    .map((answer, index) => {
      const time = answer.ts ? new Date(answer.ts).toLocaleTimeString() : ''
      const meta = [time, answer.kind === 'coding' ? 'Coding / ảnh' : 'Answer', answer.model].filter(Boolean).join(' · ')
      const question = answer.question ? `**Q:** ${answer.question}\n\n` : ''
      return `### ${index + 1}. ${meta}\n\n${question}${answer.reply}`
    })
    .join('\n\n---\n\n')

  const md =
    `# ${meta.title}\n\n` +
    `Created: ${new Date(meta.createdAt).toLocaleString()}\n\n` +
    `## Transcript\n\n${body || '_(empty)_'}\n\n` +
    `## AI answers / Câu trả lời\n\n${answerBody || '_(empty)_'}\n`

  const mdPath = jsonlPath.replace(/\.jsonl$/, '.md')
  await fs.writeFile(mdPath, md, { encoding: 'utf-8', mode: 0o600 })
  return mdPath
  })
}

export interface MeetingSummary {
  id: string
  title: string
  createdAt: number
  utterances: number
  answers: number
  hasMarkdown: boolean
}

// List stored meetings newest-first, reading only the header line of each log.
export async function listMeetings(): Promise<MeetingSummary[]> {
  await ensureDir()
  const entries = await fs.readdir(meetingsDir()).catch(() => [] as string[])
  const meetings: MeetingSummary[] = []
  for (const name of entries) {
    if (!name.endsWith('.jsonl')) continue
    const jsonlPath = path.join(meetingsDir(), name)
    try {
      const raw = await fs.readFile(jsonlPath, 'utf-8')
      const lines = raw.split('\n').filter(Boolean)
      let meta: Partial<MeetingMeta> = {}
      let utterances = 0
      let answers = 0
      for (const line of lines) {
        try {
          const obj = JSON.parse(line)
          if (obj.type === 'meta') meta = obj
          else if (obj.type === 'utterance') utterances++
          else if (obj.type === 'answer') answers++
        } catch {
          // skip malformed line
        }
      }
      const id = name.replace(/\.jsonl$/, '')
      const createdAt = typeof meta.createdAt === 'number' && Number.isFinite(meta.createdAt) ? meta.createdAt : 0
      meetings.push({
        id,
        title: typeof meta.title === 'string' ? meta.title : id,
        createdAt,
        utterances,
        answers,
        hasMarkdown: existsSync(jsonlPath.replace(/\.jsonl$/, '.md'))
      })
    } catch {
      // unreadable file: skip
    }
  }
  return meetings.sort((a, b) => b.createdAt - a.createdAt)
}

// Read one stored meeting back as an ordered transcript plus saved AI answers.
export async function readMeeting(id: string): Promise<{ meta: MeetingMeta; utterances: Utterance[]; answers: MeetingAnswer[] } | null> {
  if (!/^[a-z0-9]+$/i.test(id)) return null
  const jsonlPath = path.join(meetingsDir(), `${id}.jsonl`)
  let raw = ''
  try {
    raw = await fs.readFile(jsonlPath, 'utf-8')
  } catch {
    return null
  }
  let meta: MeetingMeta | null = null
  const utterances: Utterance[] = []
  const answers: MeetingAnswer[] = []
  for (const line of raw.split('\n').filter(Boolean)) {
    try {
      const obj = JSON.parse(line)
      if (obj.type === 'meta') meta = obj
      else if (obj.type === 'utterance') utterances.push({ speaker: obj.speaker, text: obj.text, ts: obj.ts })
      else if (obj.type === 'answer' && typeof obj.reply === 'string') {
        answers.push({
          question: typeof obj.question === 'string' ? obj.question : undefined,
          reply: obj.reply,
          model: typeof obj.model === 'string' ? obj.model : undefined,
          kind: obj.kind === 'coding' ? 'coding' : 'meeting',
          ts: typeof obj.ts === 'number' ? obj.ts : 0
        })
      }
    } catch {
      // skip malformed line
    }
  }
  if (!meta) return null
  const trustedMeta: MeetingMeta = {
    id,
    title: typeof meta.title === 'string' ? meta.title : id,
    createdAt: typeof meta.createdAt === 'number' && Number.isFinite(meta.createdAt) ? meta.createdAt : 0,
    jsonlPath
  }
  utterances.sort((a, b) => a.ts - b.ts)
  answers.sort((a, b) => a.ts - b.ts)
  return { meta: trustedMeta, utterances, answers }
}

export async function deleteMeeting(id: string): Promise<boolean> {
  if (!/^[a-z0-9]+$/i.test(id)) return false
  return await withMeetingStorageLock(async () => {
    try {
      await fs.rm(path.join(meetingsDir(), `${id}.jsonl`), { force: true })
      await fs.rm(path.join(meetingsDir(), `${id}.md`), { force: true })
      return true
    } catch {
      return false
    }
  })
}

export async function clearAllMeetings(): Promise<boolean> {
  return await withMeetingStorageLock(async () => {
    try {
      const dir = meetingsDir()
      const entries = await fs.readdir(dir).catch(() => [] as string[])
      let ok = true
      for (const name of entries) {
        if (!name.endsWith('.jsonl') && !name.endsWith('.md')) continue
        try { await fs.rm(path.join(dir, name), { force: true }) }
        catch { ok = false }
      }
      return ok
    } catch {
      return false
    }
  })
}
