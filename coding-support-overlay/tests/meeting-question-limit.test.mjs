import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { loadBridgeRuntime } from './fixtures/bridge-runtime.mjs'

test('Long Meeting and coding requests are accepted like main (no local 20k question cap)', async () => {
  const seen = []
  const provider = createServer(async (req, res) => {
    let raw = ''
    for await (const part of req) raw += part
    seen.push(JSON.parse(raw))
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'OK' } }] })}\n\ndata: [DONE]\n\n`)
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
  } finally {
    bridge?.closeAllConnections()
    provider.closeAllConnections()
    if (bridge) await new Promise((resolve) => bridge.close(resolve))
    await new Promise((resolve) => provider.close(resolve))
    await rm(temp, { recursive: true, force: true })
    delete globalThis.__syntheticBridgeConfig
  }
})
