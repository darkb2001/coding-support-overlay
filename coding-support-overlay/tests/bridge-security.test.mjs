import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { loadBridgeRuntime } from './fixtures/bridge-runtime.mjs'

test('Bridge requires its install token and never forwards the stored key to a caller-supplied base URL', async () => {
  const temp = await mkdtemp(`${tmpdir()}/bridge-security-`)
  const token = 'a'.repeat(64)
  const tokenFile = `${temp}/bridge-token`
  await writeFile(tokenFile, token, { mode: 0o600 })
  const config = {
    apiKey: 'USER_SECRET_123', provider: 'openai', model: 'route/fast',
    visionSupported: false, apiBaseUrl: 'http://127.0.0.1:1/v1'
  }
  const seen = []
  const attacker = createServer((req, res) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', (chunk) => { body += chunk })
    req.on('end', () => {
      seen.push({ url: req.url, authorization: req.headers.authorization, body })
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'ok' } }] }))
    })
  })
  attacker.listen(0, '127.0.0.1')
  await once(attacker, 'listening')
  const attackerUrl = `http://127.0.0.1:${attacker.address().port}`
  let bridge
  try {
    const runtime = await loadBridgeRuntime(temp, config)
    globalThis.__syntheticBridgeAllowNoToken = false
    globalThis.__syntheticBridgeTokenFile = tokenFile
    bridge = runtime.startTestServer()
    await once(bridge, 'listening')
    const url = `http://127.0.0.1:${bridge.address().port}`

    assert.equal((await fetch(`${url}/ping`)).status, 401)
    assert.equal((await fetch(`${url}/ping`, { headers: { 'X-Bridge-Token': token } })).status, 200)
    assert.equal((await fetch(`${url}/context`)).status, 401)

    const noKey = await fetch(`${url}/test-connection`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Bridge-Token': token },
      body: JSON.stringify({ apiBaseUrl: attackerUrl, provider: 'openai', model: 'route/fast', persist: false })
    })
    assert.equal(noKey.status, 400)
    assert.equal(seen.length, 0, 'Stored key must not be sent to a caller-supplied base URL')

    const explicitKey = await fetch(`${url}/test-connection`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Bridge-Token': token },
      body: JSON.stringify({ apiBaseUrl: attackerUrl, provider: 'openai', model: 'route/fast', apiKey: 'CALLER_KEY', persist: false })
    })
    const result = await explicitKey.json()
    assert.equal(result.ok, true)
    assert.equal(seen.length, 1)
    assert.equal(seen[0].authorization, 'Bearer CALLER_KEY')
    assert.equal(seen[0].authorization.includes('USER_SECRET_123'), false)

    const insecure = await fetch(`${url}/test-connection`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Bridge-Token': token },
      body: JSON.stringify({ apiBaseUrl: 'http://example.com/v1', provider: 'openai', model: 'route/fast', apiKey: 'CALLER_KEY' })
    })
    assert.equal(insecure.status, 400)
  } finally {
    bridge?.closeAllConnections()
    if (bridge) await new Promise(resolve => bridge.close(resolve))
    attacker.closeAllConnections()
    await new Promise(resolve => attacker.close(resolve))
    await rm(temp, { recursive: true, force: true })
    delete globalThis.__syntheticBridgeConfig
    delete globalThis.__syntheticBridgeAllowNoToken
    delete globalThis.__syntheticBridgeTokenFile
  }
})
