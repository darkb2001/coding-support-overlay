import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { moduleUrl } from './fixtures/realtime-server.mjs'

const root = await mkdtemp(`${tmpdir()}/session-storage-`)
globalThis.__storageRoot = root
const fake = `data:text/javascript,${encodeURIComponent('export const app={getPath:()=>globalThis.__storageRoot}')}`
const storage = await import(moduleUrl('../../src/main/session-storage.ts', [["'electron'", JSON.stringify(fake)]]))

test('session storage serializes clear/update, validates payloads and returns summaries', async () => {
  try {
    const session = await storage.createNewSession()
    const fileStat = await stat(`${root}/sessions/${session.id}.json`)
    if (process.platform !== 'win32') assert.equal(fileStat.mode & 0o777, 0o600)

    await storage.updateSession(session.id, {
      messages: [{ id: 'u1', role: 'user', content: 'hello', timestamp: 1 }]
    })
    assert.equal((await storage.getSessionSummaries()).length, 1)
    const summary = (await storage.getSessionSummaries())[0]
    assert.equal(summary.messageCount, 1)
    assert.equal(summary.title, 'hello', 'whole-message saves generate the first session title')
    assert.equal('messages' in summary, false)

    await storage.updateSession(session.id, { title: 'Custom title' })
    await storage.updateSession(session.id, {
      messages: [{ id: 'u2', role: 'user', content: 'another message', timestamp: 2 }]
    })
    assert.equal((await storage.getSessionSummaries())[0].title, 'Custom title', 'explicit titles are preserved')

    assert.equal(await storage.updateSession(session.id, { messages: 'not-an-array' }), null)
    assert.equal(await storage.updateSession(session.id, { messages: [{ role: 'user' }] }), null)

    await Promise.all([
      storage.updateSession(session.id, {
        messages: [{ id: 'u2', role: 'user', content: 'race', timestamp: 2 }]
      }),
      storage.clearAllSessions()
    ])
    assert.equal((await storage.getSessionSummaries()).length, 0)
    assert.equal(await storage.getActiveSessionId(), null)
  } finally {
    await rm(root, { recursive: true, force: true })
    delete globalThis.__storageRoot
  }
})

test('active-session pointer is trimmed/validated; malformed pointers are removed', async () => {
  try {
    const session = await storage.createNewSession()
    await writeFile(`${root}/active-session.txt`, `${session.id}\n`, 'utf-8')
    assert.equal(await storage.getActiveSessionId(), session.id)
    await writeFile(`${root}/active-session.txt`, '../escape', 'utf-8')
    assert.equal(await storage.getActiveSessionId(), null)
    assert.equal((await readdir(root)).includes('active-session.txt'), false)
  } finally {
    await rm(root, { recursive: true, force: true })
    delete globalThis.__storageRoot
  }
})
