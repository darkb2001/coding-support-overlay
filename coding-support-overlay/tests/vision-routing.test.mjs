import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { loadBridgeRuntime } from './fixtures/bridge-runtime.mjs'

const png = Buffer.from('89504e470d0a1a0a00010203', 'hex')
const listen = async (server) => {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return `http://127.0.0.1:${server.address().port}`
}

test('Gemini Test Connection performs real text and image generateContent calls', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), body: JSON.parse(String(options?.body ?? '{}')) })
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'OK' }] } }] }), {
      status: 200, headers: { 'Content-Type': 'application/json' }
    })
  }
  const temp = await mkdtemp(`${tmpdir()}/gemini-test-`)
  try {
    const runtime = await loadBridgeRuntime(temp, {})
    const result = await runtime.testConnection({
      apiKey: 'gemini-test-key',
      provider: 'gemini',
      model: 'gemini-2.5-flash',
      visionModel: 'gemini-2.5-flash',
      visionFallbackModel: '',
      visionSupported: true,
      apiBaseUrl: ''
    })
    assert.equal(result.ok, true)
    assert.equal(calls.length, 2)
    assert.ok(calls.every((call) => call.url.endsWith(':generateContent')))
    assert.equal(calls[0].body.contents[0].parts[0].text, 'Reply with OK only.')
    assert.equal(calls[1].body.contents[0].parts[0].inlineData.mimeType, 'image/png')
    assert.equal(calls[1].body.contents[0].parts[0].inlineData.data.startsWith('iVBORw0KGgo'), true)
  } finally {
    globalThis.fetch = originalFetch
    await rm(temp, { recursive: true, force: true })
    delete globalThis.__syntheticBridgeConfig
  }
})

test('Test Connection pins provider/base from the main config for every candidate', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url) => {
    calls.push(String(url))
    return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }), {
      status: 200, headers: { 'Content-Type': 'application/json' }
    })
  }
  const temp = await mkdtemp(`${tmpdir()}/vision-pin-`)
  try {
    const runtime = await loadBridgeRuntime(temp, {})
    const result = await runtime.testConnection({
      apiKey: 'pin-test-key',
      provider: 'auto',
      model: 'deepseek-chat',
      visionModel: 'vibe-vision',
      visionFallbackModel: 'gemini/gemini-3.5-flash-lite',
      visionSupported: true,
      apiBaseUrl: ''
    })
    assert.equal(result.ok, true)
    assert.equal(calls.length, 3)
    assert.deepEqual([...new Set(calls)], ['https://api.deepseek.com/v1/chat/completions'])
  } finally {
    globalThis.fetch = originalFetch
    await rm(temp, { recursive: true, force: true })
    delete globalThis.__syntheticBridgeConfig
  }
})

test('Test Connection persists vision fields and the fingerprint matches getConfig', async () => {
  const provider = createServer(async (req, res) => {
    for await (const _part of req) { /* drain */ }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }))
  })
  const providerUrl = await listen(provider)
  const temp = await mkdtemp(`${tmpdir()}/vision-persist-`)
  globalThis.__syntheticBridgeAllowSettingsWrites = true
  const config = {
    apiKey: 'initial-key', provider: 'openai', model: 'initial-model',
    visionModel: '', visionFallbackModel: '', visionSupported: true, apiBaseUrl: ''
  }
  let bridge
  try {
    const runtime = await loadBridgeRuntime(temp, config)
    bridge = runtime.startTestServer()
    await once(bridge, 'listening')
    const url = `http://127.0.0.1:${bridge.address().port}`
    const response = await fetch(`${url}/test-connection`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        apiKey: 'persist-key',
        provider: 'openai',
        model: 'text-main',
        visionModel: 'vision-primary',
        visionFallbackModel: 'vision-fallback',
        visionSupported: true,
        apiBaseUrl: `${providerUrl}/v1/`,
        persist: true
      })
    })
    const result = await response.json()
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.equal(result.verified, true)
    assert.equal(globalThis.__syntheticBridgeConfig.apiKey, 'persist-key')
    assert.equal(globalThis.__syntheticBridgeConfig.model, 'text-main')
    assert.equal(globalThis.__syntheticBridgeConfig.visionModel, 'vision-primary')
    assert.equal(globalThis.__syntheticBridgeConfig.visionFallbackModel, 'vision-fallback')
    assert.equal(globalThis.__syntheticBridgeConfig.apiBaseUrl, `${providerUrl}/v1`)
    await runtime.testSetVerified(globalThis.__syntheticBridgeConfig)
    const ping = await (await fetch(`${url}/ping`)).json()
    assert.equal(ping.verified, true, 'fingerprint matches the normalized getConfig values')
    assert.equal(ping.visionModel, 'vision-primary')
    assert.equal(ping.visionFallbackModel, 'vision-fallback')
  } finally {
    bridge?.closeAllConnections()
    provider.closeAllConnections()
    if (bridge) await new Promise((resolve) => bridge.close(resolve))
    await new Promise((resolve) => provider.close(resolve))
    await rm(temp, { recursive: true, force: true })
    delete globalThis.__syntheticBridgeConfig
    delete globalThis.__syntheticBridgeAllowSettingsWrites
  }
})

test('vision probe exceptions become warnings and do not discard the text config', async () => {
  const provider = createServer(async (req, res) => {
    let raw = ''
    for await (const part of req) raw += part
    const body = JSON.parse(raw)
    if (body.model === 'vision-network-error') {
      req.socket.destroy()
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }))
  })
  const providerUrl = await listen(provider)
  const temp = await mkdtemp(`${tmpdir()}/vision-network-`)
  let bridge
  try {
    const runtime = await loadBridgeRuntime(temp, {})
    bridge = runtime.startTestServer()
    await once(bridge, 'listening')
    const response = await fetch(`http://127.0.0.1:${bridge.address().port}/test-connection`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        apiKey: 'caller-vision-key',
        provider: 'openai',
        model: 'text-main',
        visionModel: 'vision-network-error',
        visionSupported: true,
        apiBaseUrl: `${providerUrl}/v1`,
        persist: false
      })
    })
    const result = await response.json()
    assert.equal(result.ok, true, 'text connection still succeeds')
    assert.match(result.warning, /vision-network-error/)
  } finally {
    bridge?.closeAllConnections()
    provider.closeAllConnections()
    if (bridge) await new Promise((resolve) => bridge.close(resolve))
    await new Promise((resolve) => provider.close(resolve))
    await rm(temp, { recursive: true, force: true })
    delete globalThis.__syntheticBridgeConfig
  }
})

test('Test Connection probes the main model and both vision models with the same key', async () => {
  const requests = []
  const provider = createServer(async (req, res) => {
    let raw = ''
    for await (const part of req) raw += part
    const body = JSON.parse(raw)
    requests.push(body)
    if (body.model === 'vision-primary') {
      res.writeHead(503, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'MODEL_NOT_IN_PLAN: vision primary' } }))
      return
    }
    if (body.model === 'vision-fallback' && body.stream === true) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' } }] })}\n\ndata: [DONE]\n\n`)
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }))
  })
  const providerUrl = await listen(provider)
  const temp = await mkdtemp(`${tmpdir()}/vision-test-connection-`)
  let bridge
  try {
    const runtime = await loadBridgeRuntime(temp, {})
    bridge = runtime.startTestServer()
    await once(bridge, 'listening')
    const response = await fetch(`http://127.0.0.1:${bridge.address().port}/test-connection`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        apiKey: 'caller-vision-key',
        provider: 'openai',
        model: 'text-main',
        visionModel: 'vision-primary',
        visionFallbackModel: 'vision-fallback',
        visionSupported: true,
        apiBaseUrl: `${providerUrl}/v1`,
        persist: false
      })
    })
    const result = await response.json()
    assert.equal(result.ok, true)
    assert.match(result.warning, /vision-primary/)
    assert.deepEqual(requests.map((body) => body.model), ['text-main', 'vision-primary', 'vision-fallback'])
    for (const body of requests.slice(1)) {
      assert.equal(Array.isArray(body.messages[0].content), true, 'vision probe sends a real image')
      assert.equal(body.messages[0].content[0].type, 'image_url')
      assert.equal(body.messages[0].content[0].image_url.url.startsWith('data:image/png;base64,'), true)
    }
  } finally {
    bridge?.closeAllConnections()
    provider.closeAllConnections()
    if (bridge) await new Promise((resolve) => bridge.close(resolve))
    await new Promise((resolve) => provider.close(resolve))
    await rm(temp, { recursive: true, force: true })
    delete globalThis.__syntheticBridgeConfig
  }
})

test('first-token timeout falls back without waiting for a hung vision model', async () => {
  const requests = []
  const provider = createServer(async (req, res) => {
    let raw = ''
    for await (const part of req) raw += part
    const body = JSON.parse(raw)
    requests.push(body)
    if (body.model === 'vision-hang') {
      // Keep the request open: the Bridge's first-token deadline must abort it.
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'reply after timeout' } }] })}\n\ndata: [DONE]\n\n`)
  })
  const providerUrl = await listen(provider)
  const temp = await mkdtemp(`${tmpdir()}/vision-timeout-`)
  const imageDir = `${temp}/screenshots`
  await mkdir(imageDir, { recursive: true })
  globalThis.__syntheticCodingImageRoot = imageDir
  globalThis.__syntheticVisionTimeoutMs = 80
  const imagePath = `${imageDir}/screenshot-2-timeout.png`
  await writeFile(imagePath, png)
  const config = {
    apiKey: 'synthetic-vision-key',
    provider: 'openai',
    model: 'text-main',
    visionModel: 'vision-hang',
    visionFallbackModel: 'vision-fallback',
    visionSupported: true,
    apiBaseUrl: `${providerUrl}/v1`
  }
  let bridge
  try {
    const runtime = await loadBridgeRuntime(temp, config)
    await runtime.testSetVerified(config)
    bridge = runtime.startTestServer()
    await once(bridge, 'listening')
    const response = await fetch(`http://127.0.0.1:${bridge.address().port}/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'Analyze with a hung primary', imagePath })
    })
    assert.equal(response.status, 200)
    assert.match(await response.text(), /reply after timeout/)
    assert.deepEqual(requests.map((body) => body.model), ['vision-hang', 'vision-fallback'])
  } finally {
    bridge?.closeAllConnections()
    provider.closeAllConnections()
    if (bridge) await new Promise((resolve) => bridge.close(resolve))
    await new Promise((resolve) => provider.close(resolve))
    await rm(temp, { recursive: true, force: true })
    delete globalThis.__syntheticBridgeConfig
    delete globalThis.__syntheticCodingImageRoot
    delete globalThis.__syntheticVisionTimeoutMs
  }
})

test('image requests fall back to the main model when both vision candidates fail', async () => {
  const requests = []
  const provider = createServer(async (req, res) => {
    let raw = ''
    for await (const part of req) raw += part
    const body = JSON.parse(raw)
    requests.push(body.model)
    if (body.model === 'vision-primary' || body.model === 'vision-fallback') {
      res.writeHead(503, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: `MODEL_NOT_IN_PLAN: ${body.model}` } }))
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: 'reply from text-main' } }] })}\n\ndata: [DONE]\n\n`)
  })
  const providerUrl = await listen(provider)
  const temp = await mkdtemp(`${tmpdir()}/vision-all-fail-`)
  const imageDir = `${temp}/screenshots`
  await mkdir(imageDir, { recursive: true })
  globalThis.__syntheticCodingImageRoot = imageDir
  const imagePath = `${imageDir}/screenshot-3-fail.png`
  await writeFile(imagePath, png)
  const config = {
    apiKey: 'synthetic-vision-key',
    provider: 'openai',
    model: 'text-main',
    visionModel: 'vision-primary',
    visionFallbackModel: 'vision-fallback',
    visionSupported: true,
    apiBaseUrl: `${providerUrl}/v1`
  }
  let bridge
  try {
    const runtime = await loadBridgeRuntime(temp, config)
    await runtime.testSetVerified(config)
    bridge = runtime.startTestServer()
    await once(bridge, 'listening')
    const response = await fetch(`http://127.0.0.1:${bridge.address().port}/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'Analyze with all vision failures', imagePath })
    })
    assert.equal(response.status, 200)
    assert.match(await response.text(), /reply from text-main/)
    assert.deepEqual(requests, ['vision-primary', 'vision-fallback', 'text-main'])
  } finally {
    bridge?.closeAllConnections()
    provider.closeAllConnections()
    if (bridge) await new Promise((resolve) => bridge.close(resolve))
    await new Promise((resolve) => provider.close(resolve))
    await rm(temp, { recursive: true, force: true })
    delete globalThis.__syntheticBridgeConfig
    delete globalThis.__syntheticCodingImageRoot
  }
})

test('image requests use the vision chain, fall back before output, and never replay partial text', async () => {
  const requests = []
  const provider = createServer(async (req, res) => {
    let raw = ''
    for await (const part of req) raw += part
    const body = JSON.parse(raw)
    requests.push(body)
    if (body.model === 'vision-primary') {
      res.writeHead(503, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'MODEL_NOT_IN_PLAN: vision primary' } }))
      return
    }
    if (body.model === 'vision-partial') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'partial answer' } }] })}\n\n`)
      res.write(`data: ${JSON.stringify({ error: { message: 'stream exploded' } })}\n\n`)
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' })
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: `reply from ${body.model}` } }] })}\n\ndata: [DONE]\n\n`)
  })
  const providerUrl = await listen(provider)
  const temp = await mkdtemp(`${tmpdir()}/vision-routing-`)
  const imageDir = `${temp}/screenshots`
  await mkdir(imageDir, { recursive: true })
  globalThis.__syntheticCodingImageRoot = imageDir
  const imagePath = `${imageDir}/screenshot-1-vision.png`
  await writeFile(imagePath, png)
  const config = {
    apiKey: 'synthetic-vision-key',
    provider: 'openai',
    model: 'text-main',
    visionModel: 'vision-primary',
    visionFallbackModel: 'vision-fallback',
    visionSupported: true,
    apiBaseUrl: `${providerUrl}/v1`
  }
  let bridge
  try {
    const runtime = await loadBridgeRuntime(temp, config)
    await runtime.testSetVerified(config)
    bridge = runtime.startTestServer()
    await once(bridge, 'listening')
    const url = `http://127.0.0.1:${bridge.address().port}`
    const ask = (value) => fetch(`${url}/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(value),
      signal: AbortSignal.timeout(3000)
    })

    const image = await ask({ question: 'Analyze this image', imagePath })
    assert.equal(image.status, 200)
    const imageText = await image.text()
    assert.match(imageText, /reply from vision-fallback/)
    assert.equal(imageText.includes('__error'), false, 'successful fallback must not emit an error frame')
    assert.deepEqual(requests.map((body) => body.model), ['vision-primary', 'vision-fallback'])
    assert.equal(Array.isArray(requests[1].messages[1].content), true, 'image reaches the fallback vision model')
    assert.equal(requests[1].messages[1].content[0].type, 'image_url')

    requests.length = 0
    const text = await ask({ question: 'Text only' })
    assert.match(await text.text(), /reply from text-main/)
    assert.deepEqual(requests.map((body) => body.model), ['text-main'], 'text never uses a vision model')

    config.visionModel = 'vision-partial'
    config.visionFallbackModel = 'vision-fallback'
    await runtime.testSetVerified(config)
    requests.length = 0
    const partial = await ask({ question: 'Analyze partial', imagePath })
    const partialText = await partial.text()
    assert.match(partialText, /partial answer/)
    assert.match(partialText, /stream exploded/)
    assert.deepEqual(requests.map((body) => body.model), ['vision-partial'], 'no fallback after partial output')
  } finally {
    bridge?.closeAllConnections()
    provider.closeAllConnections()
    if (bridge) await new Promise((resolve) => bridge.close(resolve))
    await new Promise((resolve) => provider.close(resolve))
    await rm(temp, { recursive: true, force: true })
    delete globalThis.__syntheticBridgeConfig
    delete globalThis.__syntheticCodingImageRoot
  }
})
