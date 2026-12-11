import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { moduleUrl } from './fixtures/realtime-server.mjs'

const root = await mkdtemp(`${tmpdir()}/screenshot-capture-`)
const png = Buffer.from('89504e470d0a1a0a00010203', 'hex')
const displays = [
  { id: 1, label: 'Main', size: { width: 1280, height: 720 }, scaleFactor: 1 },
  { id: 2, label: 'Code', size: { width: 2560, height: 1440 }, scaleFactor: 1 }
]
let cursorDisplay = displays[0]
const calls = []
const sources = displays.map(display => ({
  display_id: String(display.id),
  name: display.label,
  thumbnail: { toPNG: () => png }
}))
globalThis.__screenshotElectron = {
  app: { getPath: () => root },
  screen: { getAllDisplays: () => displays, getDisplayNearestPoint: () => cursorDisplay, getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
  desktopCapturer: {
    getSources: async (options) => {
      calls.push(options)
      return sources
    }
  }
}
const fake = `data:text/javascript,${encodeURIComponent('export const {app,screen,desktopCapturer}=globalThis.__screenshotElectron')}`
const shot = await import(moduleUrl('../../src/main/screenshot.ts', [["'electron'", JSON.stringify(fake)]]))

test('capture chooses the requested display, clamps native size and reuses only cursor display by default', async () => {
  try {
    const code = await shot.captureScreen('2')
    assert.equal(code.displayId, '2')
    assert.equal(code.displayName, 'Code')
    assert.deepEqual(calls.at(-1).thumbnailSize, { width: 1920, height: 1080 })
    assert.ok((await stat(code.path)).size > 0)

    const main = await shot.captureScreen()
    assert.equal(main.displayId, '1')
    assert.deepEqual(calls.at(-1).thumbnailSize, { width: 1280, height: 720 })

    cursorDisplay = displays[1]
    const cursor = await shot.captureScreen()
    assert.equal(cursor.displayId, '2')

    const annotated = shot.saveScreenshotBuffer(png, 'annotated')
    assert.match(annotated, /annotated-\d+-[a-z0-9]+\.png$/)
    assert.ok((await stat(annotated)).size > 0)
    const files = await readdir(`${root}/screenshots`)
    assert.ok(files.length >= 3)
    assert.ok(files.every(name => name.endsWith('.png')))

    shot.clearScreenshots()
    const remaining = (await readdir(`${root}/screenshots`)).filter(name => name.endsWith('.png'))
    assert.deepEqual(remaining, [])
  } finally {
    await rm(root, { recursive: true, force: true })
    delete globalThis.__screenshotElectron
  }
})
