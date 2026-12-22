import test from 'node:test'
import assert from 'node:assert/strict'
import { moduleUrl } from './fixtures/realtime-server.mjs'

const { buildCodingHistory } = await import(moduleUrl('../../src/shared/coding-history.ts'))

test('coding history removes errors/empty turns and keeps a bounded recent window', () => {
  const messages = Array.from({ length: 20 }, (_, index) => ({
    role: index % 2 ? 'assistant' : 'user',
    content: `message-${index}`
  }))
  // Insert inside the last-12 window; filtering must happen before slicing.
  messages.splice(17, 0, { role: 'assistant', content: '**Error:** bridge down', isError: true })
  messages.splice(18, 0, { role: 'user', content: '   ' })
  const history = buildCodingHistory(messages)
  assert.equal(history.length, 12)
  assert.equal(history[0].content, 'message-8')
  assert.equal(history.at(-1).content, 'message-19')
  assert.ok(history.every(turn => turn.role === 'user' || turn.role === 'assistant'))
  assert.equal(history.some(turn => turn.content.includes('**Error:**')), false)
  assert.equal(history.some(turn => turn.content.trim() === ''), false)
})

test('consecutive same-role turns are merged after error/empty filtering', () => {
  const history = buildCodingHistory([
    { role: 'user', content: 'first question' },
    { role: 'assistant', content: '**Error:** failed', isError: true },
    { role: 'user', content: 'second question' },
    { role: 'user', content: 'third question' }
  ])
  assert.equal(history.length, 1)
  assert.equal(history[0].role, 'user')
  assert.match(history[0].content, /first question\n\nsecond question\n\nthird question/)
})

test('a single very long turn is truncated but retained', () => {
  const history = buildCodingHistory([{ role: 'user', content: 'x'.repeat(20000) }])
  assert.equal(history.length, 1)
  assert.equal(history[0].content.length, 8000)
})

test('total-size trimming never leaves an assistant-first history', () => {
  const long = 'y'.repeat(8000)
  const history = buildCodingHistory([
    { role: 'user', content: `u1-${long}` },
    { role: 'assistant', content: `a1-${long}` },
    { role: 'user', content: `u2-${long}` },
    { role: 'assistant', content: `a2-${long}` }
  ])
  assert.equal(history[0].role, 'user')
  assert.match(history[0].content, /^u2-/)
  assert.equal(history.at(-1).role, 'assistant')
})
