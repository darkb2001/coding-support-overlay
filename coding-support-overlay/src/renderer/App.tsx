import { useState, useEffect, useRef, useCallback, memo } from 'react'
import ReactMarkdown from 'react-markdown'
import AnnotationEditor from './AnnotationEditor'
import MeetingMode from './MeetingMode'
import SetupScreen, { type BridgeStatus } from './SetupScreen'
import OverlayIcon from './OverlayIcon'
import QuitButton from './QuitButton'
import { readOpacity, storedText, saveText } from './preferences'
import { buildCodingHistory, type HistoryMessage } from '../shared/coding-history'
import type { MeetingQuestion, MeetingAttachment, MeetingLanguage, MeetingStartSettings, MeetingModelSelection } from '../shared/meeting-prompt'

// Electron's draggable-region CSS property is not included in React's web types.
declare module 'react' {
  interface CSSProperties {
    WebkitAppRegion?: 'drag' | 'no-drag'
  }
}

interface Message {
  id: string
  role: 'user' | 'assistant'
  content: string
  isStreaming?: boolean
  isError?: boolean
  timestamp?: number
  hasScreenshot?: boolean
}

interface Session {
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

interface SessionSummary {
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

type AgentStatus = 'idle' | 'capturing' | 'thinking' | 'done' | 'error' | 'reset' | 'cancelled'

declare global {
  interface Window {
    api: {
      captureAndAsk: (question: string, history?: Array<{ role: 'user' | 'assistant'; content: string }>, requestId?: string) => Promise<void>
      captureForAnnotation: () => Promise<string | null>
      endAnnotation: () => Promise<boolean>
      sendAnnotatedScreenshot: (imageDataURL: string, question: string, history?: Array<{ role: 'user' | 'assistant'; content: string }>, requestId?: string) => Promise<void>
      askFollowUp: (question: string, options?: { history?: Array<{ role: 'user' | 'assistant'; content: string }>; imageToken?: string; requestId?: string }) => Promise<void>
      cancelRequest: (reason?: 'user' | 'switch') => Promise<boolean>
      readClipboard: () => Promise<string>
      readEditorContext: () => Promise<{ ok: boolean; error?: string; file?: string; language?: string; line?: number; selected?: boolean; code?: string; truncated?: boolean; diagnostics?: Array<{ severity: string; message: string; line: number }> }>
      listDisplays: () => Promise<Array<{ id: string; label: string; primary: boolean; width: number; height: number }>>
      setCaptureDisplay: (displayId: string | null) => Promise<boolean>
      toggleFocusable: (focused: boolean) => Promise<void>
      resetSession: () => Promise<void>
      setMinimized: (minimized: boolean) => Promise<void>
      hideOverlay: () => Promise<void>
      quitApp: () => Promise<void>
      setLayout: (layout: 'setup' | 'live' | 'coding') => Promise<void>
      clearAllData: () => Promise<boolean>
      bridge: {
        models: (input: { apiKey: string; provider: string; model: string; visionModel?: string; visionFallbackModel?: string; apiBaseUrl: string; visionSupported: boolean }) => Promise<{ ok: boolean; models?: string[]; error?: string }>
        status: () => Promise<{ ok: boolean; hasKey: boolean; verified: boolean; provider?: string; model?: string; visionModel?: string; visionFallbackModel?: string; apiBaseUrl?: string; visionSupported?: boolean; meetingSessions?: boolean; codingHistory?: boolean; editorContext?: boolean; unauthorized?: boolean; models?: string[] }>
        testConnection: (
          input: { apiKey: string; provider: string; model: string; visionModel?: string; visionFallbackModel?: string; apiBaseUrl: string; visionSupported: boolean },
          persist: boolean
        ) => Promise<{ ok: boolean; verified?: boolean; warning?: string; error?: string }>
      }
      session: {
        getAll: () => Promise<SessionSummary[]>
        getActiveId: () => Promise<string | null>
        load: (sessionId: string) => Promise<Session | null>
        createNew: () => Promise<Session>
        update: (sessionId: string, updates: any) => Promise<Session | null>
        delete: (sessionId: string) => Promise<boolean>
        clearAll: () => Promise<boolean>
        export: (sessionId: string) => Promise<string | null>
      }
      meeting: {
        start: (settings: MeetingStartSettings) => Promise<{ ok: boolean; error?: string; backend?: string; meetingId?: string; language?: MeetingLanguage; requiresRetest?: boolean }>
        models: () => Promise<{ ok: boolean; models?: string[]; model?: string; error?: string }>
        testModel: (model: string) => Promise<{ ok: boolean; token?: string; model?: string; latencyMs?: number; error?: string }>
        setModel: (meetingId: string, selection: MeetingModelSelection) => Promise<{ ok: boolean; error?: string; selection?: MeetingModelSelection }>
        setLanguage: (language: MeetingLanguage, meetingId: string) => Promise<{ ok: boolean; error?: string; language?: MeetingLanguage }>
        stop: (meetingId?: string) => Promise<{ ok: boolean; error?: string; exportPath?: string; meetingId?: string }>
        cancelHint: () => Promise<{ ok: boolean }>
        sendPcm: (meetingId: string, pcm: ArrayBuffer) => Promise<{ ok: boolean; error?: string }>
        sendUtterance: (wav: ArrayBuffer, ts: number) => Promise<{ ok: boolean; error?: string; queued?: boolean }>
        sendDraft: (wav: ArrayBuffer, ts: number) => Promise<{ ok: boolean }>
        onDraft: (cb: (u: { speaker: string; text: string; ts: number }) => void) => () => void
        capture: (meetingId: string) => Promise<{ ok: boolean; error?: string; attachment?: MeetingAttachment }>
        discardImage: (meetingId: string, imageId: string) => Promise<{ ok: boolean }>
        requestHint: (prompt: MeetingQuestion) => Promise<{ ok: boolean; error?: string; cancelled?: boolean }>
        history: () => Promise<Array<{ id: string; title: string; createdAt: number; utterances: number; answers?: number; hasMarkdown: boolean }>>
        read: (id: string) => Promise<{ meta: { id: string; title: string }; utterances: Array<{ speaker: string; text: string; ts: number }>; answers?: Array<{ question?: string; reply: string; model?: string; kind: string; ts: number }> } | null>
        remove: (id: string) => Promise<boolean>
        openExport: (id: string) => Promise<boolean>
        clearAll: () => Promise<boolean>
        onHintShortcut: (cb: () => void) => () => void
        onAudioLevel: (cb: (level: number) => void) => () => void
        onTranscript: (cb: (u: { speaker: string; text: string; ts: number }) => void) => () => void
        onReplyHint: (cb: (res: { reply: string; model?: string; question?: string; partial?: boolean }) => void) => () => void
        onStatus: (cb: (status: string) => void) => () => void
        onError: (cb: (error: string) => void) => () => void
      }
      onChunk: (cb: (chunk: string | { requestId?: string; text: string }) => void) => () => void
      onScreenshotReady: (cb: (payload: { token: string | null; display?: string }) => void) => () => void
      onCaptureShortcut: (cb: () => void) => () => void
      onStatus: (cb: (status: string | { requestId?: string; status: string }) => void) => () => void
      onError: (cb: (error: string | { requestId?: string; error: string }) => void) => () => void
    }
  }
}

const NEW_MESSAGE_MARKER = '\x00NEW_MESSAGE\x00'

function newMessageId(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  } catch {
    // Fall through to a collision-resistant-enough local id.
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function isEditableTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && !!target.closest('input, textarea, select, [contenteditable="true"]')
}

function saveableMessages(messages: Message[]): Message[] {
  return messages.filter((message) => message.role === 'user' || message.content.trim())
}

// Cheap change detector for the append/stream-only coding transcript. Avoids
// writing the whole session twice (terminal flush + 1s autosave).
function savedFingerprint(messages: Message[]): string {
  const last = messages[messages.length - 1]
  return `${messages.length}:${last?.id ?? ''}:${last?.content.length ?? 0}:${last?.isStreaming ? 1 : 0}`
}

export default function App() {
  const [messages, setMessages] = useState<Message[]>([])
  const [status, setStatus] = useState<AgentStatus>('idle')
  const [inputValue, setInputValue] = useState('')
  const [isMinimized, setIsMinimized] = useState(false)
  const DEFAULT_CAPTURE_PROMPT = 'Analyze this coding problem and provide a clear solution with explanation.'
  const [capturePrompt, setCapturePrompt] = useState(() => storedText('coding-support.capture-prompt.v1', DEFAULT_CAPTURE_PROMPT))
  const [imageToken, setImageToken] = useState<{ token: string; display: string } | null>(null)
  // Text follow-ups are the fast path. A screenshot is opt-in per message so a
  // long vision request is never paid implicitly by every follow-up.
  const [sendImageWithFollowUp, setSendImageWithFollowUp] = useState(false)
  const [captureDisplay, setCaptureDisplay] = useState(() => storedText('coding-support.capture-display.v1', ''))
  const [displays, setDisplays] = useState<Array<{ id: string; label: string; primary: boolean; width: number; height: number }>>([])
  const [opacity, setOpacity] = useState(readOpacity)
  const [mode, setMode] = useState<'coding' | 'meeting'>(() => storedText('coding-support.mode.v1', 'meeting') === 'coding' ? 'coding' : 'meeting')
  const [meetingLive, setMeetingLive] = useState(false)
  useEffect(() => { saveText('coding-support.opacity.v1', String(opacity)) }, [opacity])
  useEffect(() => { saveText('coding-support.capture-prompt.v1', capturePrompt) }, [capturePrompt])
  useEffect(() => {
    saveText('coding-support.capture-display.v1', captureDisplay)
    const pending = window.api.setCaptureDisplay?.(captureDisplay || null)
    if (pending) void pending.catch(() => {})
  }, [captureDisplay])
  useEffect(() => {
    const pending = window.api.listDisplays?.()
    if (!pending) return
    void pending.then((list) => {
      const displays = Array.isArray(list) ? list : []
      setDisplays(displays)
      setCaptureDisplay((previous) => previous && !displays.some((display) => display.id === previous) ? '' : previous)
    }).catch(() => {})
  }, [])
  useEffect(() => { saveText('coding-support.mode.v1', mode); if (mode === 'coding') setMeetingLive(false) }, [mode])
  useEffect(() => {
    if (!isMinimized) void window.api.setLayout(mode === 'coding' ? 'coding' : meetingLive ? 'live' : 'setup')
  }, [mode, meetingLive, isMinimized])
  useEffect(() => {
    const onMinimize = () => setIsMinimized(true)
    window.addEventListener('overlay-minimized', onMinimize)
    return () => window.removeEventListener('overlay-minimized', onMinimize)
  }, [])
  // Debug log removed: prompt persistence is covered by localStorage above.
  const [showSettings, setShowSettings] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [bridge, setBridge] = useState<BridgeStatus>({ ok: false, hasKey: false, verified: false })
  const [showSetupManual, setShowSetupManual] = useState(false)
  
  // Session management states
  const [currentSession, setCurrentSession] = useState<Session | null>(null)
  const [allSessions, setAllSessions] = useState<SessionSummary[]>([])
  const [showSessionSidebar, setShowSessionSidebar] = useState(false)

  // Annotation states
  const [isAnnotating, setIsAnnotating] = useState(false)
  const [screenshotToAnnotate, setScreenshotToAnnotate] = useState<string | null>(null)
  const [annotationPrompt, setAnnotationPrompt] = useState('')

  const messagesEndRef = useRef<HTMLDivElement>(null)
  const messagesRef = useRef<HTMLDivElement>(null)
  const messagesStateRef = useRef<Message[]>(messages)
  const activeRequestIdRef = useRef<string | null>(null)
  const pendingAgentRef = useRef<Promise<void> | null>(null)
  const discardPendingRef = useRef<() => void>(() => {})
  const persistCurrentRef = useRef<() => Promise<void>>(async () => {})
  const persistAfterCommitRef = useRef(false)
  const windowFocusableRef = useRef(false)
  const lastSavedFingerprintRef = useRef('')
  const focusReleaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const stickToBottomRef = useRef(true)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const isProcessing = status === 'capturing' || status === 'thinking'

  useEffect(() => { messagesStateRef.current = messages }, [messages])
  // Terminal stream events request a save; it must run after the final
  // messages commit, otherwise the snapshot still has the streaming cursor.
  useEffect(() => {
    if (!persistAfterCommitRef.current) return
    persistAfterCommitRef.current = false
    void persistCurrentRef.current()
  }, [messages])
  useEffect(() => () => {
    if (focusReleaseTimerRef.current) clearTimeout(focusReleaseTimerRef.current)
  }, [])

  const scrollToBottom = useCallback(() => {
    // Instant follow avoids smooth-scroll events temporarily marking the user
    // as "reading up" and disabling auto-follow during a stream.
    messagesEndRef.current?.scrollIntoView({ block: 'end' })
  }, [])

  useEffect(() => {
    // Never steal the reading position while the user scrolls up during a stream.
    if (stickToBottomRef.current) scrollToBottom()
  }, [messages, scrollToBottom])

  const handleMessagesScroll = useCallback(() => {
    const element = messagesRef.current
    if (!element) return
    stickToBottomRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 60
  }, [])

  const forceScrollToBottom = useCallback(() => {
    stickToBottomRef.current = true
    requestAnimationFrame(() => scrollToBottom())
  }, [scrollToBottom])

  useEffect(() => {
    const off = window.api.onScreenshotReady?.((payload) => {
      setImageToken(payload.token ? { token: payload.token, display: payload.display ?? 'Screenshot' } : null)
      setSendImageWithFollowUp(false)
    })
    return () => off?.()
  }, [])

  // Load active session on mount
  useEffect(() => {
    const loadSession = async () => {
      const activeId = await window.api.session.getActiveId()
      if (activeId) {
        const session = await window.api.session.load(activeId)
        if (session) {
          console.log('[App] Loading session:', session.id, 'messages:', session.messages.length)
          // Sanitize message content and clear a stale stream cursor from a previous run.
          const sanitizedMessages = session.messages.map(m => ({
            ...m,
            isStreaming: false,
            content: typeof m.content === 'string' ? m.content : String(m.content || '')
          }))
          setCurrentSession(session)
          setMessages(sanitizedMessages)
          lastSavedFingerprintRef.current = savedFingerprint(saveableMessages(sanitizedMessages))
          setImageToken(null)
          setSendImageWithFollowUp(false)
        }
      }
      
      // If no active session, create new one
      if (!activeId) {
        const newSession = await window.api.session.createNew()
        setCurrentSession(newSession)
      }
      
      // Load all sessions for sidebar
      const sessions = await window.api.session.getAll()
      setAllSessions(sessions)
    }
    
    loadSession()
  }, [])

  // Auto-save messages to current session
  useEffect(() => {
    if (!currentSession || messages.length === 0) return
    const saveable = saveableMessages(messages)
    if (!saveable.length) return
    const fingerprint = savedFingerprint(saveable)
    if (fingerprint === lastSavedFingerprintRef.current) return

    const saveTimeout = setTimeout(async () => {
      if (fingerprint === lastSavedFingerprintRef.current) return
      const saved = await window.api.session.update(currentSession.id, {
        messages: saveable.map(m => ({
          ...m,
          timestamp: m.timestamp || Date.now()
        }))
      }).catch(() => null)
      if (saved) lastSavedFingerprintRef.current = fingerprint
      // Refresh session list with lightweight summaries.
      const sessions = await window.api.session.getAll()
      setAllSessions(sessions)
    }, 1000) // Debounce 1s

    return () => clearTimeout(saveTimeout)
  }, [messages, currentSession])

  // Poll bridge/provider readiness so a new user sees the setup gate promptly.
  useEffect(() => {
    let active = true
    const poll = async () => {
      const s = await window.api.bridge.status().catch(() => null)
      if (active && s) setBridge(s)
    }
    void poll()
    const timer = setInterval(poll, 5000)
    return () => { active = false; clearInterval(timer) }
  }, [])

  const setupRequired = !(bridge.ok && bridge.hasKey && bridge.verified)

  const handleVerified = useCallback(async (options?: { keepOpen?: boolean }) => {
    setShowSetupManual(!!options?.keepOpen)
    const s = await window.api.bridge.status().catch(() => null)
    if (s) setBridge(s)
  }, [])

  const persistCurrent = useCallback(async () => {
    if (!currentSession) return
    const snapshot = saveableMessages(messagesStateRef.current).map((message) => ({
      ...message,
      timestamp: message.timestamp || Date.now(),
      ...(message.isStreaming
        ? { isStreaming: false, content: message.content.trim() ? `${message.content}\n\n_(Đã dừng)_` : '' }
        : {})
    }))
    if (!snapshot.length) return
    const fingerprint = savedFingerprint(snapshot)
    if (fingerprint === lastSavedFingerprintRef.current) return
    const saved = await window.api.session.update(currentSession.id, { messages: snapshot }).catch(() => null)
    if (saved) {
      lastSavedFingerprintRef.current = fingerprint
      void window.api.session.getAll().then(setAllSessions).catch(() => {})
    }
  }, [currentSession])
  useEffect(() => { persistCurrentRef.current = persistCurrent }, [persistCurrent])

  useEffect(() => {
    // Batch stream chunks to reduce markdown re-renders. Ordering is preserved
    // because the pending buffer is flushed before status transitions.
    let pendingChunks = ''
    let flushTimer: ReturnType<typeof setTimeout> | undefined
    const flushChunks = () => {
      if (flushTimer) { clearTimeout(flushTimer); flushTimer = undefined }
      if (!pendingChunks) return
      const text = pendingChunks
      pendingChunks = ''
      setMessages((prev) => {
        const last = prev[prev.length - 1]
        if (last?.role === 'assistant' && last.isStreaming) {
          return [...prev.slice(0, -1), { ...last, content: last.content + text }]
        }
        return prev
      })
    }
    const scheduleFlush = () => {
      if (flushTimer) return
      flushTimer = setTimeout(() => { flushTimer = undefined; flushChunks() }, 80)
    }
    const discardPending = () => {
      if (flushTimer) clearTimeout(flushTimer)
      flushTimer = undefined
      pendingChunks = ''
    }

    discardPendingRef.current = discardPending
    const matchesRequest = (requestId?: string) => !requestId || requestId === activeRequestIdRef.current

    const removeChunk = window.api.onChunk((chunk) => {
      const payload = typeof chunk === 'string' ? { text: chunk } : chunk
      if (!matchesRequest(payload.requestId)) return
      if (payload.text === NEW_MESSAGE_MARKER) {
        flushChunks()
        setMessages((prev) => [
          ...prev,
          { id: newMessageId(), role: 'assistant', content: '', isStreaming: true }
        ])
        return
      }
      pendingChunks += payload.text
      scheduleFlush()
    })

    const removeStatus = window.api.onStatus((value) => {
      const payload = typeof value === 'string' ? { status: value } : value
      if (!matchesRequest(payload.requestId)) return
      const next = payload.status as AgentStatus
      setStatus(next)
      if (next === 'done' || next === 'cancelled' || next === 'error') flushChunks()
      if (next === 'done' || next === 'cancelled') {
        setMessages((prev) => {
          const last = prev[prev.length - 1]
          if (last?.isStreaming) {
            if (!last.content.trim()) return prev.slice(0, -1)
            const suffix = next === 'cancelled' ? '\n\n_(Đã dừng)_' : ''
            return [...prev.slice(0, -1), { ...last, isStreaming: false, content: last.content + suffix }]
          }
          return prev
        })
        activeRequestIdRef.current = null
        persistAfterCommitRef.current = true
        if (next === 'cancelled') setStatus('idle')
      }
      if (next === 'reset') {
        discardPending()
        activeRequestIdRef.current = null
        lastSavedFingerprintRef.current = ''
        setMessages([])
        setStatus('idle')
        setImageToken(null)
        setSendImageWithFollowUp(false)
        setIsAnnotating(false)
        setScreenshotToAnnotate(null)
        setAnnotationPrompt('')
      }
    })

    const removeError = window.api.onError((value) => {
      const payload = typeof value === 'string' ? { error: value } : value
      if (!matchesRequest(payload.requestId)) return
      discardPending()
      setStatus('error')
      const safeError = payload.error.replace(/[`>]/g, ' ').replace(/\s*\n+\s*/g, ' ').trim()
      setMessages((prev) => {
        const last = prev[prev.length - 1]
        if (last?.role === 'assistant' && last.isStreaming) {
          // Keep any useful partial answer visible; it is marked as an error so
          // it is never replayed as trusted conversation context.
          const note = `\n\n> ⚠️ **Lỗi:** ${safeError}`
          return [...prev.slice(0, -1), {
            ...last,
            isStreaming: false,
            isError: true,
            content: last.content.trim() ? last.content + note : `**Error:** ${safeError}`
          }]
        }
        return [
          ...prev,
          { id: newMessageId(), role: 'assistant', content: `**Error:** ${safeError}`, isError: true }
        ]
      })
      activeRequestIdRef.current = null
      persistAfterCommitRef.current = true
    })

    return () => {
      discardPending()
      discardPendingRef.current = () => {}
      removeChunk()
      removeStatus()
      removeError()
    }
  }, [])

  const handleCaptureAndAsk = useCallback(async (customPrompt?: string) => {
    if (isProcessing) return
    const prompt = (typeof customPrompt === 'string' && customPrompt.trim())
      ? customPrompt
      : capturePrompt
    if (prompt.length > 20000) {
      setNotice('Prompt quá dài (tối đa 20.000 ký tự). Thu gọn rồi thử lại.')
      return
    }

    const requestId = newMessageId()
    activeRequestIdRef.current = requestId
    forceScrollToBottom()
    setNotice(null)
    setMessages((prev) => [
      ...prev,
      { id: newMessageId(), role: 'user', content: `📸 ${prompt}`, timestamp: Date.now(), hasScreenshot: true }
    ])
    // A fresh capture is usually a new problem: prior turns only add prompt
    // tokens and time-to-first-token. Follow-ups still carry history.
    const pending = window.api.captureAndAsk(prompt, [], requestId)
    pendingAgentRef.current = pending
    inputRef.current?.blur()
    void window.api.toggleFocusable(false)
    try {
      await pending
    } catch {
      setNotice('Không gửi được yêu cầu chụp màn hình. Kiểm tra Bridge rồi thử lại.')
      if (activeRequestIdRef.current === requestId) activeRequestIdRef.current = null
    } finally {
      if (pendingAgentRef.current === pending) pendingAgentRef.current = null
    }
  }, [isProcessing, capturePrompt, forceScrollToBottom])

  // ⌘⇧S must use the persisted prompt/context and switch out of a non-live Meeting setup.
  const captureShortcutRef = useRef<() => void>(() => {})
  captureShortcutRef.current = () => {
    if (meetingLive || isProcessing) return
    if (isMinimized) {
      setIsMinimized(false)
      void window.api.setMinimized(false)
    }
    if (mode !== 'coding') setMode('coding')
    void handleCaptureAndAsk()
  }
  useEffect(() => {
    const off = window.api.onCaptureShortcut?.(() => captureShortcutRef.current())
    return () => off?.()
  }, [])

  const handleFollowUp = useCallback(async () => {
    const q = inputValue.trim()
    if (!q || isProcessing) return
    if (q.length > 20000) {
      setNotice('Câu hỏi quá dài (tối đa 20.000 ký tự). Thu gọn rồi thử lại.')
      return
    }
    const requestId = newMessageId()
    activeRequestIdRef.current = requestId
    const history = buildCodingHistory(messagesStateRef.current as HistoryMessage[])
    setInputValue('')
    setNotice(null)
    forceScrollToBottom()
    setMessages((prev) => [
      ...prev,
      { id: newMessageId(), role: 'user', content: q, timestamp: Date.now() }
    ])

    const includeImage = sendImageWithFollowUp && bridge.visionSupported !== false && !!imageToken?.token
    // One explicit image is attached per turn, never replayed by accident.
    setSendImageWithFollowUp(false)
    const pending = window.api.askFollowUp(q, {
      history,
      imageToken: includeImage ? imageToken!.token : undefined,
      requestId
    })
    pendingAgentRef.current = pending
    inputRef.current?.blur()
    void window.api.toggleFocusable(false)
    try {
      await pending
    } catch {
      setNotice('Không gửi được follow-up. Kiểm tra Bridge rồi thử lại.')
      if (activeRequestIdRef.current === requestId) activeRequestIdRef.current = null
    } finally {
      if (pendingAgentRef.current === pending) pendingAgentRef.current = null
    }
  }, [inputValue, isProcessing, imageToken, sendImageWithFollowUp, bridge.visionSupported, forceScrollToBottom])

  const handleStop = useCallback(async () => {
    await window.api.cancelRequest().catch(() => false)
  }, [])

  const handlePasteClipboard = useCallback(async () => {
    try {
      const text = await window.api.readClipboard()
      if (!text.trim()) { setNotice('Clipboard trống.'); return }
      setNotice(text.length >= 20000 ? 'Clipboard dài; đã lấy 20.000 ký tự đầu.' : null)
      setInputValue(text.slice(0, 20000))
    } catch {
      setNotice('Không đọc được clipboard.')
    }
  }, [])

  const handleReadEditorContext = useCallback(async () => {
    try {
      const context = await window.api.readEditorContext()
      if (!context.ok || !context.code?.trim()) {
        setNotice(context.error || 'Không có code trong editor. Mở file hoặc bôi đen đoạn code trước.')
        return
      }
      setNotice(null)
      const file = context.file || 'editor'
      const language = context.language || 'text'
      const heading = context.selected
        ? `Selected code · ${file} (${language})`
        : `Code around line ${context.line ?? '?'} · ${file} (${language})`
      const diagnostics = context.diagnostics?.length
        ? `Diagnostics:\n${context.diagnostics.map(item => `- [${item.severity}] line ${item.line}: ${item.message}`).join('\n')}`
        : ''
      const truncated = context.truncated ? '\n\n[Context was truncated to 16.000 characters.]' : ''
      const text = `${heading}\n\n\`\`\`${language}\n${context.code}\n\`\`\`${diagnostics ? `\n\n${diagnostics}` : ''}${truncated}`
      if (text.length > 20000) setNotice('Editor context quá dài; đã lấy 20.000 ký tự đầu. Bôi đen đoạn nhỏ hơn nếu cần đủ.')
      setInputValue(text.slice(0, 20000))
    } catch {
      setNotice('Không lấy được code từ Cursor. Kiểm tra Bridge rồi thử lại.')
    }
  }, [])

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        handleFollowUp()
      }
    },
    [handleFollowUp]
  )

  const handleReset = useCallback(async () => {
    activeRequestIdRef.current = null
    discardPendingRef.current()
    await window.api.cancelRequest('switch').catch(() => false)
    if (pendingAgentRef.current) await pendingAgentRef.current.catch(() => {})
    await persistCurrent()
    setImageToken(null)
    setSendImageWithFollowUp(false)
    stickToBottomRef.current = true
    await window.api.resetSession()

    // Create new session after reset
    if (currentSession) {
      const newSession = await window.api.session.createNew()
      setCurrentSession(newSession)
      setMessages([])
      lastSavedFingerprintRef.current = ''
      setAllSessions(await window.api.session.getAll())
    }
  }, [currentSession])

  const handleClearData = useCallback(async () => {
    if (!confirm('Xoá toàn bộ lịch sử chat và ảnh chụp tạm trên máy này?')) return
    activeRequestIdRef.current = null
    discardPendingRef.current()
    await window.api.cancelRequest('switch').catch(() => false)
    if (pendingAgentRef.current) await pendingAgentRef.current.catch(() => {})
    // Stop the autosave effect before deleting: a pending write must not race
    // the main's serialized clear operation.
    setMessages([])
    lastSavedFingerprintRef.current = ''
    setImageToken(null)
    setSendImageWithFollowUp(false)
    const cleared = await window.api.clearAllData()
    if (!cleared) {
      setNotice('Không xoá được toàn bộ dữ liệu. Kiểm tra quyền file rồi thử lại.')
      return
    }
    const newSession = await window.api.session.createNew()
    setCurrentSession(newSession)
    setAllSessions(await window.api.session.getAll())
    setShowSettings(false)
  }, [])

  const handleInputFocus = useCallback(() => {
    if (focusReleaseTimerRef.current) {
      clearTimeout(focusReleaseTimerRef.current)
      focusReleaseTimerRef.current = null
    }
    windowFocusableRef.current = true
    void window.api.toggleFocusable(true)
  }, [])

  const handleInputBlur = useCallback(() => {
    if (focusReleaseTimerRef.current) clearTimeout(focusReleaseTimerRef.current)
    focusReleaseTimerRef.current = setTimeout(() => {
      focusReleaseTimerRef.current = null
      // Only release a focus we actually took for text entry. Button-to-button
      // clicks must never reach the main process.
      if (windowFocusableRef.current && !isEditableTarget(document.activeElement)) {
        windowFocusableRef.current = false
        void window.api.toggleFocusable(false)
      }
    }, 100)
  }, [])

  // Session management handlers
  const handleLoadSession = useCallback(async (sessionId: string) => {
    activeRequestIdRef.current = null
    discardPendingRef.current()
    await window.api.cancelRequest('switch').catch(() => false)
    if (pendingAgentRef.current) await pendingAgentRef.current.catch(() => {})
    // The cancelled request's final status carries its old id and is ignored.
    setStatus('idle')
    await persistCurrent()
    const session = await window.api.session.load(sessionId)
    if (session) {
      // Sanitize message content and clear a stale stream cursor.
      const sanitizedMessages = session.messages.map(m => ({
        ...m,
        isStreaming: false,
        content: typeof m.content === 'string' ? m.content : String(m.content || '')
      }))
      setCurrentSession(session)
      setMessages(sanitizedMessages)
      lastSavedFingerprintRef.current = savedFingerprint(saveableMessages(sanitizedMessages))
      setImageToken(null)
      setSendImageWithFollowUp(false)
      stickToBottomRef.current = true
      setShowSessionSidebar(false)
    }
  }, [currentSession])

  const handleNewSession = useCallback(async () => {
    activeRequestIdRef.current = null
    discardPendingRef.current()
    await window.api.cancelRequest('switch').catch(() => false)
    if (pendingAgentRef.current) await pendingAgentRef.current.catch(() => {})
    setStatus('idle')
    await persistCurrent()
    const newSession = await window.api.session.createNew()
    setCurrentSession(newSession)
    setMessages([])
    lastSavedFingerprintRef.current = ''
    setImageToken(null)
    setSendImageWithFollowUp(false)
    stickToBottomRef.current = true
    setAllSessions(await window.api.session.getAll())
    setShowSessionSidebar(false)
  }, [currentSession])

  const handleDeleteSession = useCallback(async (sessionId: string) => {
    const success = await window.api.session.delete(sessionId)
    if (success) {
      const sessions = await window.api.session.getAll()
      setAllSessions(sessions)
      
      // If deleted current session, create new one
      if (currentSession?.id === sessionId) {
        await handleNewSession()
      }
    }
  }, [currentSession, handleNewSession])

  const handleExportSession = useCallback(async (sessionId: string) => {
    const jsonData = await window.api.session.export(sessionId)
    if (jsonData) {
      const blob = new Blob([jsonData], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `session-${sessionId}.json`
      a.click()
      URL.revokeObjectURL(url)
    }
  }, [])

  // Annotation handlers
  const handleCaptureForAnnotation = useCallback(async () => {
    if (isProcessing) return
    const imageDataURL = await window.api.captureForAnnotation()
    if (imageDataURL) {
      setScreenshotToAnnotate(imageDataURL)
      setAnnotationPrompt(capturePrompt)
      setIsAnnotating(true)
      void window.api.toggleFocusable(true)
    }
  }, [isProcessing, capturePrompt])

  const handleSaveAnnotation = useCallback(async (imageDataURL: string) => {
    if (!imageDataURL.startsWith('data:image/png;base64,') || imageDataURL.length > 17 * 1024 * 1024) {
      setNotice('Ảnh annotate không hợp lệ hoặc quá lớn. Vẽ lại vùng nhỏ hơn rồi thử lại.')
      return
    }
    // Add special prompt to focus on highlighted areas
    const enhancedPrompt = `${annotationPrompt || capturePrompt}\n\nPlease focus on the areas highlighted with rectangles in the image. These areas contain the most important information I need help with.`
    if (enhancedPrompt.length > 20000) {
      setNotice('Prompt annotate quá dài (tối đa 20.000 ký tự).')
      return
    }
    const requestId = newMessageId()
    activeRequestIdRef.current = requestId
    const history = buildCodingHistory(messagesStateRef.current as HistoryMessage[])

    setIsAnnotating(false)
    setScreenshotToAnnotate(null)
    void window.api.endAnnotation()
    void window.api.toggleFocusable(false)

    forceScrollToBottom()
    setMessages((prev) => [
      ...prev,
      { id: newMessageId(), role: 'user', content: `🖍️ Analyze the highlighted areas in this screenshot`, timestamp: Date.now(), hasScreenshot: true }
    ])
    const pending = window.api.sendAnnotatedScreenshot(imageDataURL, enhancedPrompt, history, requestId)
    pendingAgentRef.current = pending
    try {
      await pending
    } catch {
      setNotice('Không gửi được ảnh annotate. Kiểm tra Bridge rồi thử lại.')
      if (activeRequestIdRef.current === requestId) activeRequestIdRef.current = null
    } finally {
      if (pendingAgentRef.current === pending) pendingAgentRef.current = null
    }
  }, [annotationPrompt, capturePrompt, forceScrollToBottom])

  const handleCancelAnnotation = useCallback(() => {
    setIsAnnotating(false)
    setScreenshotToAnnotate(null)
    setAnnotationPrompt('')
    void window.api.endAnnotation()
    void window.api.toggleFocusable(false)
  }, [])

  const statusLabel: Record<string, string> = {
    capturing: 'Capturing screen...',
    thinking: 'Thinking...',
    cancelled: 'Stopped',
    done: 'Ready',
    error: 'Error',
    reset: 'Session reset',
    idle: 'Ready'
  }

  // Collapse only changes visibility. Unmounting MeetingMode would stop capture
  // and discard the active interview through its cleanup effect.
  return <>
    {isMinimized && (
      <div
        style={{
          width: '100%',
          height: '100%',
          background: 'var(--bg-primary)',
          borderRadius: 'var(--radius-lg)',
          border: '1px solid var(--border)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '0 14px',
          cursor: 'default',
          WebkitAppRegion: 'drag' as React.CSSProperties['WebkitAppRegion']
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: 16 }}>🤖</span>
          <span style={{ color: 'var(--text-secondary)', fontSize: 12 }}>{mode === 'meeting' ? 'Meeting Copilot' : 'Coding Support'}</span>
          <span title="ScreenCaptureKit may capture this overlay. ⌘⇧H to hide." style={{ color: '#fbbf24', fontSize: 10 }}>⚠ May be shared</span>
        </div>
        <div style={{ display: 'flex', gap: 6, WebkitAppRegion: 'no-drag' as React.CSSProperties['WebkitAppRegion'] }}>
          <QuitButton />
          <IconButton
            title="Expand"
            onClick={async () => {
              await window.api.setMinimized(false)
              setIsMinimized(false)
            }}
            icon={
              <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor">
                <path d="M2 4l4 4 4-4" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
            }
          />
        </div>
      </div>
    )}
    <div
      data-overlay-root="true"
      // Only text entry needs keyboard focus; buttons/copy/scroll must not pull
      // the overlay in front of the editor or meeting app.
      onMouseDownCapture={(event) => { if (isEditableTarget(event.target)) handleInputFocus() }}
      onFocusCapture={(event) => { if (isEditableTarget(event.target)) handleInputFocus() }}
      onBlurCapture={(event) => { if (isEditableTarget(event.target)) handleInputBlur() }}
      className={mode === 'meeting' ? `overlay-meeting ${meetingLive ? 'is-live' : 'is-setup'}` : undefined}
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        display: isMinimized ? 'none' : 'flex',
        flexDirection: 'column',
        background: mode === 'meeting' ? 'transparent' : `rgba(18, 18, 24, ${opacity})`,
        borderRadius: 'var(--radius-lg)',
        border: '1px solid rgba(99, 102, 241, 0.3)',
        overflow: 'hidden',
        boxShadow: '0 20px 60px rgba(0,0,0,0.6), 0 0 0 1px rgba(99,102,241,0.1)'
      }}
    >
      {mode === 'meeting' && !meetingLive && <header className="meeting-app-header">
        <div className="meeting-brand"><OverlayIcon name="spark" /><strong>Meeting Copilot</strong></div>
        <span className="meeting-drag-handle" title="Kéo để di chuyển cửa sổ"><OverlayIcon name="move" /> Kéo để di chuyển</span>
        <div className="meeting-header-actions">
          <button type="button" onClick={() => setMode('coding')}>Coding</button>
          <button type="button" onClick={() => setShowSetupManual(true)} title="Cấu hình provider & API key"><OverlayIcon name="settings" /> Provider</button>
          <button type="button" onClick={() => { void window.api.setMinimized(true); window.dispatchEvent(new Event('overlay-minimized')) }} title="Thu gọn thành thanh nhỏ"><OverlayIcon name="hide" /><span>Thu gọn</span></button>
          <QuitButton />
        </div>
      </header>}
      {/* Coding title bar */}
      {mode === 'coding' && <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '10px 12px',
          background: `rgba(28, 28, 36, ${opacity * 0.95})`,
          borderBottom: '1px solid rgba(255, 255, 255, 0.06)',
          cursor: 'default',
          WebkitAppRegion: 'drag' as React.CSSProperties['WebkitAppRegion'],
          flexShrink: 0
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            WebkitAppRegion: 'no-drag' as React.CSSProperties['WebkitAppRegion']
          }}
        >
          <button
            onClick={() => setMode('coding')}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 5,
              padding: '4px 9px',
              borderRadius: 7,
              border: '1px solid',
              borderColor: mode === 'coding' ? 'rgba(99,102,241,0.5)' : 'transparent',
              background: mode === 'coding' ? 'rgba(99,102,241,0.18)' : 'transparent',
              color: mode === 'coding' ? 'var(--accent-bright)' : 'var(--text-muted)',
              fontSize: 11.5,
              fontWeight: 600,
              cursor: 'pointer'
            }}
          >
            🤖 Coding
          </button>
          <button
            onClick={() => setMode('meeting')}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 5,
              padding: '4px 9px',
              borderRadius: 7,
              border: '1px solid',
              borderColor: 'transparent',
              background: 'transparent',
              color: 'var(--text-muted)',
              fontSize: 11.5,
              fontWeight: 600,
              cursor: 'pointer'
            }}
          >
            🎙️ Meeting
          </button>
          {mode === 'coding' && <StatusDot status={status} label={statusLabel[status] ?? status} />}
        </div>
        <div
          style={{
            display: 'flex',
            gap: 4,
            WebkitAppRegion: 'no-drag' as React.CSSProperties['WebkitAppRegion']
          }}
        >
          <IconButton
            title="Sessions"
            onClick={() => { setShowSessionSidebar((v) => !v); setShowSettings(false) }}
            icon={
              <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
                <path d="M2 4h12M2 8h12M2 12h12" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round"/>
              </svg>
            }
          />
          <IconButton
            title="Settings"
            onClick={() => { setShowSettings((v) => !v); setShowSessionSidebar(false) }}
            icon={
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="3"/>
                <path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 010 2.83 2 2 0 01-2.83 0l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83-2.83l.06-.06A1.65 1.65 0 004.68 15a1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 012.83-2.83l.06.06A1.65 1.65 0 009 4.68a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 2.83l-.06.06A1.65 1.65 0 0019.4 9a1.65 1.65 0 001.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z"/>
              </svg>
            }
          />
          <IconButton
            title="Reset session"
            onClick={handleReset}
            icon={
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="1 4 1 10 7 10"/>
                <path d="M3.51 15a9 9 0 102.13-9.36L1 10"/>
              </svg>
            }
          />
          <IconButton
            title="Minimize"
            onClick={async () => {
              setIsMinimized(true)
              await window.api.setMinimized(true)
            }}
            icon={
              <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor">
                <path d="M2 8l4-4 4 4" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
            }
          />
          <QuitButton />
        </div>
      </div>}

      {mode === 'coding' && <div
        role="note"
        title="Best-effort capture protection only. macOS ScreenCaptureKit can still capture this overlay in Teams, Zoom or Meet. Verify from another device before sharing."
        style={{ padding: '5px 12px', fontSize: 10, lineHeight: 1.4, color: '#fbbf24', background: 'rgba(251,191,36,0.07)', flexShrink: 0 }}
      >
        ⚠ Có thể hiện khi share màn hình (ScreenCaptureKit). ⌘⇧H để ẩn.
      </div>}
      {mode === 'coding' && bridge.ok && bridge.codingHistory === false && <div
        role="alert"
        style={{ padding: '5px 12px', fontSize: 10, lineHeight: 1.4, color: '#fca5a5', background: 'rgba(248,113,113,0.08)', flexShrink: 0 }}
      >
        Bridge cũ: follow-up chưa có context hội thoại và không lấy được code từ Cursor. Cài coding-support-bridge-1.0.14.vsix rồi Reload Cursor.
      </div>}

      {(setupRequired || showSetupManual) && (
        <SetupScreen status={bridge} onVerified={handleVerified} onClose={bridge.verified ? () => setShowSetupManual(false) : undefined} />
      )}

      {mode === 'meeting' && <MeetingMode opacity={opacity} onOpacity={setOpacity} onLiveChange={setMeetingLive} />}

      {mode === 'coding' && (
        <>
      {/* Settings panel */}
      {showSettings && (
        <div
          style={{
            padding: '10px 12px',
            background: `rgba(40, 40, 52, ${opacity * 0.9})`,
            borderBottom: '1px solid rgba(255, 255, 255, 0.06)',
            flexShrink: 0,
            maxHeight: '45vh',
            overflowY: 'auto',
            animation: 'fadeIn 0.15s ease'
          }}
        >
          <label style={{ fontSize: 11, color: 'var(--text-muted)', display: 'block', marginBottom: 4 }}>
            Default capture prompt (⌘⇧S)
          </label>
          <textarea
            value={capturePrompt}
            onChange={(e) => setCapturePrompt(e.target.value)}
            onFocus={handleInputFocus}
            onBlur={handleInputBlur}
            rows={2}
            style={{
              width: '100%',
              background: 'rgba(28, 28, 36, 0.85)',
              border: '1px solid rgba(99, 102, 241, 0.3)',
              borderRadius: 6,
              color: 'var(--text-primary)',
              fontSize: 11.5,
              padding: '6px 8px',
              resize: 'none',
              outline: 'none',
              lineHeight: 1.4
            }}
          />
          
          {/* Capture display selection for multi-monitor setups. */}
          <div style={{ marginTop: 10 }}>
            <label htmlFor="capture-display-select" style={{ fontSize: 11, color: 'var(--text-muted)', display: 'block', marginBottom: 4 }}>
              Màn hình chụp
            </label>
            <select
              id="capture-display-select"
              value={captureDisplay}
              onChange={(e) => setCaptureDisplay(e.target.value)}
              onFocus={handleInputFocus}
              onBlur={handleInputBlur}
              style={{
                width: '100%', background: 'rgba(28, 28, 36, 0.85)',
                border: '1px solid rgba(99, 102, 241, 0.3)', borderRadius: 6,
                color: 'var(--text-primary)', fontSize: 11.5, padding: '6px 8px', outline: 'none'
              }}
            >
              <option value="">Theo con trỏ chuột (khuyến nghị)</option>
              {displays.map((display) => (
                <option key={display.id} value={display.id}>
                  {display.label}{display.primary ? ' · màn hình chính' : ''} · {display.width}×{display.height}
                </option>
              ))}
            </select>
          </div>

          {/* Opacity slider */}
          <div style={{ marginTop: 12 }}>
            <label style={{ fontSize: 11, color: 'var(--text-muted)', display: 'block', marginBottom: 6 }}>
              Overlay Opacity: {Math.round(opacity * 100)}%
            </label>
            <input
              type="range"
              min="0.2"
              max="1.0"
              step="0.05"
              value={opacity}
              onChange={(e) => setOpacity(parseFloat(e.target.value))}
              style={{
                width: '100%',
                height: 4,
                borderRadius: 2,
                outline: 'none',
                appearance: 'none',
                background: `linear-gradient(to right, rgba(99,102,241,0.3) 0%, rgba(99,102,241,0.8) 100%)`,
                cursor: 'pointer'
              }}
            />
            <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4, fontSize: 10, color: 'var(--text-muted)' }}>
              <span>20% (see through)</span>
              <span>100% (opaque)</span>
            </div>
          </div>
          
          <div style={{ marginTop: 6, fontSize: 11, color: 'var(--text-muted)' }}>
            Shortcuts: <kbd style={{ background: 'var(--bg-secondary)', padding: '1px 4px', borderRadius: 3, border: '1px solid var(--border)', fontSize: 10 }}>⌘⇧S</kbd> capture &nbsp;
            <kbd style={{ background: 'var(--bg-secondary)', padding: '1px 4px', borderRadius: 3, border: '1px solid var(--border)', fontSize: 10 }}>⌘⇧H</kbd> hide/show
          </div>

          <button
            onClick={() => { setShowSetupManual(true); setShowSettings(false) }}
            style={{
              marginTop: 10, padding: '6px 10px', borderRadius: 6,
              border: '1px solid rgba(167,139,250,0.35)', background: 'rgba(167,139,250,0.12)',
              color: '#c4b5fd', fontSize: 11, fontWeight: 600, cursor: 'pointer', width: '100%'
            }}
          >
            🔑 Provider Setup (nhập key / Test Connection)
          </button>
          <button
            onClick={() => { void handleClearData() }}
            style={{
              marginTop: 6, padding: '6px 10px', borderRadius: 6,
              border: '1px solid rgba(248,113,113,0.35)', background: 'rgba(248,113,113,0.08)',
              color: '#fca5a5', fontSize: 11, fontWeight: 600, cursor: 'pointer', width: '100%'
            }}
          >
            🗑 Xoá lịch sử chat & ảnh chụp tạm
          </button>
        </div>
      )}

      {/* Session sidebar */}
      {showSessionSidebar && (
        <div className="session-sidebar">
          <div className="session-sidebar-head">
            <span className="session-sidebar-title">
              Sessions 🧵
            </span>
            <button type="button" className="session-new-btn" onClick={handleNewSession}>
              + New
            </button>
          </div>

          <div className="session-list">
            {allSessions.length === 0 && (
              <div className="session-empty">
                No sessions yet
              </div>
            )}
            {allSessions.map(session => (
              <div
                key={session.id}
                role="button"
                tabIndex={0}
                className={`session-row${session.id === currentSession?.id ? ' is-active' : ''}`}
                onClick={() => { void handleLoadSession(session.id) }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    void handleLoadSession(session.id)
                  }
                }}
              >
                <div className="session-row-main">
                  <div className="session-row-text">
                    <div className="session-row-title">
                      {session.title}
                    </div>
                    <div className="session-row-meta">
                      {session.messageCount} messages · {new Date(session.lastActive).toLocaleDateString()}
                    </div>
                  </div>
                  <div className="session-row-actions">
                    <button
                      type="button"
                      className="session-icon-btn"
                      onClick={(e) => {
                        e.stopPropagation()
                        handleExportSession(session.id)
                      }}
                      title="Export"
                      aria-label="Export session"
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      className="session-icon-btn is-danger"
                      onClick={(e) => {
                        e.stopPropagation()
                        if (confirm(`Delete session "${session.title}"?`)) {
                          handleDeleteSession(session.id)
                        }
                      }}
                      title="Delete"
                      aria-label="Delete session"
                    >
                      ×
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Messages */}
      <div
        ref={messagesRef}
        onScroll={handleMessagesScroll}
        style={{
          flex: 1,
          overflowY: 'auto',
          padding: '10px 10px 6px',
          display: 'flex',
          flexDirection: 'column',
          gap: 8
        }}
      >
        {messages.length === 0 && (
          <div
            style={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 10,
              color: 'var(--text-muted)',
              padding: '20px 0'
            }}
          >
            <div style={{ fontSize: 32, opacity: 0.6 }}>🖥️</div>
            <div style={{ fontSize: 12, textAlign: 'center', lineHeight: 1.6, maxWidth: 240 }}>
              Press <strong style={{ color: 'var(--accent-bright)' }}>Coding Support</strong> to capture
              the screen and get AI analysis.
              <br />
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                Shortcut: ⌘⇧S
              </span>
            </div>
          </div>
        )}
        {messages.map((msg) => (
          <MessageBubble key={msg.id} message={msg} />
        ))}
        {isProcessing && <TypingIndicator label={statusLabel[status]} />}
        <div ref={messagesEndRef} />
      </div>

      {/* Capture button */}
      <div
        style={{
          padding: '8px 10px 4px',
          borderTop: '1px solid var(--border-subtle)',
          flexShrink: 0
        }}
      >
        {/* Quick Actions */}
        <div style={{ display: 'flex', gap: 6, marginBottom: 6 }}>
          <QuickActionButton
            icon="🐛"
            label="Find Bug"
            disabled={isProcessing}
            onClick={() => handleCaptureAndAsk('Analyze this code and identify any bugs, errors, or potential issues. Explain what is wrong and how to fix it.')}
          />
          <QuickActionButton
            icon="🧪"
            label="Write Test"
            disabled={isProcessing}
            onClick={() => handleCaptureAndAsk('Write comprehensive test cases for this code. Include unit tests and edge cases.')}
          />
          <QuickActionButton
            icon="🖍️"
            label="Annotate"
            disabled={isProcessing}
            onClick={handleCaptureForAnnotation}
          />
        </div>

        <button
          onClick={() => { if (isProcessing) void handleStop(); else void handleCaptureAndAsk() }}
          style={{
            width: '100%',
            padding: '9px 12px',
            background: isProcessing
              ? 'rgba(248,113,113,0.12)'
              : 'linear-gradient(135deg, rgba(99,102,241,0.25), rgba(139,92,246,0.2))',
            border: `1px solid ${isProcessing ? 'rgba(248,113,113,0.4)' : 'rgba(99,102,241,0.4)'}`,
            borderRadius: 'var(--radius-sm)',
            color: isProcessing ? '#fca5a5' : 'var(--accent-bright)',
            fontSize: 12.5,
            fontWeight: 600,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 7,
            transition: 'all 0.15s ease',
            letterSpacing: '0.02em'
          }}
        >
          {isProcessing ? (
            <>
              <Spinner />
              <span>{statusLabel[status]}</span>
              <span style={{ opacity: 0.9 }}>· Dừng</span>
            </>
          ) : (
            <>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="3" width="18" height="18" rx="2"/>
                <circle cx="8.5" cy="8.5" r="1.5"/>
                <polyline points="21 15 16 10 5 21"/>
              </svg>
              Coding Support
            </>
          )}
        </button>
      </div>

      {/* Follow-up input */}
      <div
        style={{
          padding: '4px 10px 10px',
          flexShrink: 0
        }}
      >
        {notice && (
          <div role="status" style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 5, fontSize: 10.5, color: '#fbbf24' }}>
            <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>⚠ {notice}</span>
            <button type="button" onClick={() => setNotice(null)} style={{ background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 11 }}>×</button>
          </div>
        )}
        {imageToken && bridge.visionSupported !== false && (
          <div
            title={`Ảnh gần nhất: ${imageToken.display}. Mặc định follow-up chỉ gửi text để phản hồi nhanh; bật "Dùng ảnh này" khi cần model đọc lại ảnh.`}
            style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 5, fontSize: 10.5, color: '#c4b5fd' }}
          >
            <span>📎 Ảnh gần nhất</span>
            <label
              style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: isProcessing ? 'not-allowed' : 'pointer', color: sendImageWithFollowUp ? '#ddd6fe' : 'var(--text-muted)' }}
            >
              <input
                type="checkbox"
                aria-label="Dùng ảnh này"
                checked={sendImageWithFollowUp}
                disabled={isProcessing}
                onChange={(event) => setSendImageWithFollowUp(event.target.checked)}
                onFocus={handleInputFocus}
                onBlur={handleInputBlur}
                style={{ accentColor: '#8b5cf6', margin: 0 }}
              />
              Dùng ảnh này
            </label>
            <span style={{ color: 'var(--text-muted)' }}>{sendImageWithFollowUp ? '· gửi kèm' : '· text-only, nhanh hơn'}</span>
            <button
              type="button"
              onClick={() => { setImageToken(null); setSendImageWithFollowUp(false) }}
              style={{ marginLeft: 'auto', background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 11 }}
            >
              Bỏ
            </button>
          </div>
        )}
        <div
          style={{
            display: 'flex',
            gap: 6,
            alignItems: 'flex-end',
            background: `rgba(40, 40, 52, ${opacity * 0.95})`,
            border: '1px solid rgba(99, 102, 241, 0.3)',
            borderRadius: 'var(--radius-sm)',
            padding: '4px 4px 4px 10px',
            transition: 'border-color 0.15s'
          }}
        >
          <textarea
            ref={inputRef}
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
            onKeyDown={handleKeyDown}
            onFocus={handleInputFocus}
            onBlur={handleInputBlur}
            placeholder="Follow-up / dán code... (Enter to send)"
            disabled={isProcessing}
            rows={1}
            style={{
              flex: 1,
              background: 'transparent',
              border: 'none',
              outline: 'none',
              color: 'var(--text-primary)',
              fontSize: 12.5,
              resize: 'none',
              maxHeight: 80,
              overflowY: 'auto',
              paddingTop: 4,
              paddingBottom: 4,
              lineHeight: 1.5,
              cursor: isProcessing ? 'not-allowed' : 'text'
            }}
          />
          <button
            type="button"
            title="Lấy code/selection từ Cursor"
            onClick={() => void handleReadEditorContext()}
            disabled={isProcessing}
            style={{
              width: 28, height: 28, borderRadius: 6, border: 'none',
              background: 'transparent', color: 'var(--text-muted)',
              cursor: isProcessing ? 'not-allowed' : 'pointer', fontSize: 13,
              display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0
            }}
          >
            📄
          </button>
          <button
            type="button"
            title="Dán code từ clipboard"
            onClick={() => void handlePasteClipboard()}
            disabled={isProcessing}
            style={{
              width: 28, height: 28, borderRadius: 6, border: 'none',
              background: 'transparent', color: 'var(--text-muted)',
              cursor: isProcessing ? 'not-allowed' : 'pointer', fontSize: 13,
              display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0
            }}
          >
            📋
          </button>
          <button
            onClick={handleFollowUp}
            disabled={isProcessing || !inputValue.trim()}
            style={{
              width: 28,
              height: 28,
              borderRadius: 6,
              border: 'none',
              background:
                isProcessing || !inputValue.trim()
                  ? 'rgba(99,102,241,0.1)'
                  : 'rgba(99,102,241,0.4)',
              color:
                isProcessing || !inputValue.trim()
                  ? 'var(--text-muted)'
                  : 'var(--accent-bright)',
              cursor:
                isProcessing || !inputValue.trim() ? 'not-allowed' : 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
              transition: 'all 0.15s ease'
            }}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <line x1="22" y1="2" x2="11" y2="13"/>
              <polygon points="22 2 15 22 11 13 2 9 22 2"/>
            </svg>
          </button>
        </div>
      </div>

        </>
      )}

      {/* Annotation Editor overlay */}
      {isAnnotating && screenshotToAnnotate && (
        <AnnotationEditor
          imagePath={screenshotToAnnotate}
          onSave={handleSaveAnnotation}
          onCancel={handleCancelAnnotation}
        />
      )}
    </div>
  </>
}

const MessageBubble = memo(function MessageBubble({ message }: { message: Message }) {
  const isUser = message.role === 'user'
  const [copiedCode, setCopiedCode] = useState<string | null>(null)

  const copyToClipboard = useCallback((code: string, id: string) => {
    navigator.clipboard.writeText(code).then(() => {
      setCopiedCode(id)
      setTimeout(() => setCopiedCode(null), 2000)
    })
  }, [])

  return (
    <div
      style={{
        display: 'flex',
        justifyContent: isUser ? 'flex-end' : 'flex-start',
        animation: 'fadeIn 0.2s ease'
      }}
    >
      <div
        style={{
          maxWidth: '92%',
          background: isUser 
            ? 'rgba(99, 102, 241, 0.25)' 
            : message.isError ? 'rgba(248, 113, 113, 0.08)' : 'rgba(36, 36, 48, 0.85)',
          border: `1px solid ${isUser ? 'rgba(99,102,241,0.4)' : message.isError ? 'rgba(248,113,113,0.3)' : 'rgba(255, 255, 255, 0.1)'}`,
          borderRadius: isUser
            ? '10px 10px 3px 10px'
            : '10px 10px 10px 3px',
          padding: '8px 11px',
          color: isUser ? 'var(--accent-bright)' : 'var(--text-primary)',
          fontSize: 12.5,
          lineHeight: 1.55
        }}
      >
        {isUser ? (
          <span style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', wordBreak: 'break-word' }}>{String(message.content || '')}</span>
        ) : (
          <div className="md-content">
            <ReactMarkdown
              components={{
                // Never let an AI-provided link navigate the overlay away from the app.
                a: ({ href, children }) => (
                  <a
                    href={href}
                    title={href}
                    onClick={(event) => {
                      event.preventDefault()
                      if (href && /^https?:\/\//i.test(href)) window.open(href, '_blank', 'noopener')
                    }}
                    style={{ color: 'var(--accent-bright)', textDecoration: 'underline' }}
                  >
                    {children}
                  </a>
                ),
                // react-markdown v9 no longer supplies `inline` to code renderers.
                // Wrap block-level <pre> instead, leaving inline <code> untouched.
                pre: ({ node, children, ...rest }) => {
                  const code = (node?.children.flatMap((child) =>
                    child.type === 'element' && child.tagName === 'code'
                      ? child.children.map((part) => part.type === 'text' ? part.value : '')
                      : []
                  ).join('') ?? '').replace(/\n$/, '')
                  const codeId = `code-${message.id}-${node?.position?.start.offset ?? code}`
                  
                  return (
                    <div style={{ position: 'relative', margin: '8px 0' }}>
                      <button
                        onClick={(e) => {
                          e.stopPropagation()
                          copyToClipboard(code, codeId)
                        }}
                        onMouseEnter={(e) => {
                          const btn = e.currentTarget as HTMLButtonElement
                          if (copiedCode !== codeId) {
                            btn.style.background = 'rgba(99,102,241,0.35)'
                            btn.style.transform = 'scale(1.05)'
                          }
                        }}
                        onMouseLeave={(e) => {
                          const btn = e.currentTarget as HTMLButtonElement
                          if (copiedCode !== codeId) {
                            btn.style.background = 'rgba(99,102,241,0.2)'
                            btn.style.transform = 'scale(1)'
                          }
                        }}
                        style={{
                          position: 'absolute',
                          top: 8,
                          right: 8,
                          padding: '4px 8px',
                          background: copiedCode === codeId ? 'rgba(74, 222, 128, 0.2)' : 'rgba(99,102,241,0.2)',
                          border: `1px solid ${copiedCode === codeId ? 'rgba(74, 222, 128, 0.4)' : 'var(--border)'}`,
                          borderRadius: 4,
                          color: copiedCode === codeId ? '#4ade80' : 'var(--accent-bright)',
                          fontSize: 10,
                          fontWeight: 500,
                          cursor: 'pointer',
                          display: 'flex',
                          alignItems: 'center',
                          gap: 4,
                          transition: 'all 0.15s',
                          zIndex: 10,
                          userSelect: 'none'
                        }}
                      >
                        {copiedCode === codeId ? (
                          <>
                            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                              <polyline points="20 6 9 17 4 12"/>
                            </svg>
                            Copied
                          </>
                        ) : (
                          <>
                            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                              <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
                              <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>
                            </svg>
                            Copy
                          </>
                        )}
                      </button>
                      <pre {...rest} style={{ position: 'relative', paddingTop: 32 }}>
                        {children}
                      </pre>
                    </div>
                  )
                }
              }}
            >
              {String(message.content || '')}
            </ReactMarkdown>
            {message.isStreaming && (
              <span
                style={{
                  display: 'inline-block',
                  width: 6,
                  height: 13,
                  background: 'var(--accent)',
                  marginLeft: 1,
                  verticalAlign: 'text-bottom',
                  animation: 'blink 0.8s ease infinite',
                  borderRadius: 1
                }}
              />
            )}
          </div>
        )}
      </div>
    </div>
  )
})

function TypingIndicator({ label }: { label: string }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '2px 4px' }}>
      <div style={{ display: 'flex', gap: 3 }}>
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            style={{
              width: 5,
              height: 5,
              borderRadius: '50%',
              background: 'var(--accent)',
              animation: `pulse 1.2s ease ${i * 0.2}s infinite`
            }}
          />
        ))}
      </div>
      <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{label}</span>
    </div>
  )
}

function Spinner() {
  return (
    <div
      style={{
        width: 12,
        height: 12,
        border: '2px solid rgba(165,180,252,0.2)',
        borderTopColor: 'var(--accent-bright)',
        borderRadius: '50%',
        animation: 'spin 0.7s linear infinite',
        flexShrink: 0
      }}
    />
  )
}

function StatusDot({ status, label }: { status: AgentStatus; label: string }) {
  const colors: Record<string, string> = {
    idle: '#4ade80',
    done: '#4ade80',
    capturing: '#fb923c',
    thinking: '#818cf8',
    cancelled: '#fbbf24',
    error: '#f87171',
    reset: '#4ade80'
  }
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
      <div
        style={{
          width: 6,
          height: 6,
          borderRadius: '50%',
          background: colors[status] ?? '#94a3b8',
          animation:
            status === 'capturing' || status === 'thinking'
              ? 'pulse 1.2s ease infinite'
              : 'none',
          boxShadow: `0 0 4px ${colors[status] ?? '#94a3b8'}80`
        }}
      />
      <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>{label}</span>
    </div>
  )
}

function QuickActionButton({
  icon,
  label,
  onClick,
  disabled
}: {
  icon: string
  label: string
  onClick: () => void
  disabled: boolean
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      style={{
        flex: 1,
        padding: '6px 8px',
        background: disabled ? 'rgba(99,102,241,0.05)' : 'rgba(99,102,241,0.15)',
        border: `1px solid ${disabled ? 'rgba(99,102,241,0.1)' : 'rgba(99,102,241,0.3)'}`,
        borderRadius: 6,
        color: disabled ? 'var(--text-muted)' : 'var(--accent-bright)',
        fontSize: 11,
        fontWeight: 500,
        cursor: disabled ? 'not-allowed' : 'pointer',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 5,
        transition: 'all 0.15s ease'
      }}
      onMouseEnter={(e) => {
        if (!disabled) {
          ;(e.currentTarget as HTMLButtonElement).style.background = 'rgba(99,102,241,0.25)'
        }
      }}
      onMouseLeave={(e) => {
        if (!disabled) {
          ;(e.currentTarget as HTMLButtonElement).style.background = 'rgba(99,102,241,0.15)'
        }
      }}
    >
      <span style={{ fontSize: 13 }}>{icon}</span>
      <span>{label}</span>
    </button>
  )
}

function IconButton({
  icon,
  onClick,
  title
}: {
  icon: React.ReactNode
  onClick: () => void
  title: string
}) {
  return (
    <button
      title={title}
      onClick={onClick}
      style={{
        width: 24,
        height: 24,
        borderRadius: 5,
        border: 'none',
        background: 'transparent',
        color: 'var(--text-muted)',
        cursor: 'pointer',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        transition: 'background 0.1s, color 0.1s'
      }}
      onMouseEnter={(e) => {
        ;(e.currentTarget as HTMLButtonElement).style.background = 'var(--accent-hover)'
        ;(e.currentTarget as HTMLButtonElement).style.color = 'var(--text-primary)'
      }}
      onMouseLeave={(e) => {
        ;(e.currentTarget as HTMLButtonElement).style.background = 'transparent'
        ;(e.currentTarget as HTMLButtonElement).style.color = 'var(--text-muted)'
      }}
    >
      {icon}
    </button>
  )
}
