import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { loadBridgeRuntime } from './fixtures/bridge-runtime.mjs'
import { moduleUrl } from './fixtures/realtime-server.mjs'

test('Bridge accepts long prompts and a single Meeting completes and saves 42 alternating Answer/Chat requests', async () => {
  const seen = []
  let replyNumber = 0
  let simulateMeeting = false
  const provider = createServer(async (req, res) => {
    let raw = ''
    for await (const part of req) raw += part
    seen.push(JSON.parse(raw))
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    const content = simulateMeeting ? JSON.stringify({ reply: `New reply ${++replyNumber}` }) : 'OK'
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`)
  })
  provider.listen(0, '127.0.0.1')
  await once(provider, 'listening')
  const providerUrl = `http://127.0.0.1:${provider.address().port}`
  const temp = await mkdtemp(`${tmpdir()}/meeting-question-limit-`)
  const config = {
    apiKey: 'synthetic-test-only', provider: 'openai', model: 'meeting-model',
    visionSupported: false, apiBaseUrl: `${providerUrl}/v1`
  }
  let bridge
  try {
    const runtime = await loadBridgeRuntime(temp, config)
    await runtime.testSetVerified(config)
    bridge = runtime.startTestServer()
    await once(bridge, 'listening')
    const url = `http://127.0.0.1:${bridge.address().port}`
    const post = (route, value) => fetch(url + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value)
    })

    const tested = await (await post('/meeting/test', { model: 'meeting-model' })).json()
    assert.equal(tested.ok, true)
    const session = { id: '33333333-3333-4333-8333-333333333333', context: 'SYNTHETIC PROFILE', preflightToken: tested.token }
    const longPrompt = '# CONVERSATION_CONTEXT\n' + 'Tiếng Việt câu hỏi và câu trả lời. '.repeat(1200)
    assert.ok(longPrompt.length > 20000)
    const meeting = await post('/ask', { question: longPrompt, meetingSession: session })
    assert.equal(meeting.status, 200)
    const body = await meeting.text()
    assert.match(body, /data: "OK"/)
    assert.equal(seen.at(-1).messages.at(-1).content, longPrompt)

    const longCodingQuestion = 'x'.repeat(20001)
    const coding = await post('/ask', { question: longCodingQuestion })
    assert.equal(coding.status, 200)
    assert.match(await coding.text(), /data: "OK"/)
    assert.equal(seen.at(-1).messages.at(-1).content, longCodingQuestion)

    const modules = (file, replacements) => moduleUrl(`../../src/${file}`, replacements)
    const cursor = modules('main/cursor-agent.ts', [
      ['const BRIDGE_PORT = 3799', `const BRIDGE_PORT = ${bridge.address().port}`],
      ["path.join(os.homedir(), '.coding-support-bridge', 'token')", JSON.stringify(`${temp}/isolated-token`)]
    ])
    const prompt = modules('shared/meeting-prompt.ts')
    const context = modules('main/meeting/ai-context.ts', [["'../cursor-agent'", JSON.stringify(cursor)]])
    const suggester = modules('main/meeting/suggester.ts', [
      ["'./ai-context'", JSON.stringify(context)], ["'../../shared/meeting-prompt'", JSON.stringify(prompt)]
    ])
    const storageUrl = modules('main/meeting/storage.ts', [
      ["import { app } from 'electron'", `const app = { getPath: () => ${JSON.stringify(temp)} }`]
    ])
    const storage = await import(storageUrl)
    const { MeetingSession } = await import(modules('main/meeting/meeting-session.ts', [
      ["'./storage'", JSON.stringify(storageUrl)],
      ["'./stt'", JSON.stringify('data:text/javascript,export const transcribeWav=()=>{throw Error("Unexpected legacy STT")}')],
      ["'./meeting-memory'", JSON.stringify(modules('main/meeting/meeting-memory.ts'))]
    ]))
    const { createMeetingReplyHandler } = await import(modules('main/meeting/meeting-reply.ts', [
      ["'../cursor-agent'", JSON.stringify(cursor)], ["'../../shared/meeting-prompt'", JSON.stringify(prompt)],
      ["'./suggester'", JSON.stringify(suggester)], ["'./storage'", JSON.stringify(storageUrl)],
      ["'./meeting-media'", JSON.stringify('data:text/javascript,export const withMeetingImage=(_id,_image,run)=>run()')]
    ]))
    const { answerHistoryReducer, answerHistoryView, initialAnswerHistory } = await import(modules('renderer/meeting-answer-history.ts'))
    const errors = []
    const state = new MeetingSession(await storage.createMeeting(), () => {}, () => {}, error => errors.push(error))
    state.setLanguage('vi')
    state.modelSelection = tested
    let history = initialAnswerHistory
    const handler = createMeetingReplyHandler({ current: state, realtime: null, audio: null, send(channel, value) {
      if (channel === 'meeting:error') errors.push(value)
      if (channel === 'meeting:reply-hint') history = answerHistoryReducer(history, { type: value.partial ? 'preview' : 'complete', page: value })
    } })
    simulateMeeting = true
    for (let i = 1; i <= 42; i++) {
      const spoken = `Spoken question ${i} ` + 'transcript '.repeat(140)
      const typed = `Typed question ${i}`
      state.acceptFinal('Others', spoken, Date.now())
      history = answerHistoryReducer(history, { type: 'start' })
      assert.deepEqual(await handler.request({ meetingId: state.meta.id, ...(i % 2 === 0 ? { question: typed } : {}) }), { ok: true })
      const answer = answerHistoryView(history).answer
      assert.equal(answer.reply, `New reply ${i}`)
      assert.equal(answer.question, i % 2 === 0 ? typed : spoken.trim())
    }
    await state.processing
    await storage.exportMarkdown(state.meta)
    const saved = await storage.readMeeting(state.meta.id)
    assert.equal(saved.utterances.length, 42)
    assert.deepEqual(saved.answers.map(answer => answer.reply), history.pages.map(answer => answer.reply))
    assert.ok(seen.at(-1).messages.at(-1).content.length > 20000)
    assert.deepEqual(errors, [])
  } finally {
    bridge?.closeAllConnections()
    provider.closeAllConnections()
    if (bridge) await new Promise((resolve) => bridge.close(resolve))
    await new Promise((resolve) => provider.close(resolve))
    await rm(temp, { recursive: true, force: true })
    delete globalThis.__syntheticBridgeConfig
  }
})
