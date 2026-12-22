import { app, BrowserWindow, ipcMain, globalShortcut, shell, session, systemPreferences, screen, clipboard, type Rectangle } from 'electron'
import path from 'path'
import fs from 'fs'
import { fileURLToPath } from 'url'
import { randomUUID } from 'crypto'
import dotenv from 'dotenv'
import { captureScreen, saveScreenshotBuffer, clearScreenshots } from './screenshot'
import { sendToAgent, sendFollowUp, resetAgent, checkBridge, testBridgeConnection, fetchEditorContext, type ProviderConfigInput, type CodingTurn } from './cursor-agent'
import { buildCodingHistory } from '../shared/coding-history'
import {
  loadSession,
  getSessionSummaries,
  getActiveSessionId,
  createNewSession,
  updateSession,
  deleteSession,
  clearAllSessions,
  exportSession
} from './session-storage'
import { registerMeetingHandlers, stopMeetingCapture, stopMeeting, meetingActive } from './meeting'
import { discoverProviderModels } from './provider-models'
import { finishShutdown } from './app-shutdown'

let hideFromCapture: (() => boolean) | null = null

// Optional native macOS capture hint; ScreenCaptureKit can bypass it.
if (process.platform === 'darwin') {
  try {
    const nativeAddon = require('../../build/Release/hide_capture.node')
    if (typeof nativeAddon.hideFromCapture === 'function') {
      hideFromCapture = nativeAddon.hideFromCapture
      console.log('[Main] Optional native capture hint loaded')
    }
  } catch {
    // Optional addon; setContentProtection is the supported fallback.
    console.log('[Main] Optional native capture hint not installed')
  }
}

// Try loading .env from multiple possible locations
const envPaths = [
  path.join(process.cwd(), '.env'),
  path.join(app.getAppPath(), '.env'),
  path.join(path.dirname(process.execPath), '.env')
]
for (const envPath of envPaths) {
  const result = dotenv.config({ path: envPath })
  if (!result.error) break
}

const __dirname = path.dirname(fileURLToPath(import.meta.url))

let mainWindow: BrowserWindow | null = null
let isProcessing = false

// No total budget: a long answer that keeps streaming is never cut off. The
// first-token window also covers capture, bridge model fallbacks and silent
// reasoning; after that, only a stream that goes quiet is aborted.
const FIRST_TOKEN_TIMEOUT_MS = 180_000
const REQUEST_IDLE_TIMEOUT_MS = 120_000
const CAPTURE_TIMEOUT_MS = 10_000
let captureQueue: Promise<unknown> = Promise.resolve()

function enqueueCapture<T>(task: () => Promise<T>): Promise<T> {
  const run = captureQueue.then(task, task)
  captureQueue = run.then(() => undefined, () => undefined)
  return run
}

interface ActiveAgentRequest {
  id: string
  kind: 'capture' | 'follow-up' | 'annotated'
  controller: AbortController
  timer: ReturnType<typeof setTimeout>
  streaming: boolean
}

let activeRequest: ActiveAgentRequest | null = null
let annotationCapture: AbortController | null = null
let annotationGeneration = 0
let lastScreenshot: { token: string; path: string; displayName: string } | null = null
let annotationBounds: Rectangle | null = null
let annotationSourcePath: string | null = null
let preferredDisplayId: string | null = null
let currentLayout: 'setup' | 'live' | 'coding' = 'setup'

function sendToRenderer(channel: string, payload: unknown): void {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload)
}

const isOwner = (event: Electron.IpcMainInvokeEvent) => event.sender === mainWindow?.webContents

function isValidSessionId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9]+$/i.test(value) && value.length <= 64
}

function isValidRequestId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(value)
}

function beginAgentRequest(kind: ActiveAgentRequest['kind'], clientRequestId?: unknown): ActiveAgentRequest | null {
  // Annotation capture and an open editor are not tracked as agent requests but
  // must still block concurrent model calls.
  if (activeRequest || isProcessing || annotationBounds) return null
  const request: ActiveAgentRequest = {
    id: isValidRequestId(clientRequestId) ? clientRequestId : randomUUID(),
    kind,
    controller: new AbortController(),
    timer: setTimeout(() => request.controller.abort('timeout'), FIRST_TOKEN_TIMEOUT_MS),
    streaming: false
  }
  activeRequest = request
  isProcessing = true
  return request
}

function endAgentRequest(request: ActiveAgentRequest): void {
  clearTimeout(request.timer)
  if (activeRequest === request) activeRequest = null
  isProcessing = false
}

function abortReason(signal: AbortSignal): string {
  const reason = signal.reason
  if (typeof reason === 'string') return reason
  if (reason instanceof Error) return reason.message
  return 'aborted'
}

function requestCallbacks(request: ActiveAgentRequest) {
  const live = () => activeRequest === request && !request.controller.signal.aborted
  return {
    onChunk: (text: string) => {
      if (!live()) return
      if (request.streaming) request.timer.refresh()
      else {
        request.streaming = true
        clearTimeout(request.timer)
        request.timer = setTimeout(() => request.controller.abort('timeout'), REQUEST_IDLE_TIMEOUT_MS)
      }
      sendToRenderer('response-chunk', { requestId: request.id, text })
    },
    onStatus: (status: string) => { if (live()) sendToRenderer('agent-status', { requestId: request.id, status }) },
    onError: (error: string) => { if (live()) sendToRenderer('agent-error', { requestId: request.id, error }) }
  }
}

function reportAbort(request: ActiveAgentRequest): void {
  const reason = abortReason(request.controller.signal)
  if (reason === 'timeout') {
    sendToRenderer('agent-error', { requestId: request.id, error: `Quá ${(request.streaming ? REQUEST_IDLE_TIMEOUT_MS : FIRST_TOKEN_TIMEOUT_MS) / 1000} giây model không trả thêm nội dung. Yêu cầu đã dừng; bạn có thể hỏi lại.` })
  } else if (reason === 'user') {
    sendToRenderer('agent-status', { requestId: request.id, status: 'cancelled' })
  } else if (reason === 'switch') {
    // Session switching is not a user-visible stop; the renderer already swapped
    // sessions and must not mark the new conversation as cancelled.
    sendToRenderer('agent-status', { requestId: request.id, status: 'idle' })
  } else if (reason === 'reload') {
    sendToRenderer('agent-status', { requestId: request.id, status: 'idle' })
  } else if (reason === 'quit') {
    // No renderer update needed.
  }
}

async function withOverlayHidden<T>(task: () => Promise<T>): Promise<T> {
  const window = mainWindow
  const wasVisible = !!window && !window.isDestroyed() && window.isVisible()
  if (!window || !wasVisible) return task()
  window.hide()
  try {
    // Give the compositor time to remove the overlay from the captured frame.
    await new Promise((resolve) => setTimeout(resolve, 180))
    return await task()
  } finally {
    if (!window.isDestroyed() && mainWindow === window) {
      applyCaptureProtection(window)
      window.showInactive()
    }
  }
}

async function captureSafely(displayId?: string, signal?: AbortSignal): Promise<Awaited<ReturnType<typeof captureScreen>>> {
  if (signal?.aborted) throw new Error('Đã dừng chụp màn hình.')
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  const capture = enqueueCapture(() => captureScreen(displayId))
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Chụp màn hình quá 10 giây. Kiểm tra quyền Screen Recording rồi thử lại.')), CAPTURE_TIMEOUT_MS)
    })
    const aborted = new Promise<never>((_, reject) => {
      if (!signal) return
      if (signal.aborted) { reject(new Error('Đã dừng chụp màn hình.')); return }
      onAbort = () => reject(new Error('Đã dừng chụp màn hình.'))
      signal.addEventListener('abort', onAbort, { once: true })
    })
    return await Promise.race([capture, timeout, aborted])
  } catch (error) {
    // A late desktopCapturer result must not leave an unreferenced PNG behind.
    void capture.then((shot) => { try { fs.unlinkSync(shot.path) } catch { /* already gone */ } }).catch(() => {})
    throw error
  } finally {
    clearTimeout(timer)
    if (signal && onAbort) signal.removeEventListener('abort', onAbort)
  }
}

function cacheScreenshot(capture: Awaited<ReturnType<typeof captureScreen>>): void {
  lastScreenshot = { token: randomUUID(), path: capture.path, displayName: capture.displayName }
  sendToRenderer('screenshot-ready', { token: lastScreenshot.token, display: capture.displayName })
}

function cachedImage(token?: unknown): string | undefined {
  if (!lastScreenshot || typeof token !== 'string' || token !== lastScreenshot.token) return undefined
  return lastScreenshot.path
}

function beginAnnotationMode(displayId?: string): void {
  const window = mainWindow
  if (!window || window.isDestroyed() || annotationBounds) return
  const displays = screen.getAllDisplays()
  const display = displays.find((item) => String(item.id) === String(displayId))
    ?? screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  annotationBounds = window.getBounds()
  window.setBounds(display.workArea)
  try {
    window.setFocusable(true)
    window.focus()
  } catch {
    // Best effort; drawing still works without keyboard focus.
  }
}

function endAnnotationMode(): void {
  if (annotationSourcePath) {
    try { fs.unlinkSync(annotationSourcePath) } catch { /* may already be gone */ }
    annotationSourcePath = null
  }
  const window = mainWindow
  if (!window || window.isDestroyed() || !annotationBounds) { annotationBounds = null; return }
  window.setBounds(annotationBounds)
  annotationBounds = null
  try {
    window.setFocusable(false)
    // Give focus back to Cursor/previous app instead of leaving a keyless
    // always-on-top panel active after annotation.
    window.blur()
  } catch { /* window may be closing */ }
  applyCaptureProtection(window)
}

function normalizeRequestHistory(value: unknown): CodingTurn[] {
  return buildCodingHistory(Array.isArray(value) ? value as Array<{ role: 'user' | 'assistant'; content: string }> : [])
}

function reportCaptureError(error: unknown): void {
  endAnnotationMode()
  sendToRenderer('agent-error', { error: toErrorMessage(error) })
}

function toErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  if (typeof err === 'string') return err
  try {
    const s = String(err)
    // Electron/macOS native errors often stringify to "[object Object]" — provide context
    if (s === '[object Object]') {
      return JSON.stringify(err) ?? 'Native error (check macOS Screen Recording permission)'
    }
    return s
  } catch {
    return 'Unexpected error'
  }
}

function applyCaptureProtection(window: BrowserWindow): void {
  if (window.isDestroyed()) return

  // Best-effort only: macOS ScreenCaptureKit can still capture protected windows.
  // Built-in protection must not depend on the optional native addon loading.
  if (process.platform === 'darwin' || process.platform === 'win32') {
    try {
      window.setContentProtection(true)
    } catch (err) {
      console.error('[Privacy] Could not apply content protection:', err)
    }
  }

  if (hideFromCapture) {
    try {
      if (!hideFromCapture()) console.warn('[Privacy] Native capture hint was not applied')
    } catch (err) {
      console.error('[Privacy] Optional native capture hint failed:', err)
      hideFromCapture = null // Avoid retrying a broken addon on every show/reload.
    }
  }
}

function createWindow(): void {
  const window = new BrowserWindow({
    show: false, // Apply protection before exposing the first visible frame.
    width: Math.min(880, screen.getPrimaryDisplay().workAreaSize.width),
    height: Math.min(740, screen.getPrimaryDisplay().workAreaSize.height),
    minWidth: 380,
    minHeight: 50,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000', // Fully transparent background
    alwaysOnTop: true,
    focusable: false,
    resizable: true,
    skipTaskbar: false,
    hasShadow: true,
    // Removed vibrancy - it was blocking see-through transparency
    type: process.platform === 'darwin' ? 'panel' : undefined,  // Panel type on macOS = never steal activation
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false, // Hidden/collapsed calls must keep audio IPC and timers moving.
      sandbox: false
    }
  })

  mainWindow = window
  applyCaptureProtection(window)
  window.setAlwaysOnTop(true, 'floating', 999)
  window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })

  // Reapply hints across visibility changes without stealing keyboard focus.
  window.on('show', () => {
    if (window.isDestroyed()) return
    applyCaptureProtection(window)
    if (!annotationBounds) window.setFocusable(false)
  })
  window.on('restore', () => applyCaptureProtection(window))
  window.webContents.on('did-finish-load', () => {
    // A renderer reload cannot keep a full-screen annotation editor alive.
    annotationGeneration++
    annotationCapture?.abort('reload')
    annotationCapture = null
    activeRequest?.controller.abort('reload')
    endAnnotationMode()
    isProcessing = false
    applyCaptureProtection(window)
  })
  window.webContents.on('render-process-gone', (_event, details) => {
    console.error('[Lifecycle] render-process-gone', details.reason, details.exitCode)
    annotationGeneration++
    annotationCapture?.abort('reload')
    annotationCapture = null
    const request = activeRequest
    if (request) {
      request.controller.abort('reload')
      endAgentRequest(request)
    }
    endAnnotationMode()
    isProcessing = false
    if (meetingActive()) {
      // The recorder in the renderer is gone. Drain the main process audio and
      // save the meeting so a crashed renderer cannot leave an orphan session.
      void stopMeeting().then((result) => {
        if (!result.ok) console.error('[Lifecycle] Could not finish Meeting after renderer exit', result.error)
      })
    }
  })
  window.once('ready-to-show', () => {
    if (window.isDestroyed()) return
    applyCaptureProtection(window)
    if (!process.argv.includes('--hidden')) window.showInactive()
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    window.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    window.loadFile(path.join(__dirname, '../renderer/index.html'))
  }

  // A native close (Cmd+W / window button) hides the overlay; only the explicit
  // Quit button or Cmd+Q should terminate the background app. Never hide a live
  // meeting: it would keep recording without any visible control.
  window.on('close', (event) => {
    console.log('[Lifecycle] window close requested', { quitStarted, quitReady, meetingActive: meetingActive() })
    if (quitStarted || quitReady) return
    event.preventDefault()
    if (meetingActive()) {
      console.warn('[Lifecycle] close ignored while a meeting is active')
      window.showInactive()
      return
    }
    window.hide()
  })
  window.on('unresponsive', () => console.error('[Lifecycle] window unresponsive'))
  window.on('closed', () => {
    console.log('[Lifecycle] window closed')
    if (mainWindow === window) {
      endAnnotationMode()
      stopMeetingCapture()
      mainWindow = null
    }
  })
}

function registerGlobalShortcuts(): void {
  // Cmd+Shift+S — renderer decides whether Coding is active and uses the saved prompt.
  globalShortcut.register('CommandOrControl+Shift+S', () => {
    if (!mainWindow || mainWindow.isDestroyed() || annotationBounds || currentLayout === 'live') return
    // A hidden overlay stays hidden (no flicker mid-share); the capture still runs.
    mainWindow.webContents.send('coding:capture-shortcut')
  })

  // Cmd+Shift+M — request a meeting reply hint (renderer ignores it when not recording)
  globalShortcut.register('CommandOrControl+Shift+M', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    mainWindow.webContents.send('meeting:hint-shortcut')
  })

  // Cmd+Shift+H — toggle overlay visibility
  globalShortcut.register('CommandOrControl+Shift+H', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    if (mainWindow.isVisible()) {
      mainWindow.hide()
    } else {
      applyCaptureProtection(mainWindow)
      mainWindow.showInactive()
      mainWindow.setAlwaysOnTop(true, 'floating')
    }
  })
}

async function triggerCapture(question: string, history: CodingTurn[] = [], clientRequestId?: unknown): Promise<void> {
  if (!mainWindow) return
  if (isProcessing || annotationBounds) {
    sendToRenderer('agent-error', { requestId: isValidRequestId(clientRequestId) ? clientRequestId : undefined, error: 'Đang xử lý một yêu cầu khác. Đợi hoàn tất hoặc bấm Dừng rồi thử lại.' })
    return
  }
  const request = beginAgentRequest('capture', clientRequestId)
  if (!request) {
    sendToRenderer('agent-error', { requestId: isValidRequestId(clientRequestId) ? clientRequestId : undefined, error: 'Không bắt đầu được yêu cầu. Thử lại sau khi yêu cầu hiện tại kết thúc.' })
    return
  }

  try {
    sendToRenderer('agent-status', { requestId: request.id, status: 'capturing' })
    const capture = await withOverlayHidden(() => captureSafely(preferredDisplayId ?? undefined, request.controller.signal))
    if (request.controller.signal.aborted) { reportAbort(request); return }
    cacheScreenshot(capture)

    sendToRenderer('agent-status', { requestId: request.id, status: 'thinking' })
    sendToRenderer('response-chunk', { requestId: request.id, text: '\x00NEW_MESSAGE\x00' })
    await sendToAgent(capture.path, question, requestCallbacks(request), request.controller.signal, history)
    if (request.controller.signal.aborted) reportAbort(request)
  } catch (err) {
    if (request.controller.signal.aborted) reportAbort(request)
    else sendToRenderer('agent-error', { requestId: request.id, error: toErrorMessage(err) })
  } finally {
    endAgentRequest(request)
  }
}

// IPC handlers
ipcMain.handle('capture-and-ask', async (event, question: unknown, options?: { history?: CodingTurn[]; requestId?: string }) => {
  if (!isOwner(event)) return
  const fallback = 'Analyze this coding problem and provide a clear solution with explanation.'
  const prompt = typeof question === 'string' && question.trim() ? question.trim() : fallback
  await triggerCapture(prompt, normalizeRequestHistory(options?.history), options?.requestId)
})

ipcMain.handle('capture-for-annotation', async (event) => {
  if (!isOwner(event) || !mainWindow || isProcessing || annotationBounds || annotationCapture) return null
  const controller = new AbortController()
  const generation = ++annotationGeneration
  annotationCapture = controller
  isProcessing = true
  try {
    lastScreenshot = null
    sendToRenderer('screenshot-ready', { token: null })
    sendToRenderer('agent-status', { status: 'capturing' })
    const capture = await withOverlayHidden(() => captureSafely(preferredDisplayId ?? undefined, controller.signal))
    if (controller.signal.aborted || generation !== annotationGeneration || event.sender.isDestroyed()) {
      try { fs.unlinkSync(capture.path) } catch { /* already gone */ }
      return null
    }
    // Do not keep the unannotated frame as a follow-up image; the user may cancel.
    lastScreenshot = null
    sendToRenderer('screenshot-ready', { token: null })
    annotationSourcePath = capture.path
    beginAnnotationMode(capture.displayId)

    const fsp = await import('fs/promises')
    const imageBuffer = await fsp.readFile(capture.path)
    if (!imageBuffer.length || imageBuffer.length > 12 * 1024 * 1024) throw new Error('Ảnh chụp quá lớn để annotate.')
    if (controller.signal.aborted || generation !== annotationGeneration || event.sender.isDestroyed()) {
      endAnnotationMode()
      sendToRenderer('agent-status', { status: 'idle' })
      return null
    }
    sendToRenderer('agent-status', { status: 'idle' })
    return `data:image/png;base64,${imageBuffer.toString('base64')}`
  } catch (err) {
    if (controller.signal.aborted || generation !== annotationGeneration) {
      endAnnotationMode()
      sendToRenderer('agent-status', { status: 'idle' })
    } else {
      reportCaptureError(err)
    }
    return null
  } finally {
    if (annotationCapture === controller) annotationCapture = null
    isProcessing = false
  }
})

ipcMain.handle('end-annotation', (event) => {
  if (!isOwner(event)) return false
  annotationGeneration++
  endAnnotationMode()
  if (!activeRequest) sendToRenderer('agent-status', { status: 'idle' })
  return true
})

ipcMain.handle('send-annotated-screenshot', async (event, imageDataURL: string, question: unknown, options?: { history?: CodingTurn[]; requestId?: string }) => {
  if (!isOwner(event) || !mainWindow || typeof imageDataURL !== 'string') return
  const clientRequestId = isValidRequestId(options?.requestId) ? options.requestId : undefined
  if (typeof question !== 'string' || !question.trim()) {
    sendToRenderer('agent-error', { requestId: clientRequestId, error: 'Câu hỏi annotate không hợp lệ.' })
    return
  }
  // Validate before tearing down the editor: malformed/huge payloads must not
  // destroy the annotation session.
  if (imageDataURL.length > 17 * 1024 * 1024) {
    sendToRenderer('agent-error', { requestId: clientRequestId, error: 'Ảnh annotate quá lớn (tối đa 12 MiB PNG).' })
    return
  }
  const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(imageDataURL)
  if (!match) {
    sendToRenderer('agent-error', { requestId: clientRequestId, error: 'Ảnh annotate không phải PNG hợp lệ.' })
    return
  }
  const buffer = Buffer.from(match[1], 'base64')
  if (!buffer.length || buffer.length > 12 * 1024 * 1024
    || buffer.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
    sendToRenderer('agent-error', { requestId: clientRequestId, error: 'Ảnh annotate không phải PNG hợp lệ hoặc quá lớn.' })
    return
  }

  endAnnotationMode()
  const request = beginAgentRequest('annotated', clientRequestId)
  if (!request) {
    sendToRenderer('agent-error', { requestId: clientRequestId, error: 'Đang xử lý một yêu cầu khác. Đợi hoàn tất hoặc bấm Dừng rồi thử lại.' })
    return
  }

  try {
    const imagePath = saveScreenshotBuffer(buffer, 'annotated')
    lastScreenshot = { token: randomUUID(), path: imagePath, displayName: 'Annotated screenshot' }
    sendToRenderer('screenshot-ready', { token: lastScreenshot.token, display: lastScreenshot.displayName })

    sendToRenderer('agent-status', { requestId: request.id, status: 'thinking' })
    sendToRenderer('response-chunk', { requestId: request.id, text: '\x00NEW_MESSAGE\x00' })
    const history = normalizeRequestHistory(options?.history)
    await sendToAgent(imagePath, question.trim(), requestCallbacks(request), request.controller.signal, history)
    if (request.controller.signal.aborted) reportAbort(request)
  } catch (err) {
    if (request.controller.signal.aborted) reportAbort(request)
    else sendToRenderer('agent-error', { requestId: request.id, error: toErrorMessage(err) })
  } finally {
    endAgentRequest(request)
  }
})

ipcMain.handle('ask-follow-up', async (event, question: string, options?: { history?: CodingTurn[]; imageToken?: string; requestId?: string }) => {
  if (!isOwner(event) || !mainWindow) return
  const clientRequestId = isValidRequestId(options?.requestId) ? options.requestId : undefined
  if (typeof question !== 'string' || !question.trim()) {
    sendToRenderer('agent-error', { requestId: clientRequestId, error: 'Câu hỏi không hợp lệ.' })
    return
  }
  if (options?.imageToken && !cachedImage(options.imageToken)) {
    sendToRenderer('agent-error', { requestId: clientRequestId, error: 'Ảnh đã hết hạn hoặc không còn khớp. Chụp lại rồi thử gửi ảnh.' })
    return
  }
  const request = beginAgentRequest('follow-up', clientRequestId)
  if (!request) {
    sendToRenderer('agent-error', { requestId: clientRequestId, error: 'Đang xử lý một yêu cầu khác. Đợi hoàn tất hoặc bấm Dừng rồi thử lại.' })
    return
  }

  try {
    const imagePath = cachedImage(options?.imageToken)
    const history = normalizeRequestHistory(options?.history)
    sendToRenderer('agent-status', { requestId: request.id, status: 'thinking' })
    sendToRenderer('response-chunk', { requestId: request.id, text: '\x00NEW_MESSAGE\x00' })
    await sendFollowUp(question.trim(), requestCallbacks(request), request.controller.signal, undefined, imagePath, history)
    if (request.controller.signal.aborted) reportAbort(request)
  } catch (err) {
    if (request.controller.signal.aborted) reportAbort(request)
    else sendToRenderer('agent-error', { requestId: request.id, error: toErrorMessage(err) })
  } finally {
    endAgentRequest(request)
  }
})

ipcMain.handle('cancel-request', (event, reason?: unknown) => {
  if (!isOwner(event)) return false
  const request = activeRequest
  if (request) {
    request.controller.abort(reason === 'switch' ? 'switch' : 'user')
    return true
  }
  if (annotationCapture) {
    annotationCapture.abort('user')
    return true
  }
  return false
})

ipcMain.handle('clipboard:read', (event) => {
  if (!isOwner(event)) return ''
  return clipboard.readText()
})

ipcMain.handle('editor:context', async (event) => {
  if (!isOwner(event)) return { ok: false, error: 'Cửa sổ không hợp lệ.' }
  return fetchEditorContext()
})

ipcMain.handle('displays:list', (event) => {
  if (!isOwner(event)) return []
  const primaryId = screen.getPrimaryDisplay().id
  return screen.getAllDisplays().map((display) => ({
    id: String(display.id),
    label: display.label || `Display ${display.id}`,
    primary: display.id === primaryId,
    width: display.size.width,
    height: display.size.height
  }))
})

ipcMain.handle('capture-display:set', (event, displayId: unknown) => {
  if (!isOwner(event)) return false
  const exists = typeof displayId === 'string' && screen.getAllDisplays().some((display) => String(display.id) === displayId)
  preferredDisplayId = exists ? displayId as string : null
  return true
})

ipcMain.handle('toggle-focusable', (event, focused: boolean) => {
  if (!isOwner(event)) return
  if (mainWindow) {
    mainWindow.setFocusable(focused)
    if (focused) {
      mainWindow.focus()
    }
  }
})

ipcMain.handle('overlay:hide', (event) => {
  if (!isOwner(event)) return
  mainWindow?.hide()
})
ipcMain.handle('overlay:quit', (event) => {
  if (!isOwner(event)) throw new Error('Cửa sổ không hợp lệ.')
  console.log('[Lifecycle] explicit quit requested by renderer')
  activeRequest?.controller.abort('quit')
  annotationCapture?.abort('quit')
  endAnnotationMode()
  // Let invoke acknowledge before the app destroys the renderer.
  setImmediate(() => app.quit())
})

ipcMain.handle('overlay:layout', (event, layout: unknown) => {
  const value = String(layout)
  if (!isOwner(event) || !mainWindow || annotationBounds || !['setup', 'live', 'coding'].includes(value)) return
  currentLayout = value as 'setup' | 'live' | 'coding'
  const area = screen.getDisplayMatching(mainWindow.getBounds()).workArea
  const [width, height] = value === 'setup' ? [880, 740] : value === 'live' ? [680, 580] : [440, 620]
  const w = Math.min(width, area.width), h = Math.min(height, area.height)
  const bounds = mainWindow.getBounds()
  mainWindow.setBounds({ x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - w)),
    y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - h)), width: w, height: h })
})

ipcMain.handle('set-minimized', (event, minimized: boolean) => {
  if (!isOwner(event) || typeof minimized !== 'boolean') return
  if (!mainWindow || annotationBounds) return
  if (minimized) {
    mainWindow.setSize(400, 50)
  } else {
    mainWindow.setSize(400, 560)
  }
})

ipcMain.handle('reset-session', async (event) => {
  if (!isOwner(event)) return
  activeRequest?.controller.abort('switch')
  annotationGeneration++
  annotationCapture?.abort('user')
  annotationCapture = null
  endAnnotationMode()
  lastScreenshot = null
  sendToRenderer('screenshot-ready', { token: null })
  await resetAgent()
  sendToRenderer('agent-status', { status: 'reset' })
})

// Session management IPC handlers
ipcMain.handle('session:get-all', async (event) => {
  if (!isOwner(event)) return []
  return await getSessionSummaries()
})

ipcMain.handle('session:get-active-id', async (event) => {
  if (!isOwner(event)) return null
  return await getActiveSessionId()
})

ipcMain.handle('session:load', async (event, sessionId: string) => {
  if (!isOwner(event) || !isValidSessionId(sessionId)) return null
  return await loadSession(sessionId)
})

ipcMain.handle('session:create-new', async (event) => {
  if (!isOwner(event)) return null
  return await createNewSession()
})

ipcMain.handle('session:update', async (event, sessionId: string, updates: any) => {
  if (!isOwner(event) || !isValidSessionId(sessionId)) return null
  return await updateSession(sessionId, updates)
})

ipcMain.handle('session:delete', async (event, sessionId: string) => {
  if (!isOwner(event) || !isValidSessionId(sessionId)) return false
  return await deleteSession(sessionId)
})

ipcMain.handle('session:clear-all', async (event) => {
  if (!isOwner(event)) return false
  return await clearAllSessions()
})

ipcMain.handle('session:export', async (event, sessionId: string) => {
  if (!isOwner(event) || !isValidSessionId(sessionId)) return null
  return await exportSession(sessionId)
})

ipcMain.handle('data:clear-all', async (event) => {
  if (!isOwner(event)) return false
  lastScreenshot = null
  sendToRenderer('screenshot-ready', { token: null })
  activeRequest?.controller.abort('switch')
  annotationGeneration++
  annotationCapture?.abort('user')
  annotationCapture = null
  endAnnotationMode()
  const sessionsCleared = await clearAllSessions()
  const screenshotsCleared = clearScreenshots()
  sendToRenderer('agent-status', { status: 'reset' })
  return sessionsCleared && screenshotsCleared
})

ipcMain.handle('bridge:status', async (event) => {
  if (!isOwner(event)) return { ok: false, hasKey: false, verified: false }
  return await checkBridge()
})

ipcMain.handle('bridge:models', async (event, input: ProviderConfigInput) => {
  if (!isOwner(event)) return { ok: false, error: 'Cửa sổ không hợp lệ.' }
  return discoverProviderModels(input)
})

ipcMain.handle('bridge:test-connection', async (event, input: ProviderConfigInput, persist: boolean) => {
  if (!isOwner(event)) return { ok: false, error: 'Cửa sổ không hợp lệ.' }
  return await testBridgeConnection(input, persist)
})

// Meeting Copilot IPC handlers
registerMeetingHandlers(() => quitStarted ? null : mainWindow)

app.whenReady().then(async () => {
  // Allow microphone (and other media) requests from the renderer (local tool)
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => {
    callback(true)
  })
  // Proactively trigger the macOS microphone permission prompt
  if (process.platform === 'darwin') {
    systemPreferences.askForMediaAccess('microphone').catch(() => {})
  }

  createWindow()
  registerGlobalShortcuts()

  // Check bridge connectivity after window loads. Setup UI is the only user-
  // facing gate; never inject a synthetic chat message into the saved session.
  setTimeout(async () => {
    const bridge = await checkBridge()
    if (!bridge.ok) {
      console.warn('[Bridge] Not detected on port 3799')
    } else {
      console.log(`[Bridge] Ready · ${bridge.provider ?? 'provider'} · ${bridge.model ?? 'model'}`)
    }
    if (!activeRequest && !annotationCapture && !annotationBounds && !isProcessing) {
      sendToRenderer('agent-status', { status: 'idle' })
    }
  }, 1500)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
    else if (mainWindow) { applyCaptureProtection(mainWindow); mainWindow.showInactive() }
  })
})

app.on('window-all-closed', () => {
  console.log('[Lifecycle] window-all-closed')
  globalShortcut.unregisterAll()
  if (!quitStarted) app.quit()
})

app.on('child-process-gone', (_event, details) => {
  console.error('[Lifecycle] child-process-gone', details.type, details.reason, details.exitCode)
})

let quitStarted = false
let quitReady = false
app.on('before-quit', (event) => {
  console.log('[Lifecycle] before-quit', { quitStarted, quitReady })
  if (quitReady) return
  event.preventDefault()
  if (quitStarted) return
  quitStarted = true
  activeRequest?.controller.abort('quit')
  // Last-resort process deadline even if Electron's final native quit stalls.
  setTimeout(() => { try { stopMeetingCapture() } finally { app.exit(0) } }, 7000)
  void finishShutdown(() => stopMeeting(), stopMeetingCapture)
    .catch((error) => console.error('[Quit] Could not finish saving meeting:', toErrorMessage(error)))
    .finally(() => { quitReady = true; app.quit() })
})

for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => { console.log('[Lifecycle] signal', signal); app.quit() })

app.on('will-quit', async () => {
  console.log('[Lifecycle] will-quit')
  globalShortcut.unregisterAll()
  endAnnotationMode()
  stopMeetingCapture()
  await resetAgent()
})

// Open external links in default browser instead of Electron
app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  // Plain markdown links must not navigate the overlay away from the app. The
  // window has a powerful preload API, so only the exact app document may load;
  // anything else is cancelled and http(s) is opened externally.
  const guardNavigation = (event: Electron.Event, targetUrl: string) => {
    try {
      const next = new URL(targetUrl)
      const current = new URL(contents.getURL())
      const sameDocument = next.origin === current.origin && next.pathname === current.pathname
      if (sameDocument) return
    } catch {
      // Fall through and block anything unparseable.
    }
    event.preventDefault()
    try {
      const next = new URL(targetUrl)
      if (next.protocol === 'http:' || next.protocol === 'https:') {
        void shell.openExternal(targetUrl).catch(() => {})
      }
    } catch {
      // Block data:, file:, javascript: and malformed URLs.
    }
  }
  contents.on('will-navigate', guardNavigation)
  contents.on('will-redirect', guardNavigation)
})
