import { useEffect, useRef, useState } from 'react'
import { groupedModels, modelLabel, preferredModel } from '../shared/model-options'
import { saveText, storedText } from './preferences'
import OverlayIcon from './OverlayIcon'
import QuitButton from './QuitButton'
import './provider-setup.css'

export interface BridgeStatus {
  ok: boolean; hasKey: boolean; verified: boolean; provider?: string; model?: string; visionModel?: string; visionFallbackModel?: string; apiBaseUrl?: string; visionSupported?: boolean; meetingSessions?: boolean; codingHistory?: boolean; editorContext?: boolean; unauthorized?: boolean
}
const STORAGE_KEY = 'coding-support.provider-setup.v1'
type Provider = 'auto' | 'gemini' | 'openai'
interface SavedFields { apiKey: string; provider: Provider; model: string; visionModel: string; visionFallbackModel: string; apiBaseUrl: string; visionSupported: boolean }
// Prefer vision models on the same working gateway route as the main model
// before cross-route options. All are only suggestions; Test Connection still
// verifies each one and the user can pick another catalog entry.
const VISION_PREFERRED = ['ocg/glm-5.3-flash', 'ocg/claude-haiku-5-5', 'ocg/minimax-m3', 'vibe-vision', 'gemini/gemini-3.5-flash-lite']
function firstVisionModel(models: string[]): string {
  return VISION_PREFERRED.find((id) => models.includes(id)) ?? ''
}
function secondVisionModel(models: string[], primary: string): string {
  return VISION_PREFERRED.find((id) => id !== primary && models.includes(id)) ?? ''
}
function loadSaved(status: BridgeStatus): SavedFields {
  let data: Partial<SavedFields> = {}
  try { data = JSON.parse(storedText(STORAGE_KEY, '{}')) ?? {} } catch { /* An invalid draft must not block setup. */ }
  const savedProvider = ['auto', 'gemini', 'openai'].includes(data.provider ?? '') ? data.provider! : undefined
  const bridgeProvider = ['auto', 'gemini', 'openai'].includes(status.provider ?? '') ? status.provider as Provider : undefined
  const provider = savedProvider ?? bridgeProvider ?? 'openai'
  const bridgeBase = status.apiBaseUrl && status.apiBaseUrl !== '(built-in)' ? status.apiBaseUrl : ''
  const savedBaseRaw = typeof data.apiBaseUrl === 'string' ? data.apiBaseUrl : undefined
  const savedBase = savedBaseRaw === '(built-in)' ? '' : savedBaseRaw
  // Gemini is direct Google API; do not reuse the OpenAI/9Router URL. A
  // built-in provider is represented as an empty field, never "(built-in)".
  const apiBaseUrl = provider === 'gemini'
    ? ''
    : (savedBase !== undefined ? savedBase : bridgeBase || (status.ok ? '' : 'https://9router.darkb-tech.io.vn/v1'))
  return {
    apiKey: typeof data.apiKey === 'string' ? data.apiKey : '',
    provider,
    model: typeof data.model === 'string' ? data.model : status.model ?? '',
    visionModel: typeof data.visionModel === 'string' ? data.visionModel : status.visionModel ?? '',
    visionFallbackModel: typeof data.visionFallbackModel === 'string' ? data.visionFallbackModel : status.visionFallbackModel ?? '',
    apiBaseUrl,
    visionSupported: typeof data.visionSupported === 'boolean' ? data.visionSupported : status.visionSupported ?? false
  }
}

export default function SetupScreen({ status, onVerified, onClose }: { status: BridgeStatus; onVerified: (options?: { keepOpen?: boolean }) => void; onClose?: () => void }) {
  const [fields, setFields] = useState(() => loadSaved(status))
  const [models, setModels] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [testing, setTesting] = useState(false)
  const [saved, setSaved] = useState(true)
  const [message, setMessage] = useState('Nhập key để tải danh sách model của tài khoản.')
  const [result, setResult] = useState<{ ok: boolean; warning?: boolean; message: string } | null>(null)
  const [refresh, setRefresh] = useState(0)
  const epoch = useRef(0)
  const visionDefaulted = useRef(false)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; epoch.current++ } }, [])
  useEffect(() => { setSaved(saveText(STORAGE_KEY, JSON.stringify(fields))) }, [fields])
  function update<K extends keyof SavedFields>(key: K, value: SavedFields[K]) {
    if (key === 'apiKey' || key === 'apiBaseUrl' || key === 'provider') {
      epoch.current++
      visionDefaulted.current = false
    }
    setFields((old) => {
      if (key === 'provider') {
        const provider = value as Provider
        return { ...old, provider, apiBaseUrl: provider === 'gemini' ? '' : old.apiBaseUrl, visionModel: '', visionFallbackModel: '' }
      }
      if (key === 'visionModel') {
        const visionModel = value as string
        return { ...old, visionModel, visionFallbackModel: visionModel ? old.visionFallbackModel : '' }
      }
      return { ...old, [key]: value }
    })
    setResult(null)
  }
  useEffect(() => {
    const request = ++epoch.current
    setModels([])
    setResult(null)
    if (!fields.apiKey.trim()) { setLoading(false); setMessage('Nhập key để tải danh sách model của tài khoản.'); return }
    setLoading(true)
    setMessage('Đang tải model từ provider…')
    const timer = setTimeout(async () => {
      try {
        const response = await window.api.bridge.models(fields)
        if (!mounted.current || request !== epoch.current) return
        if (!response.ok || !response.models?.length) throw new Error(response.error || 'Catalog trống. Bấm Tải lại để thử lại.')
        setModels(response.models)
        setFields((old) => {
          const next = { ...old, model: preferredModel(response.models!, old.model, status.model) }
          // First successful catalog load (or a changed catalog): suggest a fast
          // vision pair only when no valid primary is already selected. The pair
          // still needs the Test Connection warning check because gateway plans
          // and upstream routes change often.
          if (!visionDefaulted.current || (next.visionModel && !response.models!.includes(next.visionModel))) {
            visionDefaulted.current = true
            const needsPrimary = !next.visionModel || !response.models!.includes(next.visionModel)
            if (needsPrimary) {
              next.visionModel = firstVisionModel(response.models!)
              next.visionFallbackModel = next.visionModel ? secondVisionModel(response.models!, next.visionModel) : ''
            } else if (next.visionFallbackModel && !response.models!.includes(next.visionFallbackModel)) {
              next.visionFallbackModel = ''
            }
          }
          return next
        })
        setMessage(`${response.models.length} model từ tài khoản · chọn một model rồi kiểm tra kết nối.`)
      } catch (error) {
        if (mounted.current && request === epoch.current) setMessage(error instanceof Error ? error.message : 'Không tải được model. Thử lại.')
      } finally { if (mounted.current && request === epoch.current) setLoading(false) }
    }, 650)
    return () => { clearTimeout(timer); epoch.current++ }
  }, [fields.apiKey, fields.apiBaseUrl, fields.provider, refresh])

  async function test() {
    if (testing || !fields.model.trim()) return
    const request = ++epoch.current
    setTesting(true); setResult(null)
    try {
      const response = await window.api.bridge.testConnection({ ...fields, apiKey: fields.apiKey.trim(), apiBaseUrl: fields.apiBaseUrl.trim() }, true)
      if (!mounted.current || request !== epoch.current) return
      setResult({
        ok: response.ok,
        warning: !!response.warning,
        message: response.ok
          ? (response.warning ? `Đã lưu cấu hình text. ${response.warning}` : 'Kết nối thành công. Đã lưu cấu hình.')
          : response.error || 'Không kết nối được. Kiểm tra key và model rồi thử lại.'
      })
      if (response.ok) onVerified({ keepOpen: !!response.warning })
    } catch { if (mounted.current && request === epoch.current) setResult({ ok: false, message: 'Không kết nối được Bridge. Kiểm tra Cursor rồi thử lại.' }) }
    finally { if (mounted.current) setTesting(false) }
  }
  return <section className="provider-setup" aria-label="Cấu hình provider"
    onMouseDownCapture={() => { void window.api.toggleFocusable(true) }}
    onFocusCapture={() => { void window.api.toggleFocusable(true) }}
    onBlurCapture={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) void window.api.toggleFocusable(false) }}>
    <header className="provider-top"><strong><OverlayIcon name="spark" /> Meeting Copilot</strong>
      <div><button type="button" onClick={() => { void window.api.setMinimized(true); window.dispatchEvent(new Event('overlay-minimized')) }} title="Thu gọn thành thanh nhỏ">Thu gọn</button>{onClose && <button type="button" disabled={testing} onClick={onClose}>Đóng</button>}<QuitButton /></div>
    </header>
    <div className="provider-content">
      <h1>Kết nối AI của bạn</h1>
      <p>Cấu hình một lần, lần sau tiếp tục ngay. Model được tải từ chính tài khoản của bạn.</p>
      {status.ok && status.model && (
        <p className="provider-note">Bridge đang dùng: {status.provider ?? '?'} · {status.model}{status.visionModel ? ` · vision: ${status.visionModel}` : ''}</p>
      )}
      {!status.ok && <div className="provider-message is-error" role="alert">
        {status.unauthorized
          ? 'Bridge đang chạy nhưng từ chối token cục bộ. Cài overlay 1.0.17+ / Bridge 1.0.14+ rồi Reload Cursor, hoặc kiểm tra ~/.coding-support-bridge/token.'
          : 'Chưa thấy Bridge tại cổng 3799. Mở Cursor và bật Coding Support Bridge 1.0.14+. Bạn vẫn có thể lưu thông tin và tải model tại đây.'}
      </div>}
      <fieldset disabled={testing}>
        <label htmlFor="provider-base">Base URL</label>
        <input id="provider-base" value={fields.apiBaseUrl} onChange={(e) => update('apiBaseUrl', e.target.value)} placeholder={fields.provider === 'gemini' ? 'Để trống khi dùng Google Gemini' : 'https://9router.darkb-tech.io.vn/v1'} spellCheck={false} />
        {fields.provider === 'gemini' && <p className="provider-note">Gemini trực tiếp dùng Google API; Base URL được bỏ qua.</p>}
        <label htmlFor="provider-key">API key</label>
        <input id="provider-key" type="password" value={fields.apiKey} onChange={(e) => update('apiKey', e.target.value)} placeholder="Dán API key của bạn" autoComplete="off" spellCheck={false} />
        <div className="provider-columns">
          <div><label htmlFor="provider-type">Giao thức</label><select id="provider-type" value={fields.provider} onChange={(e) => update('provider', e.target.value as Provider)}>
            <option value="openai">OpenAI / 9Router</option><option value="gemini">Google Gemini trực tiếp</option><option value="auto">Tự nhận diện</option>
          </select></div>
          <div><label htmlFor="provider-model">Model mặc định</label><select id="provider-model" value={fields.model} disabled={loading || !models.length} onChange={(e) => update('model', e.target.value)}>
            {!models.includes(fields.model) && <option value={fields.model}>{fields.model || (loading ? 'Đang tải model…' : 'Cần tải danh sách model')}</option>}
            {groupedModels(models).map(([group, ids]) => <optgroup key={group} label={group}>{ids.map((id) => <option key={id} value={id}>{modelLabel(id)}</option>)}</optgroup>)}
          </select></div>
        </div>
        <label htmlFor="provider-manual-model">Hoặc nhập model ID thủ công</label>
        <input id="provider-manual-model" value={fields.model} onChange={(e) => update('model', e.target.value)} placeholder="vd: gpt-4o / gemini-2.5-flash / model của gateway" spellCheck={false} />
        <div className="provider-columns">
          <div><label htmlFor="provider-vision-model">Model cho ảnh (Vision)</label><select id="provider-vision-model" value={fields.visionModel} disabled={loading || !models.length} onChange={(e) => update('visionModel', e.target.value)}>
            <option value="">Dùng model mặc định</option>
            {!!fields.visionModel && !models.includes(fields.visionModel) && <option value={fields.visionModel}>{fields.visionModel}</option>}
            {groupedModels(models).map(([group, ids]) => <optgroup key={group} label={group}>{ids.map((id) => <option key={id} value={id}>{modelLabel(id)}</option>)}</optgroup>)}
          </select></div>
          <div><label htmlFor="provider-vision-fallback">Dự phòng cho ảnh</label><select id="provider-vision-fallback" value={fields.visionFallbackModel} disabled={loading || !models.length || !fields.visionModel} onChange={(e) => update('visionFallbackModel', e.target.value)}>
            <option value="">Không dùng / model mặc định</option>
            {!!fields.visionFallbackModel && !models.includes(fields.visionFallbackModel) && <option value={fields.visionFallbackModel}>{fields.visionFallbackModel}</option>}
            {groupedModels(models).map(([group, ids]) => <optgroup key={group} label={group}>{ids.map((id) => <option key={id} value={id}>{modelLabel(id)}</option>)}</optgroup>)}
          </select></div>
        </div>
        <p className="provider-note">Text dùng model mặc định. Khi có ảnh: Vision → dự phòng → model mặc định. Tất cả dùng chung API key và Base URL; ảnh chỉ được gửi khi bật quyền bên dưới.</p>
        <div className="provider-catalog-status"><p role="status">{message}</p><button type="button" onClick={() => setRefresh((n) => n + 1)} disabled={loading || !fields.apiKey.trim()}>Tải lại</button></div>
        <label className="provider-checkbox"><input type="checkbox" checked={fields.visionSupported} onChange={(e) => update('visionSupported', e.target.checked)} /> Cho phép gửi ảnh (Coding và Meeting)</label>
        <p className="provider-note">Đây là quyền gửi ảnh; model Vision được kiểm tra bằng một ảnh 1×1 khi bấm Kiểm tra kết nối. Nếu Vision lỗi, cấu hình text vẫn được lưu và runtime sẽ tự fallback.</p>
      </fieldset>
      {result && <p role="status" className={`provider-message ${result.ok ? (result.warning ? 'is-warning' : 'is-ok') : 'is-error'}`}>{result.message}</p>}
      <button type="button" className="provider-primary" onClick={() => { void test() }} disabled={testing || loading || !status.ok || !fields.model.trim()}>{testing ? 'Đang kiểm tra kết nối…' : 'Kiểm tra kết nối & tiếp tục'} <OverlayIcon name="arrow" /></button>
      <p className="provider-note">{saved ? 'Thông tin tự lưu trên máy này, gồm API key (không mã hoá trong localStorage).' : 'Không lưu được trên máy. Kiểm tra quyền lưu trữ trước khi đóng app.'} Không đưa vào source dự án. Key chỉ gửi tới provider bạn cấu hình và Bridge cục bộ.</p>
    </div>
  </section>
}
