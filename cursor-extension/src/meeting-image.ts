import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { tmpdir } from 'os'

// Meeting images must be main-owned temporary PNGs, never arbitrary renderer paths.
export function validateMeetingImage(value: unknown, vision: boolean): void {
  if (value === undefined || value === null) return
  if (!vision) throw new Error('Vision đang tắt; chọn model hỗ trợ ảnh và bật Vision Supported.')
  if (typeof value !== 'string' || value.length > 4096) throw new Error('Invalid meeting image')
  const parent = path.dirname(value)
  if (path.basename(value) !== 'screen.png' || !/^meeting-image-[a-zA-Z0-9]+$/.test(path.basename(parent))
    || fs.realpathSync(path.dirname(parent)) !== fs.realpathSync(tmpdir())
    || fs.lstatSync(parent).isSymbolicLink()) throw new Error('Invalid meeting image location')
  validatePng(value)
}

// Coding screenshots live in the overlay's userData `screenshots` directory.
// Only the directory contract is stable across releases; filenames may change
// (timestamp/random suffix, annotate prefix, etc.) without breaking the Bridge.
// A stale overlay (<1.0.17) saved annotated images in the OS temp directory, so
// the error tells the user to update instead of silently reading arbitrary files.
const CODING_IMAGE_NAME = /^[A-Za-z0-9._-]+\.png$/

function overlayScreenshotsRoot(): string {
  const override = (globalThis as { __syntheticCodingImageRoot?: string }).__syntheticCodingImageRoot
  if (override) return path.resolve(override)
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'coding-support-overlay', 'screenshots')
  }
  if (process.platform === 'win32') {
    return path.join(process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'), 'coding-support-overlay', 'screenshots')
  }
  return path.join(process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config'), 'coding-support-overlay', 'screenshots')
}

export function validateCodingImage(value: unknown, vision: boolean): void {
  if (value === undefined || value === null) return
  if (!vision) throw new Error('Vision đang tắt; bật Vision Supported và chọn model hỗ trợ ảnh.')
  if (typeof value !== 'string' || value.length > 4096 || !path.isAbsolute(value)) {
    throw new Error('Coding image phải là đường dẫn PNG tuyệt đối trong cache ảnh của overlay.')
  }
  const parent = path.dirname(value)
  if (path.basename(parent) !== 'screenshots' || !CODING_IMAGE_NAME.test(path.basename(value))) {
    throw new Error('Coding image không nằm trong cache ảnh của overlay. Cập nhật overlay 1.0.17+ rồi thử lại.')
  }
  let parentStat, fileStat
  try {
    parentStat = fs.lstatSync(parent)
    fileStat = fs.lstatSync(value)
  } catch {
    throw new Error('Ảnh không còn tồn tại; hãy chụp lại.')
  }
  if (!parentStat.isDirectory() || parentStat.isSymbolicLink() || !fileStat.isFile() || fileStat.isSymbolicLink()) {
    throw new Error('Coding image không phải file PNG thật trong thư mục ảnh của overlay.')
  }
  let realParent: string
  let realFile: string
  try {
    realParent = fs.realpathSync(parent)
    realFile = fs.realpathSync(value)
  } catch {
    throw new Error('Không xác minh được đường dẫn ảnh; hãy chụp lại.')
  }
  let realRoot: string
  try {
    realRoot = fs.realpathSync(overlayScreenshotsRoot())
  } catch {
    throw new Error('Không tìm thấy cache ảnh của overlay; chụp lại từ overlay 1.0.17+ rồi thử lại.')
  }
  if (path.basename(realParent) !== 'screenshots' || path.dirname(realFile) !== realParent || realParent !== realRoot) {
    throw new Error('Coding image bị chuyển hướng ra ngoài cache ảnh của overlay.')
  }
  // Defend against shared/world-writable caches and foreign-owned files on POSIX.
  if (process.platform !== 'win32') {
    // Group-writable is common (umask 002); only world-writable is unsafe.
    if ((parentStat.mode & 0o002) !== 0 || (fileStat.mode & 0o002) !== 0) {
      throw new Error('Thư mục/file ảnh không an toàn (quyền ghi quá rộng).')
    }
    if (typeof process.getuid === 'function' && (parentStat.uid !== process.getuid() || fileStat.uid !== process.getuid())) {
      throw new Error('Ảnh không thuộc sở hữu của người dùng hiện tại.')
    }
  }
  validatePng(value)
}

function validatePng(value: string): void {
  let stat
  try { stat = fs.lstatSync(value) } catch { throw new Error('Ảnh không còn tồn tại; hãy chụp lại.') }
  if (!stat.isFile() || stat.size < 8 || stat.size > 12 * 1024 * 1024) throw new Error('Invalid PNG size')
  const fd = fs.openSync(value, 'r')
  try {
    const header = Buffer.alloc(8)
    fs.readSync(fd, header, 0, 8, 0)
    if (header.toString('hex') !== '89504e470d0a1a0a') throw new Error('Invalid PNG')
  } finally { fs.closeSync(fd) }
}
