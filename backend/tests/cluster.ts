import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
const database = process.env.TEST_DATABASE_URL
if (
  !database ||
  !new URL(database).pathname.endsWith('_test') ||
  database === process.env.DATABASE_URL ||
  !process.env.REDIS_URL
)
  throw Error('Configure Redis and an isolated *_test database')
const ports = [4491, 4492]
const target = ports.map((p) => 'http://127.0.0.1:' + p)
const servers = ports.map((port) =>
  spawn(process.execPath, ['backend/dist/index.js'], {
    stdio: 'inherit',
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      DATABASE_URL: database,
      GEMINI_API_KEY: '',
      VAPID_PRIVATE_KEY: '',
      REDIS_URL: process.env.REDIS_URL,
    },
  }),
)
try {
  for (const origin of target) {
    let ok = false
    for (let i = 0; i < 60; i++) {
      if (servers.some((s) => s.exitCode !== null)) throw Error('Server stopped during startup')
      try {
        if ((await fetch(origin + '/api/health')).ok) {
          ok = true
          break
        }
      } catch {}
      await wait(100)
    }
    assert.ok(ok, 'Server did not start')
  }
  const head = async () => (await (await fetch(target[0] + '/api/matches')).json())[0].seq
  const starts = await (await fetch(target[0] + '/api/matches')).json()
  const start = await head()
  const test = spawn(process.execPath, ['--import', 'tsx', 'backend/tests/load.ts'], {
    env: { ...process.env, TARGET: target.join(','), CLIENTS: '50', BALLS: '6' },
    stdio: 'inherit',
  })
  const [code] = await once(test, 'exit')
  assert.equal(code, 0)
  const { balls } = await (await fetch(target[1] + '/api/matches/demo/balls?since=' + start)).json()
  assert.ok(balls.length >= 6)
  const ends = await (await fetch(target[1] + '/api/matches')).json()
  assert.equal(ends.length, 4)
  for (const m of ends) {
    const before = starts.find((s: { id: string }) => s.id === m.id)
    assert.ok(m.seq > before.seq, m.name + ' advanced across replicas')
    console.log(m.name, m.seq - before.seq, 'deliveries')
  }
  const gaps = balls
    .slice(1)
    .map(
      (b: { createdAt: string }, i: number) => Date.parse(b.createdAt) - Date.parse(balls[i].createdAt),
    )
  console.log('Simulator intervals, ms', gaps)
  assert.ok(gaps.every((v: number) => v >= 2250 && v <= 3000))
} finally {
  for (const s of servers) if (s.exitCode === null) s.kill('SIGTERM')
}
