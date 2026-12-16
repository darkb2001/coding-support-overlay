import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { moduleUrl } from './fixtures/realtime-server.mjs'

const root = await mkdtemp(`${tmpdir()}/meeting-storage-`)
globalThis.__storageRoot = root
const fake = `data:text/javascript,${encodeURIComponent('export const app={getPath:()=>globalThis.__storageRoot}')}`
const storage = await import(moduleUrl('../../src/main/meeting/storage.ts', [["'electron'", JSON.stringify(fake)]]))

test('stored meetings keep transcript, AI answers, model attribution and export both', async () => {
  try {
    const meta = await storage.createMeeting()
    await storage.appendUtterance(meta, { speaker: 'Others', text: 'Explain event loops', ts: 1000 })
    await storage.appendAnswer(meta, {
      question: 'Explain event loops',
      reply: '**Event loop** schedules callbacks after the current stack clears.',
      model: 'vibe-daily',
      kind: 'meeting',
      ts: 2000
    })
    await storage.appendAnswer(meta, {
      question: 'Fix this code',
      reply: 'Use `arr.at(-1)`.',
      model: 'cx/gpt-5.5',
      kind: 'coding',
      ts: 3000
    })

    const loaded = await storage.readMeeting(meta.id)
    assert.equal(loaded.utterances.length, 1)
    assert.equal(loaded.answers.length, 2)
    assert.deepEqual(loaded.answers.map(answer => answer.kind), ['meeting', 'coding'])
    assert.equal(loaded.answers[1].model, 'cx/gpt-5.5')

    const list = await storage.listMeetings()
    assert.equal(list.length, 1)
    assert.equal(list[0].utterances, 1)
    assert.equal(list[0].answers, 2)

    const mdPath = await storage.exportMarkdown(meta)
    const markdown = await readFile(mdPath, 'utf-8')
    assert.match(markdown, /## AI answers \/ Câu trả lời/)
    assert.match(markdown, /Explain event loops/)
    assert.match(markdown, /Use `arr\.at\(-1\)`/)
    assert.match(markdown, /vibe-daily/)
    assert.match(markdown, /cx\/gpt-5\.5/)

    const clearing = storage.clearAllMeetings()
    const next = await storage.createMeeting()
    assert.equal(await clearing, true)
    assert.equal(await storage.readMeeting(meta.id), null)
    assert.equal((await storage.readMeeting(next.id)).meta.id, next.id)

    // A late write or export must neither recreate the log nor report success.
    await assert.rejects(storage.appendUtterance(meta, { speaker: 'Others', text: 'late final', ts: 4000 }), { code: 'ENOENT' })
    await assert.rejects(storage.appendAnswer(meta, { reply: 'late answer', kind: 'meeting', ts: 5000 }), { code: 'ENOENT' })
    await assert.rejects(storage.exportMarkdown(meta), { code: 'ENOENT' })
    await storage.appendUtterance(next, { speaker: 'Others', text: 'active meeting remains readable', ts: 6000 })
    assert.deepEqual((await storage.listMeetings()).map(meeting => meeting.id), [next.id])
    assert.equal((await storage.readMeeting(next.id)).utterances.length, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
    delete globalThis.__storageRoot
  }
})
