import http from 'http'
import fs from 'fs'
import os from 'os'
import path from 'path'

const BRIDGE_HOST = '127.0.0.1'
const BRIDGE_PORT = 3799
const BRIDGE_TOKEN_FILE = path.join(os.homedir(), '.coding-support-bridge', 'token')
let bridgeTokenCache: { mtimeMs: number; token: string } | null = null

function bridgeToken(): string {
  try {
    const stat = fs.statSync(BRIDGE_TOKEN_FILE)
    if (bridgeTokenCache && bridgeTokenCache.mtimeMs === stat.mtimeMs) return bridgeTokenCache.token
    const token = fs.readFileSync(BRIDGE_TOKEN_FILE, 'utf8').trim()
    bridgeTokenCache = { mtimeMs: stat.mtimeMs, token }
    return token
  } catch {
    return ''
  }
}

// Every bridge endpoint is protected by the per-install token. The token file
// is 0600; another local user cannot read it or call the bridge.
export function bridgeAuthHeaders(headers: Record<string, string> = {}): Record<string, string> {
  const token = bridgeToken()
  return token ? { ...headers, 'X-Bridge-Token': token } : headers
}

type ChunkCallback = (text: string) => void
type StatusCallback = (status: string) => void
type ErrorCallback = (error: string) => void

export interface BridgeMeetingSession {
  id: string
  context?: string
  preflightToken?: string
}

export interface AgentCallbacks {
  onChunk: ChunkCallback
  onStatus: StatusCallback
  onError: ErrorCallback
  onSessionReady?: () => void
}

export interface CodingTurn {
  role: 'user' | 'assistant'
  content: string
}

// ---------------------------------------------------------------------------
// Check if the bridge extension is running
// ---------------------------------------------------------------------------

export interface BridgeStatus {
  ok: boolean
  hasKey: boolean
  verified: boolean
  provider?: string
  model?: string
  visionModel?: string
  visionFallbackModel?: string
  apiBaseUrl?: string
  visionSupported?: boolean
  meetingSessions?: boolean
  meetingImages?: boolean
  codingHistory?: boolean
  editorContext?: boolean
  unauthorized?: boolean
  models?: string[]
}

export async function checkBridge(): Promise<BridgeStatus> {
  return new Promise((resolve) => {
    const req = http.get(
      { host: BRIDGE_HOST, port: BRIDGE_PORT, path: '/ping', timeout: 2000, headers: bridgeAuthHeaders() },
      (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (chunk: string) => {
          if (body.length < 64 * 1024) body += chunk.slice(0, 64 * 1024 - body.length)
        })
        res.on('error', () => resolve({ ok: false, hasKey: false, verified: false }))
        res.on('aborted', () => resolve({ ok: false, hasKey: false, verified: false }))
        res.on('end', () => {
          if (res.statusCode === 401) {
            resolve({ ok: false, hasKey: false, verified: false, unauthorized: true })
            return
          }
          if (res.statusCode !== 200) {
            resolve({ ok: false, hasKey: false, verified: false })
            return
          }
          try {
            const json = JSON.parse(body)
            resolve({
              ok: true,
              hasKey: !!json.hasKey,
              verified: !!json.verified,
              provider: json.provider,
              model: json.model,
              visionModel: json.visionModel,
              visionFallbackModel: json.visionFallbackModel,
              apiBaseUrl: json.apiBaseUrl,
              visionSupported: json.visionSupported,
              meetingSessions: !!json.meetingSessions,
              meetingImages: !!json.meetingImages,
              codingHistory: !!json.codingHistory,
              editorContext: !!json.editorContext,
              models: json.models?.map((m: { name: string }) => m.name)
            })
          } catch {
            resolve({ ok: res.statusCode === 200, hasKey: false, verified: false })
          }
        })
      }
    )
    req.on('error', () => resolve({ ok: false, hasKey: false, verified: false }))
    req.on('timeout', () => {
      req.destroy()
      resolve({ ok: false, hasKey: false, verified: false })
    })
  })
}

export interface EditorContext {
  ok: boolean
  error?: string
  file?: string
  language?: string
  line?: number
  selected?: boolean
  code?: string
  truncated?: boolean
  diagnostics?: Array<{ severity: string; message: string; line: number }>
}

// Read the active Cursor editor's selection/code, which avoids OCR and is much
// more accurate than a screenshot for real source files.
export async function fetchEditorContext(): Promise<EditorContext> {
  return new Promise((resolve) => {
    const req = http.get(
      { host: BRIDGE_HOST, port: BRIDGE_PORT, path: '/context', timeout: 5000, headers: bridgeAuthHeaders() },
      (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (chunk: string) => {
          if (body.length < 256 * 1024) body += chunk.slice(0, 256 * 1024 - body.length)
        })
        res.on('error', () => resolve({ ok: false, error: 'Bridge đóng kết nối khi đọc editor.' }))
        res.on('aborted', () => resolve({ ok: false, error: 'Bridge đóng kết nối khi đọc editor.' }))
        res.on('end', () => {
          try { resolve(JSON.parse(body) as EditorContext) }
          catch { resolve({ ok: false, error: 'Bridge trả về context không hợp lệ.' }) }
        })
      }
    )
    req.on('error', (err) => resolve({ ok: false, error: `Không kết nối được bridge: ${err.message}` }))
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: 'Bridge đọc editor quá 5 giây.' }) })
  })
}

export interface ProviderConfigInput {
  apiKey: string
  provider: string
  model: string
  visionModel?: string
  visionFallbackModel?: string
  apiBaseUrl: string
  visionSupported: boolean
}

// Ask the bridge to test (and optionally persist) a candidate provider config.
export async function testBridgeConnection(
  input: ProviderConfigInput,
  persist: boolean
): Promise<{ ok: boolean; verified?: boolean; warning?: string; error?: string }> {
  const payload = JSON.stringify({ ...input, persist })
  return new Promise((resolve) => {
    const req = http.request(
      {
        host: BRIDGE_HOST,
        port: BRIDGE_PORT,
        path: '/test-connection',
        method: 'POST',
        // Main text test plus up to two 40s vision probes on a slow gateway.
        timeout: 120000,
        headers: bridgeAuthHeaders({ 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) })
      },
      (res) => {
        let body = ''
        res.setEncoding('utf8')
        res.on('data', (chunk: string) => {
          if (body.length < 64 * 1024) body += chunk.slice(0, 64 * 1024 - body.length)
        })
        res.on('error', () => resolve({ ok: false, error: 'Bridge đóng kết nối khi kiểm tra.' }))
        res.on('aborted', () => resolve({ ok: false, error: 'Bridge đóng kết nối khi kiểm tra.' }))
        res.on('end', () => {
          try {
            const json = JSON.parse(body)
            resolve({ ok: !!json.ok, verified: !!json.verified, warning: json.warning, error: json.error })
          } catch {
            const detail = res.statusCode === 404
              ? 'Bridge hiện tại không hỗ trợ /test-connection (HTTP 404). Hãy cài coding-support-bridge-1.0.14.vsix trong Cursor rồi chạy Developer: Reload Window.'
              : `Bridge trả về HTTP ${res.statusCode} nhưng không phải JSON. Kiểm tra Cursor Bridge và thử lại.`
            resolve({ ok: false, error: detail })
          }
        })
      }
    )
    req.on('error', (err) =>
      resolve({ ok: false, error: `Không kết nối được bridge: ${err.message}` })
    )
    req.on('timeout', () => {
      req.destroy()
      resolve({ ok: false, error: 'Hết thời gian chờ kiểm tra kết nối.' })
    })
    req.write(payload)
    req.end()
  })
}

// ---------------------------------------------------------------------------
// SSE stream parser
// ---------------------------------------------------------------------------

function parseSSEChunk(raw: string): string[] {
  return raw
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => line.slice(6).trim())
    .filter(Boolean)
}

// ---------------------------------------------------------------------------
// Core request via HTTP SSE
// ---------------------------------------------------------------------------

async function streamFromBridge(
  question: string,
  imagePath: string | null,
  callbacks: AgentCallbacks,
  signal?: AbortSignal,
  meetingSession?: BridgeMeetingSession,
  history?: CodingTurn[]
): Promise<void> {
  const { onChunk, onStatus, onError } = callbacks

  const body = JSON.stringify({ question, imagePath, meetingSession, history: history?.length ? history : undefined })

  return new Promise((resolve) => {
    const req = http.request(
      {
        host: BRIDGE_HOST,
        port: BRIDGE_PORT,
        path: '/ask',
        method: 'POST',
        signal,
        headers: bridgeAuthHeaders({
          'Content-Type': 'application/json',
          'Content-Length': String(Buffer.byteLength(body))
        })
      },
      (res) => {
        if (res.statusCode === 409 && meetingSession) {
          res.resume()
          onError('MEETING_SESSION_MISSING')
          resolve()
          return
        }
        if (res.statusCode === 428 && meetingSession) {
          res.resume()
          onError('Xác minh model đã hết hạn hoặc bridge/key đã thay đổi. Mở Tuỳ chọn, Test Connection rồi Áp dụng model lại; nếu phiên đã dừng, test lại trước khi Start Meeting.')
          resolve()
          return
        }
        if (res.statusCode !== 200) {
          res.setEncoding('utf8')
          let detail = ''
          res.on('data', (chunk: string) => {
            // Keep the diagnostic body bounded; a broken gateway can stream forever.
            if (detail.length < 4096) detail += chunk.slice(0, 4096 - detail.length)
          })
          res.on('error', () => {
            onError(`Bridge (${res.statusCode}): phản hồi lỗi khi đọc chẩn đoán.`)
            resolve()
          })
          res.on('aborted', () => {
            onError(`Bridge (${res.statusCode}): kết nối bị đóng khi đọc chẩn đoán.`)
            resolve()
          })
          res.on('end', () => {
            const message = detail.trim()
            onError(message
              ? `Bridge (${res.statusCode}): ${message.slice(0, 300)}`
              : `Bridge returned status ${res.statusCode}. Is the Coding Support Bridge extension running in Cursor?`)
            resolve()
          })
          return
        }

        if (meetingSession) {
          if (res.headers['x-meeting-session'] !== meetingSession.id) {
            res.resume()
            onError('Bridge chưa hỗ trợ session Meeting. Cài Coding Support Bridge 1.0.14 và reload Cursor.')
            resolve()
            return
          }
          callbacks.onSessionReady?.()
        }
        let buffer = ''
        res.setEncoding('utf8') // Preserve Vietnamese characters across byte boundaries.

        res.on('data', (chunk: string) => {
          buffer += chunk
          const lines = buffer.split('\n\n')
          buffer = lines.pop() ?? ''

          for (const block of lines) {
            const values = parseSSEChunk(block)
            for (const value of values) {
              if (value === '[DONE]') {
                onStatus('done')
                resolve()
                return
              }
              try {
                const parsed = JSON.parse(value)
                if (typeof parsed === 'object' && parsed !== null && '__error' in parsed) {
                  onError(String(parsed.__error))
                  resolve()
                  return
                }
                if (typeof parsed === 'string') {
                  onChunk(parsed)
                }
              } catch {
                // Non-JSON SSE data, skip
              }
            }
          }
        })

        res.on('end', () => {
          if (!signal?.aborted) onStatus('done')
          resolve()
        })

        res.on('error', (err) => {
          onError(`Stream error: ${err.message}`)
          resolve()
        })
        res.on('aborted', () => {
          onError('Stream aborted by the Bridge.')
          resolve()
        })
      }
    )

    req.on('error', (err) => {
      if (signal?.aborted) {
        resolve()
        return
      }
      if ((err as NodeJS.ErrnoException).code === 'ECONNREFUSED') {
        onError(
          'Cannot connect to Coding Support Bridge.\n\n' +
            'Make sure the "Coding Support Bridge" extension is installed and active in Cursor.\n' +
            'Install: drag cursor-extension/coding-support-bridge-1.0.14.vsix into Cursor.'
        )
      } else {
        onError(`Connection error: ${err.message}`)
      }
      resolve()
    })

    req.write(body)
    req.end()
  })
}

// ---------------------------------------------------------------------------
// Public API (same interface as before)
// ---------------------------------------------------------------------------

export async function sendToAgent(
  screenshotPath: string,
  question: string,
  callbacks: AgentCallbacks,
  signal?: AbortSignal,
  history?: CodingTurn[]
): Promise<void> {
  const prompt =
    `I have a screenshot of a coding problem. ` +
    `Please analyze it carefully and provide a clear, step-by-step solution.\n\n${question}`

  await streamFromBridge(prompt, screenshotPath, callbacks, signal, undefined, history)
}

export async function sendFollowUp(
  question: string,
  callbacks: AgentCallbacks,
  signal?: AbortSignal,
  meetingSession?: BridgeMeetingSession,
  imagePath?: string,
  history?: CodingTurn[]
): Promise<void> {
  await streamFromBridge(question, imagePath ?? null, callbacks, signal, meetingSession, history)
}

// eslint-disable-next-line @typescript-eslint/no-empty-function
export async function resetAgent(): Promise<void> {
  // No persistent session state with the bridge approach
}
