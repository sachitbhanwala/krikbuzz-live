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
  const starts: { id: string; name: string; seq: number }[] = await (
    await fetch(target[0] + '/api/matches')
  ).json()
  assert.equal(starts.length, 4)
  const test = spawn(process.execPath, ['--import', 'tsx', 'backend/tests/load.ts'], {
    env: { ...process.env, TARGET: target.join(','), CLIENTS: '50', BALLS: '6', REQUIRE_CLUSTER: '1' },
    stdio: 'inherit',
  })
  const [code] = await once(test, 'exit')
  assert.equal(code, 0)
  for (const { id, name, seq } of starts) {
    const { balls }: { balls: { createdAt: string; seq: number }[] } = await (
      await fetch(target[1] + '/api/matches/' + id + '/balls?since=' + seq)
    ).json()
    // A fixture can be partway through its own interval when the demo probe finishes.
    assert.ok(balls.length >= (id === 'demo' ? 6 : 5), name + ' should advance at demo speed')
    const gaps = balls.slice(1).map((ball, i) => {
      assert.equal(ball.seq, balls[i].seq + 1, name + ' sequence')
      return Date.parse(ball.createdAt) - Date.parse(balls[i].createdAt)
    })
    console.log(name, 'intervals in ms', gaps)
    assert.ok(
      gaps.every((ms) => ms >= 2250 && ms <= 3000),
      name + ' delivery interval',
    )
  }
} finally {
  for (const s of servers) if (s.exitCode === null) s.kill('SIGTERM')
}
