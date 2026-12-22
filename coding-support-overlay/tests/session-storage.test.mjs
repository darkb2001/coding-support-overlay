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
      messages: [{ id: 'u2', role: 'user', content: 'another message' }]
    })
    assert.equal((await storage.getSessionSummaries())[0].title, 'Custom title', 'explicit titles are preserved')
    const appended = await storage.updateSession(session.id, {
      addMessage: { id: 'a2', role: 'assistant', content: 'legacy append' }
    })
    const saved = await storage.loadSession(session.id)
    assert.equal(saved.messages[0].timestamp, session.createdAt)
    assert.ok(saved.messages[1].timestamp >= session.createdAt)
    assert.deepEqual(saved.messages, appended.messages)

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

test('long coding sessions keep original content and every message on save, reload and export', async () => {
  try {
    const session = await storage.createNewSession()
    const longQuestion = 'Dữ liệu dài\n'.repeat(10_000)
    const longReply = 'abc\n'.repeat(510)
    const messages = Array.from({ length: 5002 }, (_, index) => ({
      id: `message-${index}`,
      role: index % 2 ? 'assistant' : 'user',
      content: index === 0 ? longQuestion : longReply,
      timestamp: index + 1
    }))

    await storage.updateSession(session.id, { messages })
    assert.deepEqual((await storage.loadSession(session.id)).messages, messages)
    assert.deepEqual(JSON.parse(await storage.exportSession(session.id)).messages, messages)

    // Earlier builds could write messages without a timestamp.
    await writeFile(`${root}/sessions/${session.id}.json`, JSON.stringify({
      ...session,
      messages: [{ ...messages[0], timestamp: undefined }]
    }))
    assert.deepEqual((await storage.loadSession(session.id)).messages, [{ ...messages[0], timestamp: session.createdAt }])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
