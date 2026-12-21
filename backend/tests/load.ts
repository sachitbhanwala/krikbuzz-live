import { WebSocket } from 'ws'
import assert from 'node:assert/strict'
const origins = (process.env.TARGET ?? 'http://localhost:4080').split(',')
const count = Number(process.env.CLIENTS ?? 50)
const samples = Number(process.env.BALLS ?? 5)
const [{ seq }] = await (await fetch(origins[0] + '/api/matches')).json()
const latencies: number[] = []
const times = new Map<number, number[]>()
// Replay during handshake also has to be contiguous. Measure a common
// window of fresh deliveries once all clients have finished replaying.
let ready = 0
let highest = seq
let start: number | undefined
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
    (ws) =>
      new Promise<void>((resolve, reject) => {
        let last = seq
        ws.on('error', reject)
        ws.on('message', (data) => {
          const e = JSON.parse(data.toString())
          if (e.type === 'ready') {
            if (++ready === count) start = highest
            return
          }
          if (e.type !== 'ball' || (start !== undefined && last >= start + samples)) return
          assert.equal(e.seq, ++last)
          highest = Math.max(highest, last)
          if (start === undefined || last <= start) return
          const time = Date.now()
          const list = times.get(last) ?? []
          list.push(time)
          times.set(last, list)
          latencies.push(time - Date.parse(e.createdAt))
          if (last === start + samples) resolve()
        })
      }),
  ),
)
clearTimeout(timer)
clients.forEach((ws) => ws.close())
latencies.sort((a, b) => a - b)
const max = latencies.at(-1)!
const spread = Math.max(...[...times.values()].map((v) => Math.max(...v) - Math.min(...v)))
console.log({
  clients: count,
  balls: samples,
  received: latencies.length,
  p95Ms: latencies[Math.ceil(latencies.length * 0.95) - 1],
  maxMs: max,
  maxSpreadMs: spread,
})
assert.equal(latencies.length, count * samples)
assert.ok(latencies[0] >= 0 && max < 1000, 'Clock skew or latency over budget')
