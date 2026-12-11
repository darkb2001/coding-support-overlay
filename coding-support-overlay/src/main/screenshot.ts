import { desktopCapturer, DesktopCapturerSource, app, screen, type Display } from 'electron'
import fs from 'fs'
import path from 'path'

const SCREENSHOT_DIR = path.join(app.getPath('userData'), 'screenshots')
const KEEP_SCREENSHOTS = 3
// Keep code text readable while bounding upload/vision tokens. 1920x1080 is the
// proven readability/speed point; larger physical displays are downscaled.
const MAX_CAPTURE_WIDTH = 1920
const MAX_CAPTURE_HEIGHT = 1080

export interface ScreenshotCapture {
  path: string
  displayId: string
  displayName: string
}

function ensureDir(): void {
  if (!fs.existsSync(SCREENSHOT_DIR)) {
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true, mode: 0o700 })
  }
  try { fs.chmodSync(SCREENSHOT_DIR, 0o700) } catch { /* best effort */ }
}

function targetDisplay(displayId?: string): Display {
  const displays = screen.getAllDisplays()
  if (displayId) {
    const match = displays.find((display) => String(display.id) === String(displayId))
    if (match) return match
  }
  // The cursor is the best signal for the screen the user is currently
  // working on; the primary display is only a last resort.
  return screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
}

// Preserve native text sharpness without sending an unbounded 4K image.
function captureSize(display: Display): { width: number; height: number } {
  const physicalWidth = Math.max(1, Math.round(display.size.width * display.scaleFactor))
  const physicalHeight = Math.max(1, Math.round(display.size.height * display.scaleFactor))
  const scale = Math.min(1, MAX_CAPTURE_WIDTH / physicalWidth, MAX_CAPTURE_HEIGHT / physicalHeight)
  return {
    width: Math.max(1, Math.round(physicalWidth * scale)),
    height: Math.max(1, Math.round(physicalHeight * scale))
  }
}

export async function captureScreen(displayId?: string): Promise<ScreenshotCapture> {
  ensureDir()
  const display = targetDisplay(displayId)
  const thumbnailSize = captureSize(display)

  let sources: DesktopCapturerSource[]
  try {
    sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    throw new Error(
      `Screen capture failed: ${msg}\n\nFix: System Settings → Privacy & Security → Screen Recording → enable Coding Support`
    )
  }

  if (!sources.length) {
    throw new Error(
      'No screen sources found.\n\nFix: System Settings → Privacy & Security → Screen Recording → enable Coding Support, then restart the app.'
    )
  }

  // Match the requested display instead of assuming capture-source order.
  const source = sources.find((item) => item.display_id === String(display.id))
    ?? (sources.length === 1 ? sources[0] : null)
  if (!source) {
    throw new Error('Không xác định được màn hình cần chụp. Bấm lại nút chụp hoặc dùng ⌘⇧S khi con trỏ ở màn hình cần chụp.')
  }
  const png = source.thumbnail.toPNG()
  if (!png.length) throw new Error('Ảnh chụp rỗng. Kiểm tra quyền Screen Recording rồi thử lại.')
  if (png.length > 12 * 1024 * 1024) throw new Error('Ảnh chụp vượt 12 MiB. Thu nhỏ cửa sổ/độ phân giải rồi thử lại.')

  const imgPath = path.join(SCREENSHOT_DIR, `screenshot-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.png`)
  fs.writeFileSync(imgPath, png, { mode: 0o600 })
  cleanOldScreenshots()
  return { path: imgPath, displayId: String(display.id), displayName: source.name || display.label || 'Display' }
}

export function saveScreenshotBuffer(png: Buffer, prefix = 'annotated'): string {
  ensureDir()
  const imgPath = path.join(SCREENSHOT_DIR, `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.png`)
  fs.writeFileSync(imgPath, png, { mode: 0o600 })
  cleanOldScreenshots()
  return imgPath
}

function screenshotFiles(): Array<{ name: string; time: number }> {
  try {
    return fs
      .readdirSync(SCREENSHOT_DIR)
      .filter((f) => f.endsWith('.png'))
      .map((f) => ({ name: f, time: fs.statSync(path.join(SCREENSHOT_DIR, f)).mtimeMs }))
      .sort((a, b) => b.time - a.time)
  } catch {
    return []
  }
}

function cleanOldScreenshots(): void {
  try {
    for (const file of screenshotFiles().slice(KEEP_SCREENSHOTS)) {
      fs.unlinkSync(path.join(SCREENSHOT_DIR, file.name))
    }
  } catch {
    // Non-critical cleanup failure, ignore
  }
}

// Used by "clear local data"; follow-up images are private screen content.
export function clearScreenshots(): boolean {
  let ok = true
  for (const file of screenshotFiles()) {
    try { fs.unlinkSync(path.join(SCREENSHOT_DIR, file.name)) }
    catch { ok = false }
  }
  return ok
}
