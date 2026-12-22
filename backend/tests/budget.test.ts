import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.DATABASE_URL = 'postgresql://localhost/unused'
process.env.PUBLIC_ORIGIN = 'http://localhost:4080'
process.env.JWT_SECRET = 'x'.repeat(38)
process.env.GEMINI_API_KEY = 'test-only-stub'
process.env.GEMINI_REQUESTS_PER_MINUTE = '1'
const { abusive } = await import('../src/ai.js')
test('provider quota bounds new calls and retains local moderation', async (t) => {
  const model = t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ candidates: [{ content: { parts: [{ text: '{"abusive":false}' }] } }] }),
  )
  assert.equal(await abusive('Great batting'), false)
  assert.equal(await abusive('Nice game'), false)
  assert.equal(await abusive('You are an idiot'), true)
  assert.equal(model.mock.callCount(), 1)
})
