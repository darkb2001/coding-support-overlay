import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { loadBridgeRuntime } from './fixtures/bridge-runtime.mjs'

test('Bridge exposes the active Cursor editor selection and diagnostics as exact text', async () => {
  const temp = await mkdtemp(`${tmpdir()}/editor-context-`)
  const config = { apiKey: 'synthetic-test-only', provider: 'openai', model: 'coding-model', visionSupported: false, apiBaseUrl: 'http://127.0.0.1:1/v1' }
  globalThis.__syntheticEditor = {
    selection: { isEmpty: false, active: { line: 4 } },
    document: {
      getText: () => 'function add(a, b) {\n  return a + b\n}',
      lineCount: 20,
      lineAt: () => ({ text: 'function add(a, b) {' }),
      languageId: 'typescript',
      uri: {},
      fileName: '/tmp/secret-path/context.ts',
      relativePath: 'src/context.ts'
    }
  }
  globalThis.__syntheticDiagnostics = [
    { severity: 0, message: 'Parameter b implicitly has any', range: { start: { line: 4 } } }
  ]
  let bridge
  try {
    const runtime = await loadBridgeRuntime(temp, config)
    bridge = runtime.startTestServer()
    await once(bridge, 'listening')
    const url = `http://127.0.0.1:${bridge.address().port}`
    const context = await (await fetch(`${url}/context`)).json()
    assert.equal(context.ok, true)
    assert.equal(context.file, 'src/context.ts')
    assert.equal(context.language, 'typescript')
    assert.equal(context.selected, true)
    assert.match(context.code, /function add/)
    assert.equal(context.diagnostics[0].severity, 'error')
    assert.equal(context.diagnostics[0].line, 5)
    assert.equal((await (await fetch(`${url}/ping`)).json()).editorContext, true)
    globalThis.__syntheticEditor = undefined
    const missing = await (await fetch(`${url}/context`)).json()
    assert.equal(missing.ok, false)
    assert.match(missing.error, /Mở một file/)
  } finally {
    bridge?.closeAllConnections()
    if (bridge) await new Promise(resolve => bridge.close(resolve))
    await rm(temp, { recursive: true, force: true })
    delete globalThis.__syntheticBridgeConfig
    delete globalThis.__syntheticEditor
    delete globalThis.__syntheticDiagnostics
  }
})

test('Coding /ask forwards bounded history as real role messages; Meeting never duplicates it', async () => {
  const requests = []
  const provider = createServer(async (req, res) => {
    let raw = ''
    for await (const part of req) raw += part
    requests.push(JSON.parse(raw))
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Synthetic answer' } }] })}\n\ndata: [DONE]\n\n`)
  })
  provider.listen(0, '127.0.0.1')
  await once(provider, 'listening')
  const providerUrl = `http://127.0.0.1:${provider.address().port}`
  const temp = await mkdtemp(`${tmpdir()}/coding-history-`)
  const config = {
    apiKey: 'synthetic-test-only', provider: 'openai', model: 'coding-model',
    visionSupported: true, apiBaseUrl: `${providerUrl}/v1`
  }
  let bridge
  try {
    const runtime = await loadBridgeRuntime(temp, config)
    await runtime.testSetVerified(config)
    const long = 'z'.repeat(8000)
    const normalized = runtime.normalizeChatHistory([
      { role: 'user', content: `u1-${long}` },
      { role: 'assistant', content: `a1-${long}` },
      { role: 'user', content: `u2-${long}` },
      { role: 'assistant', content: `a2-${long}` }
    ])
    assert.equal(normalized[0].role, 'user', 'Total-size trimming never leaves an assistant-first history')
    assert.match(normalized[0].content, /^u2-/)
    const mergedRoles = runtime.normalizeChatHistory([
      { role: 'user', content: 'first' },
      { role: 'assistant', content: '   ' },
      { role: 'user', content: 'second' }
    ])
    assert.equal(mergedRoles.length, 1, 'Consecutive user turns are merged after filtering')
    assert.match(mergedRoles[0].content, /first\n\nsecond/)
    bridge = runtime.startTestServer()
    await once(bridge, 'listening')
    const url = `http://127.0.0.1:${bridge.address().port}`
    const history = Array.from({ length: 15 }, (_, index) => ({
      role: index % 2 ? 'assistant' : 'user',
      content: `turn-${index}`
    }))
    const response = await fetch(`${url}/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'Current follow-up', history })
    })
    assert.equal(response.status, 200)
    assert.match(await response.text(), /Synthetic answer/)
    const sent = requests.at(-1)
    assert.equal(sent.messages[0].role, 'system')
    assert.match(sent.messages[0].content, /coding and debugging assistant/)
    // Last 12 turns survive, then a leading assistant turn is dropped so the
    // provider never receives a conversation starting with a model message.
    const prior = sent.messages.slice(1, -1)
    assert.equal(prior.length, 11)
    assert.equal(prior[0].content, 'turn-4')
    assert.equal(prior.at(-1).role, 'user')
    assert.deepEqual(sent.messages.at(-1), { role: 'user', content: 'Current follow-up' })
    assert.equal(sent.max_tokens, 8192, 'Coding gets a larger answer budget than Meeting')

    const imageDir = `${temp}/screenshots`
    await mkdir(imageDir, { recursive: true })
    globalThis.__syntheticCodingImageRoot = imageDir
    const imagePath = `${imageDir}/screenshot-1-abc123.png`
    const png = Buffer.from('89504e470d0a1a0a00010203', 'hex')
    await writeFile(imagePath, png)
    const visual = await fetch(`${url}/ask`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'Read this image', imagePath })
    })
    assert.equal(visual.status, 200)
    await visual.text()
    const visualRequest = requests.at(-1)
    assert.equal(visualRequest.messages.at(-1).content[0].image_url.url, `data:image/png;base64,${png.toString('base64')}`)
    assert.equal((await fetch(`${url}/ask`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'bad path', imagePath: `${temp}/elsewhere.png` })
    })).status, 400, 'Coding image outside the overlay screenshot cache is rejected')
    const wrongExt = `${imageDir}/not-a-shot.jpg`
    await writeFile(wrongExt, png)
    assert.equal((await fetch(`${url}/ask`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'wrong extension', imagePath: wrongExt })
    })).status, 400, 'Coding image must be a PNG inside the overlay screenshot cache')
    const linkPath = `${imageDir}/screenshot-2-link12.png`
    await symlink(imagePath, linkPath)
    assert.equal((await fetch(`${url}/ask`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'symlink', imagePath: linkPath })
    })).status, 400, 'Symlinked coding images are rejected')
  } finally {
    bridge?.closeAllConnections()
    provider.closeAllConnections()
    if (bridge) await new Promise(resolve => bridge.close(resolve))
    await new Promise(resolve => provider.close(resolve))
    await rm(temp, { recursive: true, force: true })
    delete globalThis.__syntheticBridgeConfig
    delete globalThis.__syntheticCodingImageRoot
  }
})
