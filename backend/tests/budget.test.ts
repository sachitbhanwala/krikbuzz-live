import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.DATABASE_URL = 'postgresql://localhost/unused'
process.env.PUBLIC_ORIGIN = 'http://localhost:4080'
process.env.JWT_SECRET = 'x'.repeat(38)
process.env.GEMINI_API_KEY = 'test-only-stub'
process.env.GEMINI_REQUESTS_PER_MINUTE = '2'
process.env.GEMINI_REQUESTS_PER_DAY = '5'
const { quota, reservation, day } = await import('../src/provider.js')
const empty = {
  id: 1,
  requests: [] as Date[],
  refreshes: [] as Date[],
  book: null,
  bookAt: null,
  blockedUntil: null,
}
const { abusive } = await import('../src/ai.js')
test('provider quota bounds new calls and retains local moderation', async (t) => {
  let row = empty
  t.mock.method(quota, 'claim', async (broadcast: boolean) => {
    const next = reservation(row, new Date(), broadcast)
    if (next) row = { ...row, ...next }
    return { allowed: !!next, book: null, bookAt: null }
  })
  const model = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ candidates: [{ content: { parts: [{ text: '{"abusive":false}' }] } }] }),
  )
  assert.equal(await abusive('Great batting'), false)
  assert.equal(await abusive('Nice game'), false)
  assert.equal(await abusive('You are an idiot'), true)
  // The minute budget is exhausted. Exercise both sides of the local decision.
  for (const text of [
    'I will hurt you',
    'I’ll harm you',
    'You should die!',
    'You’re a piece of trash',
    'You are worthless',
    'तू बेवकूफ है',
    'तुम बेवकूफ़ हो',
  ])
    assert.equal(await abusive(text), true, text)
  for (const text of [
    'That over was garbage',
    'A dropped catch will hurt you in the chase',
    'You are unstoppable!',
    'What a shot!',
    'We will attack them in the powerplay',
    'तुम बहुत अच्छे खेलते हो',
  ])
    assert.equal(await abusive(text), false, text)
  assert.equal(model.mock.callCount(), 1)
})

test('daily budget reserves commentary, limits retries and survives a cooldown', () => {
  const now = new Date()
  const ago = (ms: number) => new Date(+now - ms)
  const row = { ...empty, requests: [ago(120000), ago(180000), ago(240000), ago(300000)] }
  assert.equal(reservation(row, now, false), null)
  assert.ok(reservation(row, now, true))
  assert.equal(reservation({ ...row, requests: [...row.requests, ago(400000)] }, now, true), null)
  assert.ok(reservation({ ...row, requests: [ago(day + 1)] }, now, false))
  assert.equal(reservation({ ...empty, refreshes: [ago(120000), ago(180000)] }, now, true), null)
  assert.equal(reservation({ ...empty, blockedUntil: ago(-60000) }, now, false), null)
  assert.ok(reservation({ ...empty, blockedUntil: ago(1) }, now, false))
})

test('delivery requests leave quota for questions and chat', () => {
  const now = new Date()
  const warm = { ...empty, book: {}, bookAt: now }
  assert.ok(reservation(warm, now, false, true))
  const recent = { ...warm, requests: [now] }
  assert.equal(reservation(recent, now, false, true), null)
  assert.ok(reservation(recent, now, false))
  const older = { ...warm, requests: [new Date(+now - 90000), new Date(+now - 120000)] }
  assert.equal(reservation(older, now, false, true), null)
  assert.ok(reservation(older, now, false))
})
