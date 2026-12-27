import { setImmediate as yieldToLive, setTimeout as wait } from 'node:timers/promises'
import type { Server as HTTP } from 'node:http'
import { randomUUID } from 'node:crypto'
import { Server } from 'socket.io'
import { WebSocketServer, WebSocket } from 'ws'
import { Redis } from 'ioredis'
import type { Ball, Match } from '@prisma/client'
import { db, env, report, HttpError } from './config.js'
import { fixtures, fixtureFor, windowFor, type State, compactScore } from './cricket.js'
import { clientAddress, WindowLimit } from './limits.js'
import { sessionSubject } from './auth.js'

export function snapshot(m: Match) {
  const state = m.state as unknown as State
  return {
    id: m.id,
    name: m.name,
    team1: m.team1,
    team2: m.team2,
    venue: fixtureFor(m.id)?.venue,
    status: m.status,
    seq: m.seq,
    innings: m.currentInnings,
    round: m.round,
    state,
    next: windowFor(state),
  }
}
export function cursor(value: unknown) {
  if (value === undefined || value === null) return 0
  if (!/^\d{1,10}$/.test(String(value)) || Number(value) > 2147483647)
    throw new HttpError(400, 'Invalid sequence.')
  return Number(value)
}
type Event = {
  match?: ReturnType<typeof snapshot>
  type: string
  matchId: string
  seq?: number
  [key: string]: unknown
}
export const asBall = (b: Ball, match?: Match): Event => ({
  ...b,
  type: 'ball',
  ...(match ? { match: snapshot(match) } : {}),
})
// All native subscribers share one serialized delivery. The complete batting
// and bowling tables travel in ready, and in the UI's Socket.IO snapshots.
const frames = new WeakMap<Event, string>()
const replayPauseBytes = 512 * 1024
const disconnectBytes = 4 * 1024 * 1024
// Milliseconds after the live write. The first control requests a receipt.
// Get three spaced writes out early on an unacknowledged stream, then back off.
const recoveryTimes = [10, 25, 45, 90, 180, 360]
const liveSlots = 8
function frame(event: Event) {
  const cached = frames.get(event)
  if (cached) return cached
  // First native serialization per gateway. Never replace the persisted creation time.
  const data = event.type === 'ball' ? { ...event, match: undefined, fanoutAt: Date.now() } : event
  const encoded = JSON.stringify(data)
  frames.set(event, encoded)
  return encoded
}

type Peer = {
  matchId: string
  resume?: (head: Match) => Promise<object>
  backlog?: () => number
  last: number
  send: (event: Event) => void
  close: () => void
  pending: Event[] | null
}
// A browser only needs patches for already cached balls. Replayed balls already
// carry their latest commentary. Never publish session information to other peers.
type ResumeOptions = {
  since: number
  pending: number
  chatSince?: number
  history: boolean
  cookie?: string
}
async function browserResume(
  head: Match,
  { since, pending, chatSince, history, cookie }: ResumeOptions,
) {
  const viewer = await sessionSubject(cookie)
  const [summary, commentary, messages, latestPick] = await Promise.all([
    db.summary.findFirst({
      where: { matchId: head.id },
      orderBy: { id: 'desc' },
      select: { round: true, innings: true, highlights: true },
    }),
    pending && pending <= since && since <= head.seq
      ? db.ball.findMany({
          where: { matchId: head.id, round: head.round, ai: true, seq: { gte: pending, lte: since } },
          select: { seq: true, commentary: true },
        })
      : [],
    chatSince === undefined
      ? []
      : db.chatMessage.findMany({
          where: { matchId: head.id, id: { gt: chatSince } },
          include: { user: { select: { id: true, name: true } } },
          orderBy: { id: 'desc' },
          take: 60,
        }),
    viewer && history
      ? db.prediction.findFirst({
          where: { matchId: head.id, userId: viewer },
          orderBy: { id: 'desc' },
          select: { id: true },
        })
      : null,
  ])
  return { summary, commentary, messages, viewer, lastPick: latestPick?.id ?? 0 }
}
type Score = ReturnType<typeof compactScore>
const channel = 'krikbuzz:' + new URL(env.DATABASE_URL).pathname
export class Hub {
  private reading = new Map<string, Promise<Match>>()
  private replayPages = new Map<string, Promise<Event[]>>()
  private peers = new Set<Peer>()
  private source = randomUUID()
  // A different instance or a restart must also invalidate the cached table.
  private rankVersions = new Map(fixtures.map((f) => [f.id, randomUUID()]))
  private scores = new Map<string, Score>()
  private previews = new Map<string, Set<(score: Score) => void>>()
  private pub?: Redis
  private sub?: Redis
  private io: Server
  private raw = new WebSocketServer({ noServer: true, maxPayload: 1024 })
  private heartbeat: NodeJS.Timeout
  private repair: NodeJS.Timeout
  private followup?: NodeJS.Timeout
  private followups = new Map<WebSocket, { token: string; start: number; step: number }>()
  constructor(server: HTTP) {
    const upgrades = new WindowLimit(180)
    const allowed = (req: import('node:http').IncomingMessage) =>
      (!req.headers.origin || req.headers.origin === env.PUBLIC_ORIGIN) &&
      upgrades.allow(clientAddress(req))
    this.io = new Server(server, {
      transports: ['websocket'],
      destroyUpgrade: false,
      serveClient: false,
      maxHttpBufferSize: 2048,
      allowRequest: (req, cb) => cb(null, allowed(req)),
    })
    this.io.on('connection', (socket) => {
      // New clients send the cursor after the transport opens. Support existing query clients.
      const options = { ...socket.handshake.query, ...socket.handshake.auth }
      const { matchId, since, sync, pending, chatSince, history } = options
      if (typeof matchId !== 'string' || !fixtureFor(matchId)) return void socket.disconnect()
      try {
        const last = cursor(since)
        const firstPending = cursor(pending)
        const chatCursor = chatSince === undefined ? undefined : cursor(chatSince)
        const peer = this.attach(
          matchId,
          last,
          (event) => {
            if (socket.request.socket.writableLength > disconnectBytes)
              return void socket.disconnect(true)
            socket.emit('event', event)
          },
          () => socket.disconnect(true),
          () =>
            socket.conn.transport.writable
              ? socket.request.socket.writableLength
              : Math.max(replayPauseBytes + 1, socket.request.socket.writableLength),
          sync === '1'
            ? async (head) => ({
                rankVersion: this.rankVersions.get(matchId),
                ...(await browserResume(head, {
                  since: last,
                  pending: firstPending,
                  chatSince: chatCursor,
                  history: history === '1',
                  cookie:
                    socket.handshake.headers.origin === env.PUBLIC_ORIGIN
                      ? socket.handshake.headers.cookie
                      : undefined,
                })),
              })
            : undefined,
        )
        socket.on('disconnect', () => this.peers.delete(peer))
      } catch {
        socket.disconnect()
      }
    })
    const alive = new WeakSet<WebSocket>()
    let nextSlot = 0
    server.on('upgrade', (req, socket, head) => {
      try {
        const url = new URL(req.url!, 'http://localhost')
        if (url.pathname === '/socket.io/') return
        const matchId = url.searchParams.get('matchId')
        if (url.pathname !== '/ws' || !matchId || !fixtureFor(matchId) || !allowed(req))
          return socket.destroy()
        const since = cursor(url.searchParams.get('since'))
        this.raw.handleUpgrade(req, socket, head, (ws) => {
          alive.add(ws)
          ws.on('pong', (data) => {
            alive.add(ws)
            const pending = this.followups.get(ws)
            // A heartbeat or delayed Pong for the previous ball cannot cancel this one.
            if (pending && data.toString() === pending.token) this.followups.delete(ws)
          })
          ws.on('error', () => ws.terminate())
          // Spread writes across individual milliseconds. Rotate the first
          // slot each ball so a connection never inherits a permanent delay.
          const slot = nextSlot++ % liveSlots
          let pending: { event: Event; timer: NodeJS.Timeout } | undefined
          const write = (event: Event) => {
            if (ws.bufferedAmount > disconnectBytes) return ws.terminate()
            if (ws.readyState !== WebSocket.OPEN) return
            ws.send(frame(event))
            if (event.type === 'ball' && event.via) this.afterLiveBall(ws, event.seq!)
          }
          const flush = () => {
            if (!pending) return
            const { event, timer } = pending
            pending = undefined
            clearTimeout(timer)
            write(event)
          }
          const peer = this.attach(
            matchId,
            since,
            (event) => {
              // One pending write at most. Nothing can overtake it, including
              // an immediate standings update or a second manual delivery.
              flush()
              const delay =
                event.type === 'ball' && event.via && this.raw.clients.size >= liveSlots
                  ? (slot + event.seq!) % liveSlots
                  : 0
              if (delay) pending = { event, timer: setTimeout(flush, delay) }
              else write(event)
            },
            () => ws.terminate(),
            () => ws.bufferedAmount,
          )
          ws.on('close', () => {
            if (pending) clearTimeout(pending.timer)
            this.followups.delete(ws)
            this.peers.delete(peer)
          })
        })
      } catch {
        socket.destroy()
      }
    })
    this.heartbeat = setInterval(() => {
      for (const ws of this.raw.clients) {
        if (!alive.delete(ws)) ws.terminate()
        else ws.ping()
      }
    }, 25000)
    // A lost publication (Redis outage or a crashed writer) is recoverable from Postgres.
    this.repair = setInterval(() => this.checkHead().catch(report), 450)
  }
  // A matching Pong means the peer's WebSocket stack has read past the ball.
  // Until then, spaced writes help TCP detect a lost tail on an idle stream.
  // Never delay a ball, replay JSON or wait for a client to reply.
  private afterLiveBall(ws: WebSocket, seq: number) {
    this.followups.set(ws, { token: String(seq), start: performance.now(), step: 0 })
    if (this.followup) return
    this.followup = setInterval(() => {
      const now = performance.now()
      for (const [socket, pending] of this.followups) {
        const age = now - pending.start
        if (socket.readyState !== WebSocket.OPEN || socket.bufferedAmount || age > 550) {
          this.followups.delete(socket)
          continue
        }
        if (age < recoveryTimes[pending.step]) continue
        if (pending.step === 0) socket.ping(pending.token)
        else socket.pong()
        if (++pending.step === recoveryTimes.length) this.followups.delete(socket)
      }
      if (!this.followups.size) {
        clearInterval(this.followup)
        this.followup = undefined
      }
    }, 5)
  }
  async connect() {
    for (const row of await db.match.findMany({ where: { id: { in: fixtures.map((f) => f.id) } } })) {
      this.scores.set(row.id, compactScore(snapshot(row)))
    }
    if (!env.REDIS_URL) return
    const options = { family: 0, maxRetriesPerRequest: 1, enableOfflineQueue: false, lazyConnect: true }
    this.pub = new Redis(env.REDIS_URL, options)
    this.sub = this.pub.duplicate()
    this.sub.on('close', () => {
      for (const f of fixtures) this.rankVersions.set(f.id, randomUUID())
    })
    for (const c of [this.pub, this.sub]) c.on('error', report)
    this.sub.on('message', (_, data) => {
      try {
        const { source, event } = JSON.parse(data)
        if (source !== this.source) this.local(event, 'redis')
      } catch (err) {
        report(err)
      }
    })
    await Promise.all([this.pub.connect(), this.sub.connect()])
    await this.sub.subscribe(channel)
  }
  currentScore(id: string) {
    return this.scores.get(id)
  }
  // Stream the latest ordered totals while the UI starts.
  preview(id: string, send: (score: Score) => void) {
    const listeners = this.previews.get(id) ?? new Set()
    this.previews.set(id, listeners)
    listeners.add(send)
    const current = this.scores.get(id)
    if (current) send(current)
    return () => {
      listeners.delete(send)
      if (!listeners.size) this.previews.delete(id)
    }
  }
  private attach(
    matchId: string,
    last: number,
    send: Peer['send'],
    close: Peer['close'],
    backlog?: () => number,
    resume?: Peer['resume'],
  ) {
    const peer: Peer = { matchId, last, send, close, backlog, pending: [], resume }
    this.peers.add(peer)
    this.replay(peer).catch((err) => {
      report(err)
      close()
    })
    return peer
  }
  // Coalesce identical in-flight ranges only. The next request must see any
  // commentary edits. Never share a viewer's sync data, queue or cursor.
  private replayPage(matchId: string, after: number, head: number) {
    const through = Math.min(head, after + 250)
    const key = JSON.stringify([matchId, after, through])
    const reading = this.replayPages.get(key)
    if (reading) return reading
    const page = db.ball
      .findMany({
        where: { matchId, seq: { gt: after, lte: through } },
        orderBy: { seq: 'asc' },
        take: 250,
      })
      .then((rows) => rows.map((row) => asBall(row)))
      .finally(() => this.replayPages.delete(key))
    this.replayPages.set(key, page)
    return page
  }
  private async replay(p: Peer) {
    // Peers are queued before this read. Share only concurrent reads, never
    // a stale snapshot from a completed handshake.
    let read = this.reading.get(p.matchId)
    if (!read) {
      read = db.match.findUniqueOrThrow({ where: { id: p.matchId } }).finally(() => {
        if (this.reading.get(p.matchId) === read) this.reading.delete(p.matchId)
      })
      this.reading.set(p.matchId, read)
    }
    const head = await read
    if (p.last > head.seq) {
      p.send({ type: 'reset', matchId: p.matchId })
      p.last = 0
    }
    while (p.last < head.seq && this.peers.has(p)) {
      // A paused peer never reaches the send-side limit check. Enforce the
      // same ceiling before reading each page and while waiting for drain.
      const deadline = Date.now() + 15000
      while (this.peers.has(p) && p.backlog) {
        const bytes = p.backlog()
        if (bytes > disconnectBytes || Date.now() > deadline) return p.close()
        if (bytes <= replayPauseBytes) break
        await wait(20)
      }
      if (!this.peers.has(p)) return
      const page = await this.replayPage(p.matchId, p.last, head.seq)
      if (!this.peers.has(p)) return
      if (!page.length) throw Error('Missing sequence')
      for (const [i, row] of page.entries()) {
        // Let timers and Redis notifications run during a reconnect burst.
        if (i && i % 32 === 0) {
          await yieldToLive()
          if (!this.peers.has(p)) return
        }
        if (row.seq !== p.last + 1) throw Error('Non-contiguous replay')
        p.send(row)
        p.last = row.seq
      }
    }
    if (!this.peers.has(p)) return
    const sync = await p.resume?.(head)
    p.resume = undefined
    if (!this.peers.has(p)) return
    p.send({
      type: 'ready',
      matchId: p.matchId,
      match: snapshot(head),
      sync,
      gateway: this.source.slice(0, 8),
      pubsub: this.sub?.status === 'ready' && this.pub?.status === 'ready',
    })
    const queued = p.pending!
    p.pending = null
    for (const event of queued) this.dispatch(p, event)
  }
  private dispatch(p: Peer, event: Event) {
    if (p.pending) {
      if (p.pending.length > 1000) return p.close()
      p.pending.push(event)
      return
    }
    if (event.type === 'ball') {
      if (event.seq! <= p.last) return
      if (event.seq !== p.last + 1) {
        p.pending = [event]
        this.replay(p).catch((err) => {
          report(err)
          p.close()
        })
        return
      }
      p.last = event.seq
    }
    p.send(event)
  }
  private local(event: Event, via: 'writer' | 'redis' | 'repair' = 'writer') {
    if (!fixtureFor(event.matchId)) return
    // A peer attaching after this event cannot receive it from the pending queue.
    if (event.type === 'ball') {
      this.reading.delete(event.matchId)
      event = { ...event, via }
    }
    if (event.type === 'standings') {
      const rankVersion = randomUUID()
      this.rankVersions.set(event.matchId, rankVersion)
      event = { ...event, rankVersion }
    }
    if (
      event.type === 'ball' &&
      event.match &&
      event.match.seq > (this.scores.get(event.matchId)?.seq ?? -1)
    ) {
      const score = compactScore(event.match)
      this.scores.set(score.id, score)
      for (const send of this.previews.get(score.id) ?? []) send(score)
    }
    for (const peer of this.peers) if (peer.matchId === event.matchId) this.dispatch(peer, event)
  }
  private async checkHead() {
    if (!this.peers.size && !this.previews.size) return
    const heads = await db.match.findMany({
      select: { id: true, seq: true },
      where: { id: { in: fixtures.map((f) => f.id) } },
    })
    for (const { id, seq } of heads) {
      if (
        !seq ||
        (this.scores.get(id)?.seq === seq &&
          ![...this.peers].some((p) => p.matchId === id && !p.pending && p.last < seq))
      )
        continue
      const head = await db.match.findUniqueOrThrow({ where: { id } })
      const ball = await db.ball.findUniqueOrThrow({
        where: { matchId_seq: { matchId: id, seq: head.seq } },
      })
      this.local(asBall(ball, head), 'repair')
    }
  }
  publish(event: Event) {
    // Start the cross-replica write before iterating local clients.
    this.pub?.publish(channel, JSON.stringify({ event, source: this.source })).catch(report)
    this.local(event)
  }
  async close() {
    clearInterval(this.followup)
    this.followups.clear()
    clearInterval(this.heartbeat)
    clearInterval(this.repair)
    this.pub?.disconnect()
    this.sub?.disconnect()
    for (const peer of this.peers) peer.close()
    this.raw.close()
    await this.io.close()
  }
}
