import assert from 'node:assert/strict'
import { WebSocket } from 'ws'
import type { compactScore, Delivery } from '../src/cricket.js'

type Preview = ReturnType<typeof compactScore>
type Ball = Delivery & { matchId: string; seq: number; createdAt: string }
const origin = new URL(process.env.TARGET ?? 'http://127.0.0.1:4080')
const fixtures = ['demo', 'eng-nz', 'pak-sa', 'sl-ban']

async function get(path: string) {
  const response = await fetch(new URL(path, origin), {
    redirect: 'error',
    signal: AbortSignal.timeout(8000),
  })
  assert.equal(response.status, 200, path + ' returned HTTP ' + response.status)
  return response
}

// Read through a complete event boundary. A proxy can split a line across
// chunks or send several events together. Don't wait for the stream to close.
async function preview(id: string) {
  const res = await get('/api/matches/' + id + '/preview')
  assert.match(res.headers.get('content-type') ?? '', /^text\/event-stream\b/i, id)
  assert.match(res.headers.get('cache-control') ?? '', /\bno-store\b/i, id)
  assert.ok(res.body)
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  const scores: Preview[] = []
  let buffer = ''
  try {
    while (scores.length < 2) {
      const { value, done } = await reader.read()
      assert.ok(!done, id + ' preview ended before a live update')
      const frames = (buffer + value).split(/\r?\n\r?\n/)
      buffer = frames.pop()!
      for (const frame of frames) {
        if (!frame.startsWith('data:')) continue
        const score: Preview = JSON.parse(frame.slice(5))
        assert.equal(score.id, id, id + ' received another fixture’s preview')
        assert.ok(Number.isSafeInteger(score.seq) && score.seq >= 0, id + ' invalid cursor')
        scores.push(score)
        if (scores.length === 2) break
      }
    }
  } finally {
    await reader.cancel()
  }
  assert.equal(scores[1].seq, scores[0].seq + 1, id + ' preview skipped or repeated a ball')
  return scores
}

async function checkFixture(id: string, listed: number) {
  const [first, next] = await preview(id)
  assert.ok(first.seq >= listed, id + ' preview is behind the match list')
  // Deliberately resume one delivery behind. The second preview must be
  // replayed before ready, and a new live delivery must follow ready.
  const url = new URL('/ws', origin)
  url.protocol = origin.protocol === 'https:' ? 'wss:' : 'ws:'
  url.search = new URLSearchParams({ matchId: id, since: String(first.seq) }).toString()
  const socket = new WebSocket(url)
  const balls: Ball[] = []
  let ready = false
  let cursor = first.seq
  const deadline = setTimeout(() => socket.terminate(), 10000)
  try {
    await new Promise<void>((resolve, reject) => {
      socket.on('error', reject)
      socket.on('close', () => reject(Error(id + ' socket closed before replay and live delivery')))
      socket.on('message', (data) => {
        try {
          const event = JSON.parse(data.toString())
          if (event.type === 'ready') {
            assert.equal(event.match.id, id)
            assert.equal(event.match.seq, cursor, id + ' incomplete replay')
            assert.ok(cursor >= next.seq, id + ' ready arrived before the missed delivery')
            ready = true
          } else if (event.type === 'ball') {
            assert.equal(event.matchId, id)
            assert.equal(event.seq, ++cursor, id + ' out-of-order ball')
            balls.push(event)
            if (ready) resolve()
          }
        } catch (error) {
          reject(error)
        }
      })
    })
  } finally {
    clearTimeout(deadline)
    socket.terminate()
  }

  const current = next.second ?? next.first
  assert.equal(balls[0].innings, next.second ? 2 : 1)
  assert.equal(balls[0].score, current.score, id + ' preview runs')
  assert.equal(balls[0].wickets, current.wickets, id + ' preview wickets')
  assert.equal(balls[0].legalBalls, current.legalBalls, id + ' preview legal balls')
  const response = await get('/api/matches/' + id + '/balls?since=' + first.seq)
  const stored: { balls: Ball[] } = await response.json()
  // More balls can have committed between the last socket frame and GET.
  const facts = ({ matchId, seq, round, innings, score, wickets, legalBalls, createdAt }: Ball) => ({
    matchId,
    seq,
    round,
    innings,
    score,
    wickets,
    legalBalls,
    createdAt,
  })
  assert.deepEqual(stored.balls.slice(0, balls.length).map(facts), balls.map(facts), id + ' REST replay')
  const gaps = balls.slice(1).map((b, i) => Date.parse(b.createdAt) - Date.parse(balls[i].createdAt))
  assert.ok(gaps.length && gaps.every((ms) => ms > 0 && ms <= 3000), id + ' intervals (ms) ' + gaps)
  console.log(id, {
    since: first.seq,
    replayed: balls.length - 1,
    live: cursor,
    maxIntervalMs: Math.max(...gaps),
  })
}

assert.deepEqual(await (await get('/api/health')).json(), { status: 'ok' })
const matches: { id: string; status: string; seq: number }[] = await (await get('/api/matches')).json()
assert.deepEqual(matches.map((m) => m.id).sort(), fixtures, 'Expected the four demo fixtures')
await Promise.all(
  matches.map(async ({ id, status, seq }) => {
    assert.equal(status, 'live', id)
    assert.ok(Number.isSafeInteger(seq) && seq >= 0, id + ' invalid list cursor')
    await checkFixture(id, seq)
  }),
)
console.log('Health, four live previews, WebSocket handoff and matching REST replay passed.')
