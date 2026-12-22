import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { generateVAPIDKeys } from 'web-push'
import { io } from 'socket.io-client'

const testUrl = process.env.TEST_DATABASE_URL
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test') || testUrl === process.env.DATABASE_URL)
  throw Error('Use a dedicated *_test database')
const vapid = generateVAPIDKeys()
const origin = 'https://krikbuzz.example'
Object.assign(process.env, {
  DATABASE_URL: testUrl,
  PUBLIC_ORIGIN: origin,
  GEMINI_API_KEY: '',
  VAPID_PRIVATE_KEY: vapid.privateKey,
  VAPID_PUBLIC_KEY: vapid.publicKey,
  VAPID_SUBJECT: 'mailto:security@example.test',
})
const { db } = await import('../src/config.js')
const { notifyWicket } = await import('../src/push.js')
const { createApp } = await import('../src/app.js')
const { WindowLimit } = await import('../src/limits.js')

test('limits expire independently and recover', () => {
  const limit = new WindowLimit(1, 10)
  assert.ok(limit.allow('a', 0))
  assert.ok(limit.allow('b', 1))
  assert.equal(limit.allow('a', 9), false)
  assert.ok(limit.allow('a', 10))
  assert.equal(limit.allow('b', 10), false)
})

test('account and device protection', { timeout: 20000 }, async (t) => {
  // No simulator or live push deliveries in this suite.
  const app = await createApp(false)
  const url = 'http://127.0.0.1:' + (await app.listen(0))
  const account = { name: 'Test', email: randomUUID() + '@example.test', password: randomUUID() }
  const second = { ...account, email: randomUUID() + '@example.test' }
  t.after(async () => {
    await app.close()
    await db.user.deleteMany({ where: { email: { in: [account.email, second.email] } } })
    await db.$disconnect()
  })
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(url + '/api/' + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })
  const bearer = (token: string) => ({ Authorization: 'Bearer ' + token })
  const me = async (token: string) =>
    (await fetch(url + '/api/auth/me', { headers: bearer(token) })).status
  const signup = await post('auth/signup', account)
  const first = await signup.json()
  const next = await (await post('auth/login', account)).json()
  const other = await (await post('auth/signup', second)).json()
  await t.test(
    'cookie and bearer logout revoke only the selected session, including socket recovery',
    async () => {
      const cookie = 'kb=' + first.token
      const setCookie = signup.headers.get('set-cookie')!
      for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax']) assert.ok(setCookie.includes(flag))
      assert.notEqual(first.token, next.token)
      const viewer = async (withOrigin: boolean) => {
        const since = (await db.match.findUniqueOrThrow({ where: { id: 'demo' } })).seq
        const socket = io(url, {
          transports: ['websocket'],
          query: { matchId: 'demo', since, sync: 1 },
          extraHeaders: withOrigin ? { cookie, origin } : { cookie },
          reconnection: false,
        })
        try {
          return await new Promise((resolve, reject) => {
            socket.on('connect_error', reject)
            socket.on('event', (e) => {
              if (e.type === 'ready') resolve(e.sync.viewer)
            })
          })
        } finally {
          socket.disconnect()
        }
      }
      assert.equal(await viewer(true), first.user.id)
      assert.equal(await viewer(false), null)
      assert.equal(
        (await post('auth/logout', {}, { cookie, origin: 'https://other.example' })).status,
        403,
      )
      assert.equal((await post('auth/logout', {}, { cookie })).status, 403)
      assert.equal(await me(first.token), 200)
      assert.equal((await post('auth/logout', {}, { cookie, origin })).status, 204)
      assert.equal(await me(first.token), 401)
      assert.equal(await viewer(true), null)
      assert.equal(await me(next.token), 200)
    },
  )
  await t.test('subscription keys, ownership, legacy binding and concurrent device limit', async () => {
    const path = 'matches/demo/alerts'
    const keys = { p256dh: generateVAPIDKeys().publicKey, auth: randomBytes(16).toString('base64url') }
    const endpoint = 'https://fcm.googleapis.com/fcm/send/' + randomUUID()
    const register = async (suffix: string, owner = next.token) =>
      (await post(path, { endpoint: endpoint + suffix, keys }, bearer(owner))).status
    const count = () => db.pushSubscription.count({ where: { userId: first.user.id } })
    await db.pushSubscription.create({ data: { endpoint, ...keys } })
    assert.equal((await post(path, { endpoint: 'invalid', keys }, bearer(next.token))).status, 400)
    assert.equal(
      (
        await post(
          path,
          { endpoint, keys: { ...keys, auth: randomBytes(16).toString('base64url') } },
          bearer(other.token),
        )
      ).status,
      409,
    )
    assert.equal(await register(''), 204)
    assert.equal(await register(''), 204)
    assert.equal(await register('', other.token), 409)
    const otherMatch = 'matches/pak-sa/alerts'
    assert.equal((await post(otherMatch, { endpoint, keys }, bearer(next.token))).status, 204)
    const device = () => db.pushSubscription.findUniqueOrThrow({ where: { endpoint } })
    assert.deepEqual((await device()).matchIds, ['demo', 'pak-sa'])
    const removed = await post(otherMatch + '/remove', { endpoint, keys })
    assert.deepEqual(await removed.json(), { remaining: 1 })
    assert.deepEqual((await device()).matchIds, ['demo'])
    await post(path + '/remove', { endpoint, keys: { ...keys, p256dh: generateVAPIDKeys().publicKey } })
    assert.equal(await count(), 1)
    const results = await Promise.all(['a', 'b', 'c', 'd', 'e'].map((s) => register(s)))
    assert.deepEqual(results.sort(), [204, 204, 204, 204, 429])
    assert.equal(await count(), 5)
    assert.equal((await post(path + '/remove', { endpoint, keys })).status, 204)
    assert.equal(await count(), 4)
    assert.equal((await post('auth/logout', {}, bearer(next.token))).status, 204)
    assert.equal(await me(next.token), 401)
  })
  await t.test(
    'wicket delivery removes only expired devices and continues across batches',
    async (t) => {
      // Cross the 20-device batch boundary. No request leaves the test process.
      const prefix = 'https://push.example.test/' + randomUUID() + '/'
      const endpoints = Array.from({ length: 23 }, (_, i) => prefix + i)
      const where = { endpoint: { in: endpoints } }
      t.after(async () => {
        await db.pushSubscription.deleteMany({ where })
      })
      await db.pushSubscription.createMany({
        data: endpoints.map((endpoint) => ({
          endpoint,
          auth: randomBytes(16).toString('base64url'),
          p256dh: generateVAPIDKeys().publicKey,
        })),
      })
      const attempts: string[] = []
      const failures = new Map([
        [endpoints[0], 404],
        [endpoints[1], 503],
        [endpoints[20], 410],
      ])
      const ball = { matchId: 'demo', batter: 'Asha', commentary: 'Caught!', seq: 42 }
      await notifyWicket({ ...ball, matchId: 'eng-nz' }, async ({ endpoint }) => {
        if (endpoint.startsWith(prefix)) attempts.push(endpoint)
        return { statusCode: 201, body: '', headers: {} }
      })
      assert.equal(attempts.length, 0, 'demo devices should not receive England wickets')
      const errors = t.mock.method(console, 'error', () => {})
      await notifyWicket(ball, async ({ endpoint }) => {
        if (endpoint.startsWith(prefix)) attempts.push(endpoint)
        const statusCode = failures.get(endpoint)
        if (statusCode) throw Object.assign(new Error('Stub push failure'), { statusCode })
        return { statusCode: 201, body: '', headers: {} }
      })
      assert.equal(errors.mock.callCount(), 1, 'only the transient failure should be reported')
      assert.deepEqual(attempts.sort(), [...endpoints].sort())
      const remaining = await db.pushSubscription.findMany({ where, select: { endpoint: true } })
      assert.deepEqual(
        remaining.map((row) => row.endpoint).sort(),
        endpoints.filter((_, i) => i !== 0 && i !== 20).sort(),
      )
    },
  )
  await t.test('route spelling and trailing slashes share a budget', async () => {
    for (let i = 0; i < 40; i++)
      assert.equal((await post(i % 2 ? 'matches/demo/ASK/' : 'matches/demo/ask', {})).status, 400)
    assert.equal((await post('matches/demo/ask', {})).status, 429)
    const csp = signup.headers.get('content-security-policy')!
    assert.match(csp, /frame-ancestors 'none'/)
    assert.doesNotMatch(csp, /script-src [^;]*'unsafe-inline'/)
  })
})
