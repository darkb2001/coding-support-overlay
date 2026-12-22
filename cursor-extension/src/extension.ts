import * as vscode from 'vscode'
import * as http from 'http'
import * as https from 'https'
import * as fs from 'fs'
import * as url from 'url'
import * as crypto from 'crypto'
import * as path from 'path'
import * as os from 'os'
import { validateMeetingImage, validateCodingImage } from './meeting-image'
import { MeetingContextStore, MeetingContextError, type MeetingContextRequest } from './meeting-context'
import { detectProvider, openAIBaseUrl, type BridgeConfig, type Provider } from './provider-catalog'
import { MeetingPreflightStore, handleMeetingPreflight } from './meeting-preflight'

const PORT = 3799
const VERIFY_STATE_KEY = 'codingSupport.verifiedFingerprint'
const BRIDGE_TOKEN_DIR = path.join(os.homedir(), '.coding-support-bridge')
const BRIDGE_TOKEN_FILE = path.join(BRIDGE_TOKEN_DIR, 'token')
let server: http.Server | null = null
let statusBarItem: vscode.StatusBarItem
let bridgeToken: string | null = null

// The bridge has no user account/session concept: a per-install token stops
// other local users/processes from reading editor code or reusing the API key.
// The token is readable only by the current user (0700 directory, 0600 file).
function ensureBridgeToken(): string {
  if (bridgeToken) return bridgeToken
  const overrideFile = (globalThis as { __syntheticBridgeTokenFile?: string }).__syntheticBridgeTokenFile
  const tokenFile = overrideFile ? path.resolve(overrideFile) : BRIDGE_TOKEN_FILE
  const tokenDir = path.dirname(tokenFile)
  try {
    fs.mkdirSync(tokenDir, { recursive: true, mode: 0o700 })
    try { fs.chmodSync(tokenDir, 0o700) } catch { /* best effort */ }
    let token = ''
    try { token = fs.readFileSync(tokenFile, 'utf8').trim() } catch { /* create below */ }
    if (token.length < 32 || !/^[a-f0-9]+$/i.test(token)) {
      token = crypto.randomBytes(32).toString('hex')
      fs.writeFileSync(tokenFile, token, { mode: 0o600 })
    }
    try { fs.chmodSync(tokenFile, 0o600) } catch { /* best effort */ }
    bridgeToken = token
    return token
  } catch (error) {
    log(`Could not create bridge token: ${error instanceof Error ? error.message : String(error)}`)
    return ''
  }
}

function requestAuthorized(req: http.IncomingMessage): boolean {
  // Tests use a synthetic server and never write the user's real token file.
  if ((globalThis as { __syntheticBridgeAllowNoToken?: boolean }).__syntheticBridgeAllowNoToken) return true
  const token = ensureBridgeToken()
  const provided = req.headers['x-bridge-token']
  return !!token && typeof provided === 'string' && provided === token
}

// ---------------------------------------------------------------------------
// Logging
// ---------------------------------------------------------------------------

function log(msg: string) {
  console.log(`[CodingSupport] ${msg}`)
}

// ---------------------------------------------------------------------------
// VS Code settings
// ---------------------------------------------------------------------------

function getConfig(): BridgeConfig {
  const cfg = vscode.workspace.getConfiguration('codingSupport')
  const rawBase = (cfg.get<string>('apiBaseUrl') ?? '').trim()
  return {
    apiKey: cfg.get<string>('apiKey') ?? '',
    provider: (cfg.get<string>('provider') ?? 'auto') as Provider,
    model: cfg.get<string>('model') ?? 'gemini-2.0-flash-exp',
    visionModel: (cfg.get<string>('visionModel') ?? '').trim(),
    visionFallbackModel: (cfg.get<string>('visionFallbackModel') ?? '').trim(),
    visionSupported: cfg.get<boolean>('visionSupported') ?? true,
    apiBaseUrl: rawBase ? rawBase.replace(/\/+$/, '') : ''
  }
}

// ---------------------------------------------------------------------------
// Verified-config fingerprint (no secret is persisted; only a hash)
// ---------------------------------------------------------------------------

let extensionContext: vscode.ExtensionContext | null = null

function configFingerprint(config: BridgeConfig): string {
  const material = [config.apiKey, detectProvider(config), config.model, config.apiBaseUrl]
  // Vision routing joins the hash only when configured, so a config verified
  // before vision routing existed stays verified after upgrading.
  const vision = (config.visionModel ?? '').trim()
  const fallback = (config.visionFallbackModel ?? '').trim()
  if (vision || fallback) material.push(vision, fallback)
  const joined = material.join('\u0000')
  return crypto.createHash('sha256').update(joined).digest('hex')
}

function isVerified(config: BridgeConfig): boolean {
  const stored = extensionContext?.globalState.get<string>(VERIFY_STATE_KEY)
  return !!config.apiKey && !!stored && stored === configFingerprint(config)
}

async function markVerified(config: BridgeConfig): Promise<void> {
  await extensionContext?.globalState.update(VERIFY_STATE_KEY, configFingerprint(config))
}

// ---------------------------------------------------------------------------
// OpenAI-compatible chat (DeepSeek, OpenAI, Anthropic, etc.)
// ---------------------------------------------------------------------------

interface ChatMessage {
  role: 'user' | 'assistant' | 'system'
  content: string | ContentPart[]
}

interface ContentPart {
  type: 'text' | 'image_url'
  text?: string
  image_url?: { url: string; detail?: 'low' | 'high' | 'auto' }
}

// The coding overlay sends a bounded text history so follow-up questions keep
// the earlier task/code in mind. Meeting context stays server-side instead.
export interface ChatTurn {
  role: 'user' | 'assistant'
  content: string
}

const MAX_HISTORY_TURNS = 12
const MAX_HISTORY_CHARS = 24000
const MAX_HISTORY_TURN_CHARS = 8000

export function normalizeChatHistory(value: unknown): ChatTurn[] {
  if (!Array.isArray(value)) return []
  const valid: ChatTurn[] = []
  for (const item of value.slice(-MAX_HISTORY_TURNS * 2)) {
    if (!item || typeof item !== 'object') continue
    const role = (item as { role?: unknown }).role
    const content = (item as { content?: unknown }).content
    if ((role !== 'user' && role !== 'assistant') || typeof content !== 'string') continue
    const text = content.trim()
    if (!text) continue
    valid.push({ role, content: text.slice(0, MAX_HISTORY_TURN_CHARS) })
  }
  const turns = mergeAdjacentTurns(valid)
  trimLeadingAssistant(turns)
  let total = turns.reduce((n, turn) => n + turn.content.length, 0)
  while (turns.length > 1 && total > MAX_HISTORY_CHARS) total -= turns.shift()!.content.length
  // Dropping the oldest turns must not leave the history starting with an answer.
  trimLeadingAssistant(turns)
  const bounded = turns.slice(-MAX_HISTORY_TURNS)
  trimLeadingAssistant(bounded)
  return bounded
}

function mergeAdjacentTurns(turns: ChatTurn[]): ChatTurn[] {
  const merged: ChatTurn[] = []
  for (const turn of turns) {
    const last = merged[merged.length - 1]
    if (last && last.role === turn.role) {
      last.content = `${last.content}\n\n${turn.content}`
    } else {
      merged.push({ role: turn.role, content: turn.content })
    }
  }
  return merged
}

function trimLeadingAssistant(turns: ChatTurn[]): void {
  while (turns.length > 0 && turns[0].role === 'assistant') turns.shift()
}

const CODING_SYSTEM_PROMPT =
  'You are a precise coding and debugging assistant. Analyze the screenshot, pasted code and ' +
  'explicit question carefully. If an image is attached, read it before answering and name ' +
  'anything unreadable instead of guessing; if no image is attached, rely on the pasted code, ' +
  'question and conversation history. State assumptions/constraints, then give the fix or ' +
  'solution with complete code when useful, time/space complexity and edge cases. Preserve the ' +
  'user\'s language and code identifiers. Use earlier conversation turns only as context for ' +
  'follow-up questions; previous AI answers may be wrong. Do not claim to have executed code or ' +
  'tests. Be concise but complete.'

const TRUNCATION_NOTE =
  '\n\n> ⚠️ Response reached the output token limit and may be incomplete. ' +
  'Ask a follow-up to continue if needed.'

class ProviderHttpError extends Error {
  constructor(readonly status: number, message: string, readonly providerCode?: string) {
    super(message)
    this.name = 'ProviderHttpError'
  }
}

function parseProviderHttpError(status: number, body: string, label: string): ProviderHttpError {
  try {
    const error = JSON.parse(body)?.error
    const message = safeUpstreamMessage(error?.message) || `${label} ${status}`
    return new ProviderHttpError(status, message, typeof error?.code === 'string' ? error.code : undefined)
  } catch {
    return new ProviderHttpError(status, `${label} ${status}: ${safeUpstreamMessage(body)}`)
  }
}

async function callOpenAI(
  config: BridgeConfig,
  messages: ChatMessage[],
  onChunk: (text: string) => void,
  signal?: AbortSignal,
  truncationNote = true
): Promise<void> {
  const baseUrl = openAIBaseUrl(config)
  const body = JSON.stringify({
    model: config.model,
    messages,
    stream: true,
    max_tokens: 4096,
    temperature: 0.3
  })
  const parsedUrl = new url.URL(`${baseUrl}/chat/completions`)

  return new Promise((resolve, reject) => {
    const transport = parsedUrl.protocol === 'https:' ? https : http
    const req = (transport as typeof https).request(
      {
        hostname: parsedUrl.hostname,
        signal,
        port: parsedUrl.port || (parsedUrl.protocol === 'https:' ? 443 : 80),
        path: parsedUrl.pathname + parsedUrl.search,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${config.apiKey}`,
          'Content-Length': Buffer.byteLength(body)
        }
      },
      (res) => {
        const status = res.statusCode ?? 0
        if (status !== 200) {
          res.setEncoding('utf8')
          let errBody = ''
          res.on('data', (chunk: string) => {
            if (errBody.length < 8192) errBody += chunk.slice(0, 8192 - errBody.length)
          })
          res.on('error', () => reject(new ProviderHttpError(status, `API error ${status}: response stream lỗi.`)))
          res.on('end', () => reject(parseProviderHttpError(status, errBody, 'API error')))
          return
        }

        res.setEncoding('utf8') // Preserve multibyte characters split across TCP chunks.
        let buffer = ''
        let truncated = false
        let sawContent = false
        let done = false
        let streamError: Error | null = null
        const consume = (line: string) => {
          if (done || streamError) return
          const trimmed = line.trim()
          if (!trimmed.startsWith('data:')) return
          const data = trimmed.slice(5).trimStart()
          if (data === '[DONE]') { done = true; return }
          if (!data) return
          let json: any
          try { json = JSON.parse(data) } catch { return }
          if (!json || typeof json !== 'object') return
          if (json.error) { streamError = new Error(safeUpstreamMessage(json.error.message) || 'Provider stream error'); return }
          const choice = json.choices?.[0]
          const delta = choice?.delta?.content
          if (typeof delta === 'string' && delta) { sawContent = true; onChunk(delta) }
          if (choice?.finish_reason === 'length') truncated = true
          if (choice?.finish_reason === 'content_filter' || choice?.finish_reason === 'safety') {
            streamError = new Error('Provider chặn nội dung trả lời (content filter/safety).')
          }
        }
        const complete = () => {
          if (streamError) { reject(streamError); return }
          if (!sawContent) { reject(new Error('Provider không trả về nội dung trả lời.')); return }
          if (truncated && truncationNote) onChunk(TRUNCATION_NOTE)
          resolve()
        }
        res.on('data', (chunk: string) => {
          buffer += chunk
          if (buffer.length > 1024 * 1024) {
            streamError = new Error('Provider stream vượt giới hạn 1MB; đã dừng.')
            res.destroy()
            reject(streamError)
            return
          }
          const lines = buffer.split('\n')
          buffer = lines.pop() ?? ''
          for (const line of lines) consume(line)
          if (done || streamError) {
            complete()
            res.destroy()
          }
        })

        res.on('end', () => {
          // Process a final frame even if the provider omitted the trailing newline.
          if (buffer.trim()) consume(buffer)
          complete()
        })
        res.on('error', reject)
      }
    )

    req.on('error', reject)
    req.write(body)
    req.end()
  })
}

// ---------------------------------------------------------------------------
// Google Gemini API
// ---------------------------------------------------------------------------

interface GeminiPart {
  text?: string
  inlineData?: { mimeType: string; data: string }
}

interface GeminiContent {
  role?: 'user' | 'model'
  parts: GeminiPart[]
}

function mergeGeminiContents(contents: GeminiContent[]): GeminiContent[] {
  const merged: GeminiContent[] = []
  for (const content of contents) {
    const last = merged[merged.length - 1]
    if (last && last.role === content.role) {
      last.parts = [...last.parts, ...content.parts]
    } else {
      merged.push({ role: content.role, parts: [...content.parts] })
    }
  }
  return merged
}

async function callGemini(
  config: BridgeConfig,
  question: string,
  imagePath: string | null,
  onChunk: (text: string) => void,
  meetingContext?: string,
  signal?: AbortSignal,
  history: ChatTurn[] = [],
  truncationNote = true
): Promise<void> {
  const parts: GeminiPart[] = []

  if (imagePath) {
    if (!config.visionSupported) throw new Error('Vision đang tắt; bật Vision Supported và chọn model hỗ trợ ảnh.')
    if (!fs.existsSync(imagePath)) throw new Error('Ảnh không còn tồn tại; hãy chụp lại.')
    try {
      const imageBytes = fs.readFileSync(imagePath)
      parts.push({
        inlineData: {
          mimeType: 'image/png',
          data: imageBytes.toString('base64')
        }
      })
    } catch {
      throw new Error('Không đọc được ảnh; hãy chụp lại.')
    }
  }

  parts.push({ text: question })

  const contents = mergeGeminiContents([
    ...history.map((turn): GeminiContent => ({
      role: turn.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: turn.content }]
    })),
    { role: 'user', parts }
  ])
  const body = JSON.stringify({
    contents,
    systemInstruction: { parts: [{ text: meetingContext || CODING_SYSTEM_PROMPT }] },
    generationConfig: {
      temperature: 0.3,
      maxOutputTokens: 4096
    }
  })

  // Gemini requires "models/" prefix in the path. The key stays in a header so
  // it never appears in proxy/editor logs.
  const modelName = config.model.replace(/^models\//, '')
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:streamGenerateContent?alt=sse`
  const parsedUrl = new url.URL(endpoint)

  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: parsedUrl.hostname,
        signal,
        path: parsedUrl.pathname + parsedUrl.search,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': config.apiKey,
          'Content-Length': Buffer.byteLength(body)
        }
      },
      (res) => {
        const status = res.statusCode ?? 0
        if (status !== 200) {
          res.setEncoding('utf8')
          let errBody = ''
          res.on('data', (chunk: string) => {
            if (errBody.length < 8192) errBody += chunk.slice(0, 8192 - errBody.length)
          })
          res.on('error', () => reject(new ProviderHttpError(status, `Gemini API error ${status}: response stream lỗi.`)))
          res.on('end', () => reject(parseProviderHttpError(status, errBody, 'Gemini API error')))
          return
        }

        res.setEncoding('utf8') // Preserve multibyte characters split across TCP chunks.
        let buffer = ''
        let truncated = false
        let sawContent = false
        let streamError: Error | null = null
        const consume = (line: string) => {
          if (streamError) return
          const trimmed = line.trim()
          if (!trimmed.startsWith('data:')) return
          const data = trimmed.slice(5).trimStart()
          if (!data || data === '[DONE]') return
          let json: any
          try { json = JSON.parse(data) } catch { return }
          if (!json || typeof json !== 'object') return
          if (json.error) { streamError = new Error(safeUpstreamMessage(json.error.message) || 'Gemini stream error'); return }
          const blockReason = json.promptFeedback?.blockReason
          if (typeof blockReason === 'string' && blockReason) {
            streamError = new Error(`Gemini chặn prompt (${blockReason}).`)
            return
          }
          const candidate = json.candidates?.[0]
          const parts = candidate?.content?.parts
          const text = Array.isArray(parts) ? parts.map((part) =>
            !part?.thought && typeof part?.text === 'string' ? part.text : '').join('') : ''
          if (text) { sawContent = true; onChunk(text) }
          if (candidate?.finishReason === 'MAX_TOKENS') truncated = true
          if (['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT'].includes(candidate?.finishReason)) {
            streamError = new Error(`Gemini chặn nội dung trả lời (${candidate.finishReason}).`)
          }
        }
        res.on('data', (chunk: string) => {
          buffer += chunk
          if (buffer.length > 1024 * 1024) {
            streamError = new Error('Provider stream vượt giới hạn 1MB; đã dừng.')
            res.destroy()
            reject(streamError)
            return
          }
          const lines = buffer.split('\n')
          buffer = lines.pop() ?? ''
          for (const line of lines) consume(line)
          if (streamError) {
            reject(streamError)
            res.destroy()
          }
        })

        res.on('end', () => {
          if (buffer.trim()) consume(buffer)
          if (streamError) { reject(streamError); return }
          if (!sawContent) { reject(new Error('Provider không trả về nội dung trả lời.')); return }
          if (truncated && truncationNote) onChunk(TRUNCATION_NOTE)
          resolve()
        })

        res.on('error', reject)
      }
    )

    req.on('error', reject)
    req.write(body)
    req.end()
  })
}

// ---------------------------------------------------------------------------
// Build messages for OpenAI format
// ---------------------------------------------------------------------------

function buildOpenAIMessages(question: string, imagePath: string | null, config: BridgeConfig, meetingContext?: string, history: ChatTurn[] = []): ChatMessage[] {
  const system: ChatMessage = {
    role: 'system',
    content: meetingContext ?? CODING_SYSTEM_PROMPT
  }

  const prior: ChatMessage[] = history.map((turn) => ({ role: turn.role, content: turn.content }))

  if (!imagePath) {
    return [system, ...prior, { role: 'user', content: question }]
  }
  if (!config.visionSupported) throw new Error('Vision đang tắt; bật Vision Supported và chọn model hỗ trợ ảnh.')
  if (!fs.existsSync(imagePath)) throw new Error('Ảnh không còn tồn tại; hãy chụp lại.')
  try {
    const imageBytes = fs.readFileSync(imagePath)
    const b64 = imageBytes.toString('base64')
    const content: ContentPart[] = [
      { type: 'image_url', image_url: { url: `data:image/png;base64,${b64}`, detail: 'high' } },
      { type: 'text', text: question }
    ]
    return [system, ...prior, { role: 'user', content }]
  } catch {
    throw new Error('Không đọc được ảnh; hãy chụp lại.')
  }
}

// ---------------------------------------------------------------------------
// Handle /ask
// ---------------------------------------------------------------------------

interface AskRequest {
  question: string
  imagePath?: string | null
  meetingSession?: MeetingContextRequest
  history?: ChatTurn[]
}

// Perform a real, minimal API call so a bad key/model/gateway is caught early.
// Plain HTTP stays allowed for loopback and private-network gateways (as at
// HEAD); anything on the public internet must use HTTPS.
function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase()
  if (['localhost', '[::1]'].includes(host) || /\.(local|lan|internal)$/.test(host)) return true
  const m = host.match(/^(\d+)\.(\d+)\.\d+\.\d+$/)
  if (!m) return false
  const a = Number(m[1]), b = Number(m[2])
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
}

export function validateApiBaseUrl(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  const parsed = new URL(trimmed)
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error('Base URL không được chứa user/password, query hoặc fragment.')
  }
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isPrivateHost(parsed.hostname))) {
    throw new Error('Dùng HTTPS cho provider, hoặc HTTP cho gateway trên máy/mạng nội bộ.')
  }
  return trimmed
}

function publicApiBaseUrl(value: string): string {
  if (!value) return '(built-in)'
  try {
    const parsed = new URL(value)
    if (parsed.username || parsed.password) return ''
    return value
  } catch {
    return ''
  }
}

function safeUpstreamMessage(value: unknown, max = 300): string {
  if (typeof value !== 'string') return ''
  return value
    .replace(/sk-[A-Za-z0-9_-]+/g, 'sk-***')
    .replace(/key=[^&\s]+/gi, 'key=***')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}

async function readBoundedText(res: Response, maxBytes = 256 * 1024): Promise<string> {
  if (!res.body) return ''
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let bytes = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > maxBytes) {
        await reader.cancel().catch(() => {})
        break
      }
      text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
  } finally {
    await reader.cancel().catch(() => {})
  }
  return text.slice(0, maxBytes)
}

function parseOptionalModel(value: unknown, label: string): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw new Error(`${label} không hợp lệ.`)
  const model = value.trim()
  if (!model) return ''
  if (model.length > 256 || /[\r\n\x00]/.test(model)) throw new Error(`${label} không hợp lệ.`)
  return model
}

// A valid 1x1 PNG. Vision probes send a real image so a text-only model or a
// gateway route that silently drops images cannot pass verification.
const VISION_TEST_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

async function testGeminiModel(
  config: BridgeConfig,
  model: string,
  withImage: boolean,
  timeoutMs: number
): Promise<{ ok: boolean; error?: string }> {
  if (!model.trim()) return { ok: false, error: 'Chưa chọn model Gemini.' }
  const modelName = model.replace(/^models\//, '')
  const parts = withImage
    ? [
        { inlineData: { mimeType: 'image/png', data: VISION_TEST_PNG_BASE64 } },
        { text: 'Reply with OK only.' }
      ]
    : [{ text: 'Reply with OK only.' }]
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName)}:generateContent`,
    {
      method: 'POST',
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.apiKey },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        // Thinking models spend part of the budget on reasoning; 256 can leave no visible text.
        generationConfig: { maxOutputTokens: 1024, temperature: 0 }
      })
    }
  )
  const body = await readBoundedText(res)
  const prefix = withImage ? `Vision model ${model}: ` : ''
  if (res.status !== 200) return { ok: false, error: `${prefix}Gemini ${res.status}: ${safeUpstreamMessage(body)}` }
  interface GeminiTestResponse {
    candidates?: Array<{ content?: { parts?: Array<{ text?: unknown; thought?: unknown }> } }>
    error?: { message?: string }
    promptFeedback?: { blockReason?: unknown }
  }
  let parsed: GeminiTestResponse | null = null
  try { parsed = JSON.parse(body) as GeminiTestResponse } catch { /* invalid JSON */ }
  if (!parsed || parsed.error) {
    return { ok: false, error: `${prefix}Gemini trả về 200 nhưng không phải generateContent hợp lệ.` }
  }
  if (parsed.promptFeedback?.blockReason) {
    return { ok: false, error: `${prefix}Gemini chặn prompt (${String(parsed.promptFeedback.blockReason)}).` }
  }
  const text = (parsed.candidates?.[0]?.content?.parts ?? [])
    .filter((part) => !part.thought)
    .map((part) => typeof part.text === 'string' ? part.text : '')
    .join('')
    .trim()
  if (!text) return { ok: false, error: `${prefix}Gemini không trả về nội dung text hợp lệ.` }
  return { ok: true }
}

async function testOpenAICompatibleModel(
  config: BridgeConfig,
  model: string,
  withImage: boolean,
  timeoutMs: number
): Promise<{ ok: boolean; error?: string }> {
  const base = openAIBaseUrl({ ...config, model })
  const content: string | ContentPart[] = withImage
    ? [
        { type: 'image_url', image_url: { url: `data:image/png;base64,${VISION_TEST_PNG_BASE64}`, detail: 'high' } },
        { type: 'text', text: 'Reply with OK only.' }
      ]
    : 'ping'
  const res = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.apiKey}` },
    signal: AbortSignal.timeout(timeoutMs),
    redirect: 'error',
    body: JSON.stringify({
      model,
      messages: [{ role: 'user', content }],
      max_tokens: withImage ? 64 : 16,
      stream: withImage
    })
  })
  const body = await readBoundedText(res)
  if (res.status !== 200) {
    const prefix = withImage ? `Vision model ${model}: ` : ''
    return { ok: false, error: `${prefix}${res.status}: ${safeUpstreamMessage(body)}` }
  }
  const prefix = withImage ? `Vision model ${model}: ` : ''
  if (body.trimStart().startsWith('data:') || /(^|\n)data:/.test(body)) {
    // Some gateways stream even when stream:false was requested. Detect real
    // text in SSE frames so a working vision model is not reported as invalid.
    let sawChoice = false
    let sawText = false
    for (const line of body.split('\n')) {
      if (!line.trim().startsWith('data:')) continue
      const data = line.trim().slice(5).trim()
      if (!data || data === '[DONE]') continue
      let parsed: { choices?: Array<{ delta?: { content?: unknown }; message?: { content?: unknown } }>; error?: { message?: string } } | null = null
      try { parsed = JSON.parse(data) } catch { continue }
      if (parsed?.error) return { ok: false, error: `${prefix}${safeUpstreamMessage(parsed.error.message ?? 'Provider stream error')}` }
      if (!Array.isArray(parsed?.choices)) continue
      sawChoice = true
      const choice = parsed.choices[0]
      const text = choice?.delta?.content ?? choice?.message?.content
      if (typeof text === 'string' && text.trim()) { sawText = true; break }
    }
    return sawChoice && sawText
      ? { ok: true }
      : { ok: false, error: `${prefix}Provider stream không có nội dung text hợp lệ.` }
  }
  let parsed: { choices?: unknown; error?: unknown } | null = null
  try { parsed = JSON.parse(body) as { choices?: unknown; error?: unknown } } catch { /* invalid JSON */ }
  if (!parsed || parsed.error || !Array.isArray(parsed.choices) || parsed.choices.length === 0) {
    return { ok: false, error: `${prefix}Provider trả về 200 nhưng không phải chat completion hợp lệ.` }
  }
  return { ok: true }
}

async function testProviderModel(
  config: BridgeConfig,
  model: string,
  withImage: boolean,
  timeoutMs: number
): Promise<{ ok: boolean; error?: string }> {
  // Pin transport from the main config; a vision model ID must not reroute the
  // same key to a different provider/base URL.
  const provider = detectProvider(config)
  const candidate = {
    ...config,
    provider,
    apiBaseUrl: provider === 'gemini' ? '' : openAIBaseUrl(config),
    model
  }
  if (provider === 'gemini') return testGeminiModel(candidate, model, withImage, timeoutMs)
  return testOpenAICompatibleModel(candidate, model, withImage, timeoutMs)
}

export async function testConnection(config: BridgeConfig): Promise<{ ok: boolean; warning?: string; error?: string }> {
  if (!config.apiKey) return { ok: false, error: 'Chưa nhập API key.' }
  try {
    // The main model must work for text. Vision failures are reported as a
    // warning: the runtime chain can still fall back to the main model.
    const main = await testProviderModel(config, config.model, false, 15000)
    if (!main.ok) return main

    const visionModels = [...new Set([config.visionModel ?? '', config.visionFallbackModel ?? '']
      .map((model) => model.trim()).filter(Boolean))]
    const failures: string[] = []
    for (const model of visionModels) {
      try {
        const result = await testProviderModel(config, model, true, 40000)
        if (!result.ok) failures.push(result.error ?? `Vision model ${model} không phản hồi.`)
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error)
        failures.push(`Vision model ${model}: ${safeUpstreamMessage(msg)}`)
      }
    }
    return failures.length
      ? { ok: true, warning: `Model chính OK, nhưng: ${failures.join(' ')}` }
      : { ok: true }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error)
    return { ok: false, error: safeUpstreamMessage(msg) }
  }
}

function sendSSE(res: http.ServerResponse, data: string) {
  if (res.writableEnded || res.destroyed) return
  res.write(`data: ${JSON.stringify(data)}\n\n`)
}

function sendSSEError(res: http.ServerResponse, error: string) {
  if (res.writableEnded || res.destroyed) return
  res.write(`data: ${JSON.stringify({ __error: error })}\n\n`)
  res.end()
}

function sendSSEDone(res: http.ServerResponse) {
  if (res.writableEnded || res.destroyed) return
  res.write('data: [DONE]\n\n')
  res.end()
}

// Text requests use the main model. Image requests use the dedicated vision
// model, then an optional fallback vision model, then the main model. All
// candidates share the same key/provider/base URL.
function requestModelChain(config: BridgeConfig, hasImage: boolean): string[] {
  if (!hasImage) return [config.model]
  const primary = (config.visionModel ?? '').trim()
  if (!primary) return [config.model]
  const fallback = (config.visionFallbackModel ?? '').trim()
  return [...new Set([primary, fallback, config.model].filter(Boolean))]
}

const configuredVisionTimeout = (globalThis as { __syntheticVisionTimeoutMs?: unknown }).__syntheticVisionTimeoutMs
const VISION_FIRST_TOKEN_TIMEOUT_MS = typeof configuredVisionTimeout === 'number' && configuredVisionTimeout > 0
  ? configuredVisionTimeout
  : 20000

async function handleAsk(req: AskRequest, res: http.ServerResponse, contexts: MeetingContextStore, preflights: MeetingPreflightStore): Promise<void> {
  if (!req || typeof req.question !== 'string' || !req.question.trim()) {
    res.writeHead(400)
    res.end('Invalid question')
    return
  }
  let config = getConfig()
  let meetingContext: string | undefined
  if (req.meetingSession !== undefined) {
    try {
      const model = preflights.validate(req.meetingSession.preflightToken, config)
      config = { ...config, provider: detectProvider(config), model }
    } catch (error) {
      res.writeHead(428)
      res.end(error instanceof Error ? error.message : 'Test Connection lại trước khi bắt đầu phiên.')
      return
    }
    try {
      validateMeetingImage(req.imagePath, config.visionSupported)
      const session = contexts.resolve(req.meetingSession)
      meetingContext = session.context
      res.setHeader('X-Meeting-Session', session.id)
    } catch (error) {
      res.writeHead(error instanceof MeetingContextError ? error.status : 400)
      res.end(error instanceof Error ? error.message : 'Invalid meeting session')
      return
    }
  } else if (req.imagePath) {
    try {
      validateCodingImage(req.imagePath, config.visionSupported)
    } catch (error) {
      res.writeHead(400)
      res.end(error instanceof Error ? error.message : 'Invalid coding image')
      return
    }
  }
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
  res.setHeader('Cache-Control', 'no-cache')
  res.setHeader('Connection', 'keep-alive')

  if (!config.apiKey) {
    sendSSEError(
      res,
      'API key not configured.\n\n' +
        'In Cursor: Cmd+Shift+P → "Coding Support: Open Settings"\n' +
        'Set "Api Key" to your API key.'
    )
    return
  }

  if (!req.meetingSession && !isVerified(config)) {
    sendSSEError(
      res,
      'Chưa xác minh kết nối. Mở Setup trong overlay và bấm "Test Connection" trước khi sử dụng.'
    )
    return
  }

  // Meeting uses the model the user chose and tested in preflight, never the
  // coding vision routing from settings.
  const modelChain = req.meetingSession ? [config.model] : requestModelChain(config, !!req.imagePath)
  // Pin the transport once from the top-level config. Re-deriving it from each
  // candidate model ID could send the same key to a different provider/host.
  const pinnedProvider = detectProvider(config)
  const pinnedBaseUrl = pinnedProvider === 'gemini' ? '' : openAIBaseUrl(config)
  log(`Using provider: ${pinnedProvider}, model: ${modelChain[0]}${modelChain.length > 1 ? ` (fallback: ${modelChain.slice(1).join(' -> ')})` : ''}`)
  // Coding history is renderer-owned and bounded; Meeting keeps its own cached
  // context and must not receive duplicated transcript turns.
  const history = req.meetingSession ? [] : normalizeChatHistory(req.history)

  const controller = new AbortController()
  const disconnect = () => { if (!res.writableEnded) controller.abort() }
  res.once('close', disconnect)
  try {
    const truncationNote = !req.meetingSession
    let lastError: Error | null = null
    for (let index = 0; index < modelChain.length; index++) {
      if (controller.signal.aborted) break
      const model = modelChain[index]
      const attemptConfig = { ...config, provider: pinnedProvider, apiBaseUrl: pinnedBaseUrl, model }
      const state = { emitted: false }
      const attemptController = new AbortController()
      const forwardAbort = () => attemptController.abort(controller.signal.reason)
      controller.signal.addEventListener('abort', forwardAbort, { once: true })
      // Only non-final attempts get a first-token deadline. The final candidate
      // is the user's main model and keeps the pre-existing (slower) budget.
      const firstTokenTimer = index < modelChain.length - 1
        ? setTimeout(() => attemptController.abort(), VISION_FIRST_TOKEN_TIMEOUT_MS)
        : undefined
      const onChunk = (chunk: string) => {
        if (attemptController.signal.aborted) return
        if (!state.emitted) {
          state.emitted = true
          if (firstTokenTimer) clearTimeout(firstTokenTimer)
        }
        sendSSE(res, chunk)
      }
      const run = async (priorTurns: ChatTurn[]) => {
        if (pinnedProvider === 'gemini') {
          await callGemini(attemptConfig, req.question, req.imagePath ?? null, onChunk, meetingContext, attemptController.signal, priorTurns, truncationNote)
        } else {
          const messages = buildOpenAIMessages(req.question, req.imagePath ?? null, attemptConfig, meetingContext, priorTurns)
          await callOpenAI(attemptConfig, messages, onChunk, attemptController.signal, truncationNote)
        }
      }
      try {
        try {
          await run(history)
        } catch (error) {
          const inputTooLong = error instanceof ProviderHttpError && error.status === 400
            && (error.providerCode === 'context_length_exceeded'
              || /context[ _-]+length[ _-]+exceeded|maximum context length|input token count(?:\s*\([\d,]+\))?\s+exceeds/i.test(error.message))
          if (!history.length || !inputTooLong || state.emitted || attemptController.signal.aborted) throw error
          log('Provider rejected the prompt size; retrying the current Coding question without history')
          await run([])
        }
        lastError = null
        break
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error))
        if (controller.signal.aborted) throw error
        // Never replay a partially streamed answer: that would duplicate text
        // already shown to the user. Fall back only before the first chunk.
        if (state.emitted || index === modelChain.length - 1) throw error
        log(`Model ${model} failed before output; trying ${modelChain[index + 1]}: ${safeUpstreamMessage(lastError.message)}`)
      } finally {
        if (firstTokenTimer) clearTimeout(firstTokenTimer)
        controller.signal.removeEventListener('abort', forwardAbort)
      }
    }
    if (lastError) throw lastError
    if (!controller.signal.aborted) sendSSEDone(res)
  } catch (err) {
    if (!controller.signal.aborted) {
      const msg = err instanceof Error ? err.message : String(err)
      log(`API error: ${msg}`)
      sendSSEError(res, msg)
    }
  } finally { res.removeListener('close', disconnect) }
}

// ---------------------------------------------------------------------------
// Active editor context (text is more accurate than OCR for real code)
// ---------------------------------------------------------------------------

export interface EditorContext {
  ok: true
  file: string
  language: string
  line: number
  selected: boolean
  code: string
  truncated: boolean
  diagnostics: Array<{ severity: string; message: string; line: number }>
}

export function readEditorContext(): EditorContext {
  const editor = vscode.window.activeTextEditor
  if (!editor) throw new Error('Mở một file trong Cursor trước khi lấy code.')
  const document = editor.document
  const selection = editor.selection
  const selected = !selection.isEmpty
  const start = selection.start ?? selection.active
  const end = selection.end ?? selection.active
  const MAX_CONTEXT_LINES = 160
  const MAX_LINE_CHARS = 4000
  const MAX_CODE_CHARS = 16000
  const startLine = selected ? start.line : Math.max(0, selection.active.line - 80)
  const endLine = selected
    ? Math.min(document.lineCount - 1, end.line, startLine + MAX_CONTEXT_LINES - 1)
    : Math.min(document.lineCount - 1, selection.active.line + 80)
  let truncated = selected && end.line > endLine
  const chunks: string[] = []
  let total = 0
  // Read line-by-line so a select-all or a minified line cannot allocate the
  // entire document before the 16k cap is applied.
  let line = startLine
  for (; line <= endLine && total < MAX_CODE_CHARS; line++) {
    const startChar = Number.isFinite(start.character) ? start.character : 0
    const endChar = Number.isFinite(end.character) ? end.character : startChar + MAX_LINE_CHARS
    const from = selected && line === start.line ? startChar : 0
    const requestedTo = selected && line === end.line ? endChar : from + MAX_LINE_CHARS
    const to = Math.max(from, Math.min(requestedTo, from + MAX_LINE_CHARS))
    const text = document.getText(new vscode.Range(line, from, line, to))
    if (requestedTo > to || (text.length >= MAX_LINE_CHARS && (!selected || line !== end.line))) truncated = true
    chunks.push(text)
    total += text.length + 1
  }
  if (line <= endLine) truncated = true
  let raw = chunks.join('\n')
  if (raw.length > MAX_CODE_CHARS) {
    raw = raw.slice(0, MAX_CODE_CHARS)
    truncated = true
  }
  const relative = typeof vscode.workspace.asRelativePath === 'function'
    ? vscode.workspace.asRelativePath(document.uri, false)
    : document.fileName
  const safeRelative = relative && !path.isAbsolute(relative) && !relative.split(/[\\/]/).includes('..')
    ? relative : path.basename(document.fileName)
  let diagnostics: EditorContext['diagnostics'] = []
  try {
    diagnostics = (vscode.languages.getDiagnostics(document.uri) ?? []).slice(0, 20).map((item) => ({
      severity: item.severity === vscode.DiagnosticSeverity.Error ? 'error'
        : item.severity === vscode.DiagnosticSeverity.Warning ? 'warning' : 'info',
      message: String(item.message).slice(0, 300),
      line: item.range.start.line + 1
    }))
  } catch {
    // Diagnostics are optional; code context still works.
  }
  return {
    ok: true,
    file: safeRelative,
    language: document.languageId,
    line: selection.active.line + 1,
    selected,
    code: raw,
    truncated,
    diagnostics
  }
}

// ---------------------------------------------------------------------------
// HTTP server
// ---------------------------------------------------------------------------

function startServer(context: vscode.ExtensionContext): http.Server {
  if (!(globalThis as { __syntheticBridgeAllowNoToken?: boolean }).__syntheticBridgeAllowNoToken) ensureBridgeToken()
  const contexts = new MeetingContextStore()
  const preflights = new MeetingPreflightStore()
  const srv = http.createServer((req, res) => {
    // Only the local Electron main/Node client uses this API, never a web page.
    if (req.headers.origin !== undefined || req.method === 'OPTIONS') {
      res.writeHead(403)
      res.end()
      return
    }
    if (!requestAuthorized(req)) {
      res.writeHead(401, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify({ ok: false, error: 'Unauthorized bridge token' }))
      return
    }

    if (handleMeetingPreflight(req, res, getConfig(), preflights)) return

    if (req.method === 'GET' && req.url === '/context') {
      res.setHeader('Content-Type', 'application/json')
      res.setHeader('Cache-Control', 'no-store')
      try {
        const context = readEditorContext()
        res.writeHead(200)
        res.end(JSON.stringify(context))
      } catch (error) {
        res.writeHead(200)
        res.end(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : 'Không đọc được editor.' }))
      }
      return
    }

    if (req.method === 'GET' && req.url === '/ping') {
      const config = getConfig()
      const provider = detectProvider(config)
      res.setHeader('Content-Type', 'application/json')
      res.writeHead(200)
      res.end(
        JSON.stringify({
          status: 'ok',
          meetingSessions: true,
          meetingImages: true,
          meetingPreflight: true,
          codingHistory: true,
          editorContext: true,
          provider,
          model: config.model,
          visionModel: config.visionModel,
          visionFallbackModel: config.visionFallbackModel,
          hasKey: !!config.apiKey,
          visionSupported: config.visionSupported,
          verified: isVerified(config),
          apiBaseUrl: publicApiBaseUrl(config.apiBaseUrl)
        })
      )
      return
    }

    if (req.method === 'POST' && req.url === '/test-connection') {
      let body = ''
      let bytes = 0
      let oversized = false
      req.setEncoding('utf8')
      req.on('data', (chunk: string) => {
        bytes += Buffer.byteLength(chunk)
        if (bytes > 16 * 1024) {
          if (!oversized) {
            res.writeHead(413, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ ok: false, error: 'Request too large' }))
          }
          oversized = true
          body = ''
        } else if (!oversized) body += chunk
      })
      req.on('error', () => { if (!res.writableEnded) res.end() })
      req.on('end', async () => {
        if (oversized) return
        res.setHeader('Content-Type', 'application/json')
        let respond = true
        try {
          const parsed = JSON.parse(body || '{}') as Partial<BridgeConfig> & { persist?: boolean }
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            throw new Error('Invalid JSON')
          }
          const persist = parsed.persist === true
          const provider = parsed.provider ?? getConfig().provider
          if (provider !== 'auto' && provider !== 'openai' && provider !== 'gemini') {
            throw new Error('Nhà cung cấp không hợp lệ.')
          }
          // Never fall back to the stored key: a caller-supplied base URL must
          // not be able to make the bridge send the user's saved key elsewhere.
          const apiKey = typeof parsed.apiKey === 'string' ? parsed.apiKey.trim() : ''
          if (!apiKey) throw new Error('Nhập API key để kiểm tra kết nối.')
          const model = typeof parsed.model === 'string' ? parsed.model.trim() : ''
          if (!model || model.length > 256 || /[\r\n\x00]/.test(model)) throw new Error('Model không hợp lệ.')
          const visionModel = parseOptionalModel(parsed.visionModel, 'Vision model')
          const visionFallbackModel = parseOptionalModel(parsed.visionFallbackModel, 'Vision fallback model')
          if (visionFallbackModel && !visionModel) {
            throw new Error('Chọn Vision model trước khi đặt model dự phòng.')
          }
          const apiBaseUrl = validateApiBaseUrl(typeof parsed.apiBaseUrl === 'string' ? parsed.apiBaseUrl : '')
          const candidate: BridgeConfig = {
            apiKey,
            provider,
            model,
            visionModel,
            visionFallbackModel,
            visionSupported: typeof parsed.visionSupported === 'boolean' ? parsed.visionSupported : getConfig().visionSupported,
            apiBaseUrl: provider === 'gemini' ? '' : apiBaseUrl
          }

          const result = await testConnection(candidate)
          if (result.ok && persist) {
            const cfg = vscode.workspace.getConfiguration('codingSupport')
            try {
              await cfg.update('apiKey', candidate.apiKey, vscode.ConfigurationTarget.Global)
              await cfg.update('provider', candidate.provider, vscode.ConfigurationTarget.Global)
              await cfg.update('model', candidate.model, vscode.ConfigurationTarget.Global)
              await cfg.update('visionModel', candidate.visionModel, vscode.ConfigurationTarget.Global)
              await cfg.update('visionFallbackModel', candidate.visionFallbackModel, vscode.ConfigurationTarget.Global)
              await cfg.update('apiBaseUrl', candidate.apiBaseUrl, vscode.ConfigurationTarget.Global)
              await cfg.update('visionSupported', candidate.visionSupported, vscode.ConfigurationTarget.Global)
              await markVerified(candidate)
            } catch (error) {
              res.writeHead(200)
              respond = false
              res.end(JSON.stringify({ ok: false, error: `Không lưu được cấu hình: ${safeUpstreamMessage(error instanceof Error ? error.message : String(error))}` }))
              return
            }
          }
          res.writeHead(200)
          respond = false
          res.end(JSON.stringify({ ...result, verified: result.ok && persist ? true : isVerified(getConfig()) }))
        } catch (error) {
          if (!res.headersSent) res.writeHead(400)
          respond = false
          res.end(JSON.stringify({ ok: false, error: safeUpstreamMessage(error instanceof Error ? error.message : String(error)) }))
        } finally {
          if (respond && !res.writableEnded) res.end(JSON.stringify({ ok: false, error: 'Không xử lý được yêu cầu.' }))
        }
      })
      return
    }

    if (req.method === 'POST' && req.url === '/ask') {
      let body = ''
      let bytes = 0
      let oversized = false
      req.setEncoding('utf8')
      req.on('data', (chunk: string) => {
        bytes += Buffer.byteLength(chunk)
        if (bytes > 512 * 1024) {
          if (!oversized) { res.writeHead(413); res.end('Request too large') }
          oversized = true
          body = ''
        } else if (!oversized) body += chunk
      })
      req.on('end', () => {
        if (oversized) return
        let parsed: AskRequest
        try {
          parsed = JSON.parse(body)
        } catch {
          res.writeHead(400)
          res.end('Invalid JSON')
          return
        }
        handleAsk(parsed, res, contexts, preflights).catch((err) => {
          log(`Unhandled: ${err}`)
          if (!res.headersSent) {
            res.writeHead(500)
            res.end(String(err))
          }
        })
      })
      return
    }

    res.writeHead(404)
    res.end('Not found')
  })

  srv.listen(PORT, '127.0.0.1', () => {
    log(`Bridge running on http://127.0.0.1:${PORT}`)
    updateStatusBar(true)
    vscode.window.setStatusBarMessage(`$(zap) Coding Support Bridge ready on :${PORT}`, 4000)
  })

  srv.on('error', (err) => {
    log(`Server error: ${err.message}`)
    if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      vscode.window.showWarningMessage(
        `Coding Support Bridge: port ${PORT} already in use.`
      )
    } else {
      vscode.window.showErrorMessage(`Coding Support Bridge error: ${err.message}`)
    }
    updateStatusBar(false)
  })

  context.subscriptions.push({ dispose: () => srv.close() })
  return srv
}

// ---------------------------------------------------------------------------
// Status bar
// ---------------------------------------------------------------------------

function updateStatusBar(running: boolean) {
  if (!statusBarItem) return
  if (running) {
    statusBarItem.text = `$(zap) Bridge :${PORT}`
    statusBarItem.tooltip = `Coding Support Bridge running on port ${PORT}`
    statusBarItem.backgroundColor = undefined
  } else {
    statusBarItem.text = `$(warning) Bridge offline`
    statusBarItem.tooltip = 'Bridge failed. Click to retry.'
    statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground')
  }
  statusBarItem.show()
}

// ---------------------------------------------------------------------------
// Activate / Deactivate
// ---------------------------------------------------------------------------

export function activate(context: vscode.ExtensionContext) {
  log('Activated')
  extensionContext = context

  statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100)
  statusBarItem.command = 'codingSupport.restart'
  context.subscriptions.push(statusBarItem)

  server = startServer(context)

  context.subscriptions.push(
    vscode.commands.registerCommand('codingSupport.restart', () => {
      if (server) {
        server.close(() => { server = startServer(context) })
      } else {
        server = startServer(context)
      }
    })
  )

  context.subscriptions.push(
    vscode.commands.registerCommand('codingSupport.openSettings', () => {
      vscode.commands.executeCommand('workbench.action.openSettings', 'codingSupport')
    })
  )
}

export function deactivate() {
  if (server) {
    server.close()
    server = null
  }
}
