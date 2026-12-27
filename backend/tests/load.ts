import { WebSocket } from 'ws'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import assert from 'node:assert/strict'
const origins = (process.env.TARGET ?? 'http://localhost:4080').split(',')
const count = Number(process.env.CLIENTS ?? 50)
const samples = Number(process.env.BALLS ?? 5)
const targetMs = Number(process.env.TARGET_MS ?? 1000)
assert.ok(Number.isInteger(targetMs) && targetMs > 0 && targetMs <= 1000)
const missedBalls = new Set<number>()
const matches: { id: string; seq: number }[] = await (await fetch(origins[0] + '/api/matches')).json()
const demo = matches.find((m) => m.id === 'demo')
assert.ok(demo && Number.isInteger(demo.seq), 'demo must have an integer cursor')
const { seq } = demo
const latencies: number[] = []
const created = new Map<number, number>()
const times = new Map<number, number[]>()
// Replay during handshake also has to be contiguous. Measure a common
// window of fresh deliveries once all clients have finished replaying.
let ready = 0
let highest = seq
let start: number | undefined
const loop = monitorEventLoopDelay({ resolution: 10 })
loop.enable()
const edges = new Set<string>()
const gateways = new Map<string, number>()
const paths = new Map<string, number>()
const sources = new Map<string, number>()
const calls = new Map<number, string>()
const requireCluster = process.env.REQUIRE_CLUSTER === '1'
const lateClients = new Set<number>()
const serverTimes: number[] = []
const afterFanout: number[] = []
const clients = Array.from(
  { length: count },
  (_, i) =>
    new WebSocket(origins[i % origins.length].replace(/^http/, 'ws') + '/ws?matchId=demo&since=' + seq),
)
const timer = setTimeout(
  () => {
    console.error('Timeout waiting for all sockets')
    process.exit(1)
  },
  samples * 3500 + 10000,
)
await Promise.all(
  clients.map(
    (ws, index) =>
      new Promise<void>((resolve, reject) => {
        ws.on('upgrade', (response) => {
          const edge = response.headers['x-railway-edge']
          if (typeof edge === 'string') edges.add(edge)
        })
        let last = seq
        ws.on('error', reject)
        ws.on('message', (data) => {
          const e = JSON.parse(data.toString())
          if (e.type === 'ready') {
            if (requireCluster) assert.ok(e.pubsub && e.gateway, 'Redis must be connected at handshake')
            gateways.set(e.gateway, (gateways.get(e.gateway) ?? 0) + 1)
            if (++ready === count) start = highest
            return
          }
          if (e.type !== 'ball' || (start !== undefined && last >= start + samples)) return
          assert.equal(e.seq, ++last)
          highest = Math.max(highest, last)
          if (start === undefined || last <= start) return
          const time = Date.now()
          assert.ok(
            e.ai &&
              typeof e.commentary === 'string' &&
              e.commentary.includes(e.bowler) &&
              e.commentary.includes(e.batter) &&
              !/[\r\n]/.test(e.commentary),
            'Expected one grounded line per ball',
          )
          if (calls.has(last))
            assert.equal(calls.get(last), e.commentary, 'commentary differs across clients')
          calls.set(last, e.commentary)
          sources.set(
            e.commentarySource ?? 'unknown',
            (sources.get(e.commentarySource ?? 'unknown') ?? 0) + 1,
          )
          paths.set(e.via ?? 'replay', (paths.get(e.via ?? 'replay') ?? 0) + 1)
          const list = times.get(last) ?? []
          list.push(time)
          times.set(last, list)
          const timestamp = Date.parse(e.createdAt)
          assert.ok(Number.isFinite(timestamp))
          created.set(last, timestamp)
          latencies.push(time - timestamp)
          if (time - timestamp >= 1000) lateClients.add(index)
          if (time - timestamp >= targetMs) {
            missedBalls.add(last)
            console.log(
              'miss',
              last,
              index,
              time - timestamp,
              e.via,
              'write ms',
              e.writeMs,
              'fanout offset ms',
              e.fanoutAt - timestamp,
            )
          }
          if (Number.isFinite(e.fanoutAt)) {
            serverTimes.push(e.fanoutAt - timestamp)
            afterFanout.push(time - e.fanoutAt)
          }
          if (
            list.length === count &&
            (process.env.DETAIL || Math.max(...list) - timestamp >= targetMs)
          ) {
            const sorted = list.map((t) => t - timestamp).sort((a, b) => a - b)
            console.log({
              seq: last,
              writeMs: e.writeMs,
              sqlMs: e.sqlMs,
              beforeFanoutMs: e.fanoutAt ? e.fanoutAt - timestamp : undefined,
              minMs: sorted[0],
              medianMs: sorted[Math.floor(count / 2)],
              maxMs: sorted.at(-1),
              late: sorted.filter((ms) => ms >= 1000).length,
            })
          }
          if (last === start + samples) resolve()
        })
      }),
  ),
)
clearTimeout(timer)
loop.disable()
clients.forEach((ws) => ws.close())
latencies.sort((a, b) => a - b)
const max = latencies.at(-1)!
const spread = Math.max(...[...times.values()].map((v) => Math.max(...v) - Math.min(...v)))
const stamps = [...created.values()]
const gaps = stamps.slice(1).map((value, i) => value - stamps[i])
console.log({
  edges: [...edges],
  gateways: Object.fromEntries(gateways),
  deliveryPaths: Object.fromEntries(paths),
  commentary: Object.fromEntries(sources),
  maxProbeLoopMs: Math.round(loop.max / 1e6),
  targetMs,
  missedBalls: missedBalls.size,
  misses: latencies.filter((ms) => ms >= targetMs).length,
  lateClients: lateClients.size,
  maxBeforeFanoutMs: serverTimes.length ? Math.max(...serverTimes) : undefined,
  maxAfterFanoutMs: afterFanout.length ? Math.max(...afterFanout) : undefined,
  lateDeliveries: latencies.filter((ms) => ms >= 1000).length,
  maxIntervalMs: Math.max(0, ...gaps),
  clients: count,
  balls: samples,
  received: latencies.length,
  p95Ms: latencies[Math.ceil(latencies.length * 0.95) - 1],
  maxMs: max,
  maxSpreadMs: spread,
})
assert.equal(latencies.length, count * samples)
assert.equal(calls.size, samples)
if (requireCluster) {
  assert.ok(gateways.size >= 2, 'Expected at least two distinct application processes')
  assert.ok(paths.get('redis'), 'No deliveries reached subscribers via Redis')
}
// Rejoin from the start of the measurement window on a new connection.
// A fresh live ball may arrive during the handshake. It must follow the replay.
assert.ok(start !== undefined)
const resume = new WebSocket(origins[0].replace(/^http/, 'ws') + '/ws?matchId=demo&since=' + start)
try {
  let cursor = start
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error('Replay timed out')), 10000)
    resume.on('error', reject)
    resume.on('close', () => {
      clearTimeout(timeout)
      reject(Error('Disconnected during replay'))
    })
    resume.on('message', (data) => {
      const e = JSON.parse(data.toString())
      if (e.type === 'ball') assert.equal(e.seq, ++cursor)
      if (e.type === 'ready') {
        clearTimeout(timeout)
        assert.equal(cursor, e.match.seq)
        resolve()
      }
    })
  })
  assert.ok(cursor >= start + samples)
  console.log('Contiguous replay through seq', cursor)
} finally {
  resume.terminate()
}
assert.ok(
  gaps.every((gap) => gap >= 0 && gap <= 3000),
  'Demo exceeded three seconds between balls',
)
assert.ok(latencies[0] >= 0 && max < targetMs, 'Clock skew or latency over budget')
