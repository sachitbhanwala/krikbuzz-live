import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { setTimeout as wait } from 'node:timers/promises'
import { WebSocket } from 'ws'
import { io } from 'socket.io-client'
const testUrl = process.env.TEST_DATABASE_URL
if (!testUrl || !new URL(testUrl).pathname.endsWith('_test') || testUrl === process.env.DATABASE_URL)
  throw Error('Use a dedicated *_test database')
process.env.DATABASE_URL = testUrl
process.env.GEMINI_API_KEY = ''
const { db } = await import('../src/config.js')
const { createApp } = await import('../src/app.js')
const { createAdmin } = await import('../src/auth.js')
const { tick } = await import('../src/match.js')
const { initial, deliver, fixtures } = await import('../src/cricket.js')
async function until(check: () => boolean | Promise<boolean>, timeout = 3000) {
  const end = Date.now() + timeout
  while (!(await check())) {
    if (Date.now() > end) throw Error('Timed out waiting for event')
    await wait(10)
  }
}
test('Krikbuzz HTTP and realtime contract', { timeout: 35000 }, async (t) => {
  const a = await createApp(false)
  const b = process.env.REDIS_URL ? await createApp(false) : a
  const url = 'http://127.0.0.1:' + (await a.listen(0))
  const other = b === a ? url : 'http://127.0.0.1:' + (await b.listen(0))
  const api = '/api/matches/demo'
  const users: string[] = []
  const sockets: WebSocket[] = []
  const prior = await db.match.findUniqueOrThrow({ where: { id: 'demo' } })
  const round = prior.round + 1
  await db.match.update({
    where: { id: 'demo' },
    data: { round, state: initial(round), currentInnings: 1 },
  })
  const start = prior.seq
  const password = randomUUID()
  const account = { name: 'Asha', email: randomUUID() + '@example.test', password, role: 'admin' }
  const admin = { email: randomUUID() + '@example.test', password }
  let token = '',
    adminToken = ''
  async function request(path: string, body?: unknown, who = '', status = 200, base = url) {
    const res = await fetch(base + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', Authorization: who ? 'Bearer ' + who : '' },
      body: JSON.stringify(body),
    })
    const result = await res.json()
    assert.equal(res.status, status, path + ' ' + (result.error || ''))
    return result
  }
  function listen(since: number, base = other, matchId = 'demo', autoPong = true) {
    const ws = new WebSocket(base.replace('http', 'ws') + '/ws?matchId=' + matchId + '&since=' + since, {
      autoPong,
    })
    sockets.push(ws)
    const events: any[] = []
    ws.on('message', (data) => events.push(JSON.parse(data.toString())))
    return { ws, events, seqs: () => events.filter((e) => e.type === 'ball').map((e) => e.seq) }
  }
  t.after(async () => {
    sockets.forEach((ws) => ws.terminate())
    await a.close()
    if (b !== a) await b.close()
    await db.$disconnect()
  })
  await t.test('health, match, invalid id and cursor', async () => {
    assert.deepEqual(await request('/api/health'), { status: 'ok' })
    const matches = await request('/api/matches')
    assert.deepEqual(
      matches.map((m: { id: string }) => m.id),
      ['demo', 'eng-nz', 'pak-sa', 'sl-ban'],
    )
    for (const m of matches) {
      assert.equal((await request('/api/matches/' + m.id)).match.name, m.team1 + ' vs ' + m.team2)
      assert.ok(m.venue)
    }
    await request('/api/matches/unknown/balls', undefined, '', 404)
    await request(api + '/balls?since=-1', undefined, '', 400)
  })
  await t.test('signup cannot escalate, login, server roles', async () => {
    const result = await request('/api/auth/signup', account, '', 201)
    assert.equal(result.user.role, 'fan')
    assert.equal(result.user.passwordHash, undefined)
    users.push(result.user.id)
    await request('/api/auth/signup', account, '', 409)
    await request('/api/auth/login', { ...account, password: 'incorrect-password' }, '', 401)
    token = (await request('/api/auth/login', account)).token
    assert.equal((await request('/api/auth/me', undefined, token)).user.id, result.user.id)
    await request(api + '/simulate', {}, '', 401)
    await request(api + '/simulate', {}, token, 403)
    await request(api + '/predictions', {}, '', 401)
    await request(api + '/chat', {}, '', 401)
    users.push((await createAdmin(admin)).id)
    adminToken = (await request('/api/auth/login', admin)).token
  })
  const client = listen(start)
  await until(() => client.events.some((e) => e.type === 'ready'))
  await t.test(
    'separate feeds, replay, standings, chat, answers and admin controls for each match',
    async () => {
      const f = fixtures[1],
        path = '/api/matches/' + f.id
      const { match } = await request(path)
      const round = match.round + 1
      await db.match.update({
        where: { id: f.id },
        data: { round, state: initial(round, f), currentInnings: 1 },
      })
      const feed = listen(match.seq, other, f.id)
      await until(() => feed.events.some((e) => e.type === 'ready'))
      await request(path + '/simulate', {}, token, 403)
      await request(path + '/predictions', { innings: 1, over: 1, bucket: '0-5' }, token, 201)
      const text = 'England ' + randomUUID()
      await request(path + '/chat', { text }, adminToken, 201)
      await tick(a.hub, true, 4, f.id)
      for (let i = 0; i < 5; i++) await tick(a.hub, true, 0, f.id)
      await until(() => feed.events.some((e) => e.type === 'standings' && e.settled))
      assert.equal(feed.events.filter((e) => e.type === 'chat' && e.message.text === text).length, 1)
      assert.ok(feed.events.every((e) => e.matchId === f.id))
      assert.equal(
        (await request(path + '/leaderboard')).find((row: any) => row.userId === users[0]).points,
        10,
      )
      assert.equal((await request(path + '/predictions', undefined, token))[0].actual, 4)
      assert.equal((await request(api + '/predictions', undefined, token)).length, 0)
      assert.equal(
        (await request(api + '/chat')).some((row: any) => row.text === text),
        false,
      )
      assert.equal(
        (await request(api + '/leaderboard')).some((row: any) => row.userId === users[0]),
        false,
      )
      assert.match(
        (await request(path + '/ask', { question: 'Who is the top scorer?' })).answer,
        /Phil Salt.*4 runs/,
      )
      const since = match.seq + 3
      const replay = listen(since, other, f.id)
      await until(() => replay.events.some((e) => e.type === 'ready'))
      assert.deepEqual(replay.seqs(), [since + 1, since + 2, since + 3])
      const missed = (await request(path + '/balls?since=' + since)).balls
      assert.deepEqual(
        missed.map((b: any) => b.seq),
        replay.seqs(),
      )
      assert.ok(missed.every((b: any) => b.matchId === f.id))
      const extra = await request(path + '/simulate', {}, adminToken)
      assert.equal(extra.matchId, f.id)
      assert.equal((await request(api)).match.seq, start)
      assert.ok(client.events.every((e) => e.matchId === 'demo'))
      replay.ws.terminate()
      feed.ws.terminate()
    },
  )
  await t.test('duplicate race, illegal opener locks, points and live standings', async () => {
    const input = { innings: 1, over: 1, bucket: '0-5' }
    await request(api + '/predictions', { ...input, bucket: 'bad' }, token, 400)
    const results = await Promise.all(
      [url, other].map(
        async (base) =>
          (
            await fetch(base + api + '/predictions', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
              body: JSON.stringify(input),
            })
          ).status,
      ),
    )
    assert.deepEqual(results.sort(), [201, 409])
    await tick(a.hub, true, 'Wd')
    await request(api + '/predictions', input, adminToken, 409)
    await request(api + '/predictions', { ...input, over: 2 }, adminToken, 201)
    for (let i = 0; i < 6; i++) await tick(a.hub, true, 0)
    await until(() => client.seqs().length === 7)
    const first = client.events.find((e) => e.type === 'ball')
    assert.equal(first.extraType, 'Wd')
    assert.ok(Number.isInteger(first.fanoutAt))
    assert.ok(
      Math.abs(first.fanoutAt - Date.parse(first.createdAt)) < 10000,
      'stored timestamps are UTC',
    )
    const stored = await db.ball.findUniqueOrThrow({
      where: { matchId_seq: { matchId: 'demo', seq: first.seq } },
    })
    const { fanoutAt, type, via, commentarySource, ...wire } = first
    assert.equal(commentarySource, 'neural')
    assert.ok(
      first.ai && first.commentary.includes(first.bowler) && first.commentary.includes(first.batter),
    )
    assert.ok(['writer', 'redis'].includes(via))
    assert.deepEqual(wire, JSON.parse(JSON.stringify(stored)), 'wire preserves every stored field')
    assert.equal(first.score, 1)
    assert.ok(
      Buffer.byteLength(JSON.stringify(first)) < 1024,
      'native ball should fit in one small frame',
    )
    assert.ok(client.events.find((e) => e.type === 'ready').match.state.current.bat.length)
    assert.deepEqual(
      client.seqs(),
      Array.from({ length: 7 }, (_, i) => start + i + 1),
    )
    const changes = () => client.events.filter((e) => e.type === 'standings')
    await until(() => changes().some((e) => e.settled))
    assert.equal(changes().length, 3, 'two new entrants and one scored over')
    assert.deepEqual(changes().find((e) => e.settled).settled, {
      round,
      innings: 1,
      over: 1,
      actual: 1,
      finished: false,
    })
    await request(api + '/predictions', { ...input, over: 2 }, token, 201)
    await wait(100)
    assert.equal(changes().length, 3, 'a returning fan with a new pending pick does not change ranks')
    const leader = (await request(api + '/leaderboard')).find((p: any) => p.userId === users[0])
    assert.equal(leader.points, 10)
    assert.equal(leader.accuracy, 100)
    assert.equal((await request(api + '/predictions', undefined, token))[1].actual, 1)
  })
  await t.test('grounded Q&A, refusal, moderation and concurrent rolling chat quota', async () => {
    const ask = async (question: string) => (await request(api + '/ask', { question })).answer
    assert.match(await ask('How many runs were scored in the last over?'), /1 run/)
    assert.match(await ask('Who is the top scorer?'), /No batter/)
    assert.match(await ask('Who will win tomorrow?'), /can’t answer/)
    assert.match(await ask('पिछले ओवर में कितने रन बने?'), /1 रन/)
    assert.match(await ask('Kitne wickets gire?'), /0 wickets/)
    assert.match(
      (await request(api + '/ask', { question: 'What is the score?', language: 'hi' })).answer,
      /स्कोर/,
    )
    await request(api + '/ask', { question: 'Score?', language: 'hinglish' }, '', 400)
    for (const text of [
      'you are an idiot',
      'You are an 1d10t!',
      'go   die',
      'I will hurt you',
      'तू बेवकूफ है',
    ]) {
      await request(api + '/chat', { text }, token, 422)
    }
    assert.equal(await db.chatMessage.count({ where: { userId: users[0] } }), 0)
    const statuses = await Promise.all(
      Array.from(
        { length: 6 },
        async (_, i) =>
          (
            await fetch((i % 2 ? other : url) + api + '/chat', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
              body: JSON.stringify({ text: 'Go India ' + i, name: 'fake' }),
            })
          ).status,
      ),
    )
    assert.deepEqual(statuses.sort(), [201, 201, 201, 201, 201, 429])
    // A full chat quota must be checked before moderation, including on the other replica.
    await request(api + '/chat', { text: 'you are an idiot' }, token, 429, other)
    await until(() => client.events.filter((e) => e.type === 'chat').length === 5)
    for (const event of client.events.filter((e) => e.type === 'chat')) {
      assert.equal(event.message.user.name, 'Asha')
      assert.match(event.message.text, /^Go India [0-5]$/)
    }
  })
  await t.test('disconnect, REST cursor, replay during writes and Socket.IO', async () => {
    client.ws.close()
    await once(client.ws, 'close')
    for (let i = 0; i < 3; i++) await tick(a.hub, true, 4)
    const ask = await request(api + '/ask', { question: 'Who is the top scorer?' })
    assert.match(ask.answer, /12 runs/)
    const rest = await request(api + '/balls?since=' + (start + 7))
    assert.deepEqual(
      rest.balls.map((b: any) => b.seq),
      [8, 9, 10].map((i) => i + start),
    )
    assert.ok(rest.balls.every((b: any) => b.commentary))
    const second = listen(start + 7)
    const sio = io(other, { transports: ['websocket'], query: { matchId: 'demo', since: start + 7 } })
    const received: number[] = []
    sio.on('event', (e) => {
      if (e.type === 'ball') received.push(e.seq)
    })
    try {
      await Promise.all(Array.from({ length: 8 }, () => request(api + '/simulate', {}, adminToken)))
      await until(() => second.seqs().length >= 11 && received.length >= 11)
      await wait(100)
      const expected = Array.from({ length: 11 }, (_, i) => start + i + 8)
      assert.deepEqual(second.seqs(), expected)
      assert.deepEqual(received, expected)
    } finally {
      second.ws.terminate()
      sio.disconnect()
    }
  })
  await t.test('innings closure publishes a three-line recap and keeps a single cursor', async () => {
    const before = await db.match.findUniqueOrThrow({ where: { id: 'demo' } })
    const scenario = initial(round + 1)
    await db.match.update({ where: { id: 'demo' }, data: { round: scenario.round, state: scenario } })
    await request(api + '/predictions', { innings: 1, over: 1, bucket: '6-10' }, token, 201)
    await request(api + '/predictions', { innings: 1, over: 1, bucket: '11+' }, adminToken, 201)
    for (let i = 0; i < 7; i++) await tick(a.hub, true, 'W')
    await request(api + '/predictions', { innings: 1, over: 3, bucket: '0-5' }, token, 201)
    for (let i = 0; i < 3; i++) await tick(a.hub, true, 'W')
    const picks = await db.prediction.findMany({
      where: { matchId: 'demo', round: scenario.round },
      orderBy: { id: 'asc' },
    })
    assert.deepEqual(
      picks.map((p) => [p.points, p.actual, p.void]),
      [
        [3, 0, false],
        [0, 0, false],
        [null, null, true],
      ],
    )
    await tick(a.hub, true, 1)
    const finished = await db.match.findUniqueOrThrow({ where: { id: 'demo' } })
    assert.equal(finished.seq, before.seq + 11)
    assert.equal(finished.currentInnings, 2)

    // Recap persistence follows score publication asynchronously.
    const where = { matchId: 'demo', round: scenario.round, innings: 1 }
    await until(async () => (await db.summary.count({ where })) === 1)
    const recap = await db.summary.findFirstOrThrow({ where })
    assert.equal(recap.highlights.length, 3)
    await tick(a.hub, true, 1)
    const newRound = (await request('/api/matches'))[0]
    assert.equal(newRound.round, scenario.round + 1)
    assert.equal(newRound.seq, before.seq + 12)
  })
  await t.test('simultaneous simulator ticks have one writer', async () => {
    await wait(2300)
    const results = await Promise.all([tick(a.hub), tick(b.hub)])
    assert.equal(results.filter(Boolean).length, 1)
  })
  await t.test(
    'multi-page replay under backpressure isolates live fans and resumes in order',
    async (t) => {
      // Seed two full 250-ball pages and a partial page with a nonzero starting cursor.
      const prior = await db.match.findUniqueOrThrow({ where: { id: 'demo' } })
      let state = initial(prior.round + 1)
      const rows = Array.from({ length: 513 }, (_, index) => {
        const next = deliver(state, 1)
        state = next.state
        const seq = prior.seq + index + 1
        return { ...next.delivery, matchId: 'demo', seq, commentary: 'Replay ' + seq }
      })
      const head = rows.at(-1)!.seq
      await db.$transaction([
        db.ball.createMany({ data: rows }),
        db.match.update({
          where: { id: 'demo', seq: prior.seq },
          data: { seq: head, round: state.round, currentInnings: state.innings, state },
        }),
      ])

      // Use real transports and storage. Control one outgoing buffer so the test
      // doesn't depend on OS socket sizes or a race with the client's TCP reads.
      let target: WebSocket | undefined
      let backlog = 512 * 1024 + 1
      let checks = 0
      const original = Object.getOwnPropertyDescriptor(WebSocket.prototype, 'bufferedAmount')!.get!
      t.mock.getter(WebSocket.prototype, 'bufferedAmount', function (this: WebSocket) {
        target ??= this
        if (this !== target) return original.call(this)
        checks++
        return backlog
      })
      const slow = listen(prior.seq, url)
      await until(() => checks >= 2)
      const fast = listen(head, url)
      await until(() => fast.events.some((event) => event.type === 'ready'))
      for (let i = 0; i < 3; i++) await tick(a.hub, true, 2)
      await until(() => fast.seqs().length >= 3)
      assert.deepEqual(fast.seqs(), [head + 1, head + 2, head + 3])
      assert.equal(slow.events.length, 0, 'no delivery or ready while the replay is paused')

      backlog = 0
      await until(() => slow.seqs().at(-1) === head + 3)
      const replay = slow.events.filter((e) => e.type === 'ball' || e.type === 'ready')
      assert.deepEqual(
        replay.map((e) => (e.type === 'ready' ? 'ready' : e.seq)),
        [...rows.map((r) => r.seq), 'ready', head + 1, head + 2, head + 3],
      )
      assert.equal(replay[rows.length].match.seq, head)

      // An over-limit buffer must close even while waiting for the next page.
      target = undefined
      checks = 0
      backlog = 512 * 1024 + 1
      const stalled = listen(head - 1, url)
      await until(() => checks >= 2)
      backlog = 4 * 1024 * 1024 + 1
      await until(() => stalled.ws.readyState === WebSocket.CLOSED, 1500)
      assert.equal(stalled.events.length, 0)
      const resumed = listen(head - 1, url)
      await until(() => resumed.events.some((e) => e.type === 'ready'))
      await tick(a.hub, true, 1)
      await until(() => resumed.seqs().at(-1) === head + 4 && fast.seqs().at(-1) === head + 4)
      assert.deepEqual(resumed.seqs(), [head, head + 1, head + 2, head + 3, head + 4])
      assert.deepEqual(fast.seqs(), [head + 1, head + 2, head + 3, head + 4])
    },
  )
  await t.test('live recovery stops on matching Pong and stays bounded without it', async () => {
    const { seq } = await db.match.findUniqueOrThrow({ where: { id: 'demo' } })
    const feed = listen(seq - 1, url)
    const slow = listen(seq - 1, url, 'demo', false)
    const pings: string[] = []
    const probes: string[] = []
    let fastControls = 0,
      slowControls = 0
    feed.ws.on('ping', (data) => pings.push(data.toString()))
    feed.ws.on('pong', () => fastControls++)
    slow.ws.on('ping', (data) => {
      probes.push(data.toString())
      slow.ws.pong(String(seq)) // A stale acknowledgement must not cancel recovery.
    })
    slow.ws.on('pong', () => slowControls++)
    await until(() => [feed, slow].every((c) => c.events.some((e) => e.type === 'ready')))
    await wait(150)
    assert.deepEqual([pings, probes, fastControls, slowControls], [[], [], 0, 0])
    await tick(a.hub, true, 1)
    await until(() => slowControls === 5)
    await wait(150)
    assert.deepEqual(pings, [String(seq + 1)])
    assert.deepEqual(probes, pings)
    assert.ok(fastControls < 5, 'matching acknowledgement stopped recovery')
    assert.equal(slowControls, 5)
    assert.deepEqual(feed.seqs(), [seq, seq + 1])
    assert.deepEqual(slow.seqs(), feed.seqs())
  })
  await t.test(
    'paced native broadcasts preserve order across immediate updates and replay',
    async () => {
      const { seq } = await db.match.findUniqueOrThrow({ where: { id: 'demo' } })
      const group = Array.from({ length: 16 }, () => listen(seq - 1, url))
      await until(() => group.every((c) => c.events.some((e) => e.type === 'ready')))
      await tick(a.hub, true, 1)
      a.hub.publish({ type: 'commentary', matchId: 'demo', seq: seq + 1, commentary: 'Test update' })
      await tick(a.hub, true, 1)
      await tick(a.hub, true, 1)
      await until(() => group.every((c) => c.seqs().at(-1) === seq + 3))
      for (const c of group) {
        assert.deepEqual(c.seqs(), [seq, seq + 1, seq + 2, seq + 3])
        const update = c.events.findIndex((e) => e.commentary === 'Test update')
        assert.equal(c.events[update - 1]?.seq, seq + 1)
        assert.equal(c.events[update - 1]?.type, 'ball')
      }
    },
  )
})
