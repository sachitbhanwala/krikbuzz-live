import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import { Prisma } from '@prisma/client'
import { deliver, fixtures, initial, type Outcome } from '../src/cricket.js'

const testUrl = process.env.TEST_DATABASE_URL
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test') || testUrl === process.env.DATABASE_URL)
  throw Error('Use a dedicated *_test database')
Object.assign(process.env, {
  DATABASE_URL: testUrl,
  GEMINI_API_KEY: 'test-only-stub',
  GEMINI_COMMENTARY: 'cached',
  GEMINI_REQUESTS_PER_MINUTE: '4',
  GEMINI_REQUESTS_PER_DAY: '15',
  VAPID_PRIVATE_KEY: '',
  REDIS_URL: '',
})
const { db } = await import('../src/config.js')
const { broadcast, Broadcast } = await import('../src/broadcast.js')
const { quota, day } = await import('../src/provider.js')
const { highlights, answer, facts, abusive } = await import('../src/ai.js')
const { tick } = await import('../src/match.js')
const { createApp } = await import('../src/app.js')
const outcomes: Outcome[] = [0, 1, 2, 3, 4, 6, 'Wd', 'Nb', 'B', 'Lb', 'W']
const book = {
  calls: Object.fromEntries(outcomes.map((o) => [o, [0, 4, 8]])),
  batting: [0, 3],
  bowling: [1, 2],
}

const where = { id: 1 }

async function resetBudget(t: TestContext) {
  const previous = await db.aiBudget.findUniqueOrThrow({ where })
  t.after(async () => {
    await db.aiBudget.update({
      where,
      data: {
        ...previous,
        book: previous.book === null ? Prisma.DbNull : (previous.book as Prisma.InputJsonValue),
      },
    })
    await db.$disconnect()
  })
  await db.aiBudget.update({
    where,
    data: { requests: [], refreshes: [], book: Prisma.DbNull, bookAt: null, blockedUntil: null },
  })
}

test('a provider cooldown keeps questions, chat and commentary local until it expires', async (t) => {
  await resetBudget(t)
  const { delivery, state } = deliver(initial(), 4)
  const recorded = facts(state, delivery, null)
  let limited = true
  const model = t.mock.method(globalThis, 'fetch', async () =>
    limited
      ? new Response(null, { status: 429, headers: { 'Retry-After': '120' } })
      : Response.json({ candidates: [{ content: { parts: [{ text: '{"abusive":true}' }] } }] }),
  )
  const before = Date.now()
  assert.match(await answer('Who leads the batting charts?', recorded), /can’t answer/)
  assert.equal(
    await answer('Who is the top scorer?', recorded),
    'Rohit Sharma has the top score of 4 runs.',
  )
  const { blockedUntil, requests } = await db.aiBudget.findUniqueOrThrow({ where })
  assert.ok(blockedUntil && blockedUntil.getTime() >= before + 120000)
  assert.equal(requests.length, 1)

  limited = false
  assert.equal(await abusive('Great batting'), false)
  assert.equal(await abusive('1d10t!'), true)
  assert.equal(await answer('What is the score?', recorded), recorded.score)
  const cold = new Broadcast()
  await cold.ready()
  assert.equal(cold.render(delivery), null)
  assert.equal(model.mock.callCount(), 1)

  await db.aiBudget.update({ where, data: { blockedUntil: new Date(0) } })
  assert.equal(await abusive('a provider-only violation'), true)
  assert.equal(model.mock.callCount(), 2)
})

test(
  'one shared Gemini composition covers the live feed and survives a restart',
  { timeout: 20000 },
  async (t) => {
    const app = await createApp(false)
    t.after(() => app.close())
    await resetBudget(t)
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let response: unknown = book
    const model = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
      const payload = JSON.parse(String(init.body)).contents[0].parts[0].text
      assert.doesNotMatch(payload, /Rohit Sharma|Phil Salt|Babar Azam|Pathum Nissanka/)
      await held
      return Response.json({
        candidates: [{ content: { parts: [{ text: JSON.stringify(response) }] } }],
      })
    })
    // Hold the model until the committed delivery has already reached the hub.
    const publish = t.mock.method(app.hub, 'publish')
    const rows = await Promise.all(fixtures.map((f) => tick(app.hub, true, 4, f.id)))
    assert.equal(publish.mock.calls.filter((c) => c.arguments[0].type === 'ball').length, rows.length)
    for (const row of rows)
      assert.ok(row && row.ai && row.commentarySource === 'neural' && row.commentary)
    const otherWorker = new Broadcast()
    const coldStart = otherWorker.ready()
    release()
    await Promise.all([broadcast.ready(), coldStart])
    assert.equal(model.mock.callCount(), 1)
    for (
      let i = 0;
      i < 100 &&
      publish.mock.calls.filter((c) => c.arguments[0].type === 'commentary').length < rows.length;
      i++
    )
      await wait(10)
    for (const row of rows) {
      const ball = await db.ball.findUniqueOrThrow({
        where: { matchId_seq: { matchId: row!.matchId, seq: row!.seq! } },
      })
      assert.equal(ball.ai, true)
      assert.ok(ball.commentary.includes(ball.batter) && ball.commentary.includes(ball.bowler))
      assert.match(ball.commentary, /four|boundary/i)
      assert.ok(
        publish.mock.calls.some(
          (c) =>
            c.arguments[0].type === 'commentary' &&
            c.arguments[0].matchId === ball.matchId &&
            c.arguments[0].seq === ball.seq,
        ),
      )
    }
    const restarted = new Broadcast()
    await restarted.ready()
    for (const f of fixtures) {
      const state = initial(1, f)
      const warm = await tick(app.hub, true, 1, f.id)
      assert.equal(warm?.ai, true)
      for (const outcome of outcomes) {
        const { delivery } = deliver(state, outcome)
        const text = restarted.render(delivery)!
        assert.ok(text.includes(delivery.batter) && text.includes(delivery.bowler))
        assert.equal(text, broadcast.render(delivery))
        assert.equal(text, otherWorker.render(delivery))
      }
      const summary = await highlights(state.current)
      assert.match(summary[2], /sixes/)
    }
    // Exercise an entire simulated day of fast-path calls without waiting for real time.
    const balls = outcomes.flatMap((outcome) =>
      fixtures.map((f) => deliver(initial(1, f), outcome).delivery),
    )
    const { bookAt } = await db.aiBudget.findUniqueOrThrow({ where })
    let time = bookAt!.getTime()
    const clock = t.mock.method(Date, 'now', () => time)
    for (let i = 0; i < day / 2250; i++) {
      for (let j = 0; j < fixtures.length; j++) {
        const delivery = balls[(i % outcomes.length) * fixtures.length + j]
        await restarted.ready()
        assert.ok(restarted.render(delivery)?.includes(delivery.batter))
      }
      time += 2250
    }
    clock.mock.restore()
    assert.equal(model.mock.callCount(), 1)
    const old = new Date(Date.now() - day - 1000)
    await db.aiBudget.update({ where, data: { bookAt: old, requests: [old], refreshes: [old] } })
    response = { ...book, calls: { ...book.calls, W: [0, 4, 99] } }
    const replicas = Array.from({ length: 4 }, () => new Broadcast())
    await Promise.all(replicas.map((r) => r.ready()))
    assert.equal(model.mock.callCount(), 2, 'only one worker refreshes an expired book')
    for (const r of replicas)
      assert.equal(
        r.render(balls[0]),
        restarted.render(balls[0]),
        'a malformed refresh retains the last good book',
      )
    const remaining = await Promise.all(Array.from({ length: 10 }, () => quota.claim(false)))
    assert.equal(
      remaining.filter((c) => c.allowed).length,
      3,
      'all tasks share the four requests per minute limit',
    )
    // Once only a daily slot remains, a new replica can spend it on a retry
    // even when many fans are asking questions.
    const earlier = new Date(Date.now() - 120000)
    await db.aiBudget.update({
      where,
      data: { requests: Array(14).fill(earlier), refreshes: [earlier] },
    })
    assert.equal((await quota.claim(false)).allowed, false)
    response = book
    const retry = new Broadcast()
    await retry.ready()
    assert.equal(model.mock.callCount(), 3)
    assert.ok(retry.render(balls[0]))
    assert.equal((await quota.claim(false)).allowed, false)
    assert.equal((await db.aiBudget.findUniqueOrThrow({ where })).requests.length, 15)
  },
)

test('individual commentary follows the live ball and rejects invented scores', async (t) => {
  const { env } = await import('../src/config.js')
  const mode = env.GEMINI_COMMENTARY
  env.GEMINI_COMMENTARY = 'delivery'
  t.after(() => {
    env.GEMINI_COMMENTARY = mode
  })
  const app = await createApp(false)
  t.after(() => app.close())
  await resetBudget(t)
  await db.aiBudget.update({ where, data: { book, bookAt: new Date() } })
  const publish = t.mock.method(app.hub, 'publish')
  let release!: () => void
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  const replies: string[] = []
  const model = t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const input = JSON.parse(JSON.parse(String(init.body)).contents[0].parts[0].text)
    const commentary =
      input.starts[0] + input.endings[0] + (replies.length ? ' Score: 999/0.' : input.suffixes[1])
    replies.push(commentary)
    await held
    return Response.json({
      candidates: [{ content: { parts: [{ text: JSON.stringify({ commentary }) }] } }],
    })
  })
  const first = await tick(app.hub, true, 4)
  const second = await tick(app.hub, true, 'Wd')
  assert.ok(first && second && first.ai && second.ai)
  assert.equal(publish.mock.calls.filter((c) => c.arguments[0].type === 'ball').length, 2)
  release()
  for (
    let i = 0;
    i < 150 && publish.mock.calls.filter((c) => c.arguments[0].type === 'commentary').length < 2;
    i++
  )
    await wait(20)
  assert.equal(model.mock.callCount(), 2)
  const saved = await db.ball.findMany({
    where: { matchId: 'demo', seq: { in: [first.seq!, second.seq!] } },
  })
  assert.equal(saved.length, 2)
  assert.ok(saved.some((b) => b.commentary === replies[0]))
  for (const b of saved) {
    assert.ok(b.ai && b.commentary.includes(b.batter) && !b.commentary.includes('999/0'))
    assert.match(b.commentary, b.extraType ? /wide/i : /four/i)
    assert.ok(
      publish.mock.calls.some(
        (c) =>
          c.arguments[0].type === 'commentary' &&
          c.arguments[0].seq === b.seq &&
          c.arguments[0].commentary === b.commentary,
      ),
    )
  }
})
