import type { Language } from './questions.js'
import { WindowLimit } from './limits.js'
import { notifyWicket } from './push.js'
import { Prisma, type Match, type Ball } from '@prisma/client'
import { db, env, HttpError, report } from './config.js'
import {
  fixtures,
  fixtureFor,
  initial,
  windowFor,
  deliver,
  points,
  buckets,
  type State,
  type Outcome,
} from './cricket.js'
import { asBall, Hub, snapshot } from './hub.js'
import { highlights, answer, facts, abusive } from './ai.js'
import { broadcast, deliveryCall, line } from './broadcast.js'

const userSelect = { id: true, name: true }
const include = { user: { select: userSelect } }
export async function bootstrap() {
  for (const f of fixtures) {
    const [home, away] = f.sides
    await db.match.upsert({
      where: { id: f.id },
      update: { status: 'live' },
      create: { id: f.id, name: f.name, team1: home.name, team2: away.name, state: initial(1, f) },
    })
  }
}
async function readMatch(tx: Prisma.TransactionClient, matchId: string, lock: boolean) {
  // For locked reads sample database time after acquiring the row lock.
  const [match] = await tx.$queryRaw<(Match & { now: Date })[]>`
    WITH locked AS MATERIALIZED (SELECT * FROM "Match" WHERE id = ${matchId} ${lock ? Prisma.sql`FOR UPDATE` : Prisma.empty})
    SELECT locked.*, clock_timestamp() AS now FROM locked`
  if (!match) throw new HttpError(404, 'Match not found.')
  return { match, state: match.state as unknown as State }
}
export async function tick(hub: Hub, manual = false, forced?: Outcome, matchId = 'demo') {
  return (await runTick(hub, manual, forced, matchId)).event
}
// Only sample an outstanding slow save, from a different connection. Never wait
// for diagnostics on the delivery path or log query text or parameter values.
async function sampleWriter(seq: number) {
  const rows = await db.$queryRaw<{ kind: string | null; wait: string | null }[]>`
    SELECT wait_event_type AS kind, wait_event AS wait FROM pg_stat_activity
    WHERE datname = current_database() AND pid <> pg_backend_pid()
      AND state = 'active' AND query LIKE '%/* krikbuzz:save */%'`
  console.warn('Writer sample', JSON.stringify({ seq, rows }))
}
async function runTick(hub: Hub, manual: boolean, forced: Outcome | undefined, matchId: string) {
  const fixture = fixtureFor(matchId)
  if (!fixture) throw new HttpError(404, 'Match not found.')
  const begin = performance.now()
  const advance = async (tx: Prisma.TransactionClient) => {
    const { state: prev, match } = await readMatch(tx, matchId, manual)
    const { now } = match
    // Compare timestamps only on the database clock.
    const started = performance.now()
    const elapsed = now.getTime() - match.lastAt.getTime()
    if (!manual && match.seq && elapsed < fixture.interval)
      return { nextAt: started + fixture.interval - Math.max(0, elapsed) }
    const { state, delivery, overTotal, settle } = deliver(prev, forced)
    const { round, innings, over } = delivery
    const seq = match.seq + 1
    const guided = broadcast.render(delivery)
    const text = guided ?? line(delivery)
    // Ordinary automatic ticks use one conditional statement and implicit commit.
    // An outdated replica returns zero rows and cannot insert or publish a ball.
    const settlements = settle
      ? Prisma.sql`
      , scored AS (
        UPDATE "Prediction" SET actual = ${overTotal}, points = CASE bucket
          ${Prisma.join(
            buckets.map((bucket) => Prisma.sql`WHEN ${bucket} THEN ${points(bucket, overTotal)}::int`),
            ' ',
          )}
        END WHERE "matchId" = ${matchId} AND round = ${round} AND innings = ${innings}
          AND "over" = ${over} AND points IS NULL AND NOT void RETURNING id
      )`
      : Prisma.empty
    const finished = state.current.finished
    const voids = finished
      ? Prisma.sql`
      , cancelled AS (
        UPDATE "Prediction" SET void = true WHERE "matchId" = ${matchId}
          AND round = ${round} AND innings = ${innings} AND "over" > ${over}
          AND points IS NULL AND NOT void RETURNING id
      )`
      : Prisma.empty
    // A standby must not queue behind the leader or a pick. Manual and
    // settlement writes already own the row in their transaction.
    const automatic = !manual && !settle && !finished
    const candidate = automatic
      ? Prisma.sql`(SELECT id FROM "Match" WHERE id = ${matchId} AND seq = ${match.seq} FOR UPDATE SKIP LOCKED)`
      : Prisma.sql`${matchId}`
    const statement = Prisma.sql`
      /* krikbuzz:save */ WITH advanced AS (
        UPDATE "Match" SET seq = ${seq}, state = ${JSON.stringify(state)}::jsonb,
          "lastAt" = (${now}::timestamptz AT TIME ZONE 'UTC'), "currentInnings" = ${innings}, round = ${round}
        WHERE id = ${candidate} AND seq = ${match.seq} RETURNING id, seq, round, "currentInnings", "lastAt"
      ), saved AS (
        INSERT INTO "Ball" ("matchId",seq,round,innings,"createdAt","over",ball,batter,bowler,
          runs,extras,"extraType",legal,"totalRuns",wicket,score,wickets,"legalBalls","runRate",commentary,ai)
        SELECT id, seq, round, "currentInnings", "lastAt", ${over}, ${delivery.ball}, ${delivery.batter},
          ${delivery.bowler}, ${delivery.runs}, ${delivery.extras}, ${delivery.extraType}, ${delivery.legal},
          ${delivery.totalRuns}, ${delivery.wicket}, ${delivery.score}, ${delivery.wickets}, ${delivery.legalBalls},
          ${delivery.runRate}, ${text}, true
        FROM advanced RETURNING *
      ) ${settlements} ${voids}
      SELECT saved.*, (EXTRACT(EPOCH FROM clock_timestamp() - statement_timestamp()) * 1000)::int AS "sqlMs", (
        ${settle ? Prisma.sql`EXISTS(SELECT 1 FROM scored)` : Prisma.sql`false`}
        OR ${finished ? Prisma.sql`EXISTS(SELECT 1 FROM cancelled)` : Prisma.sql`false`}
      ) AS changed FROM saved`
    const save = (client: Prisma.TransactionClient) =>
      client.$queryRaw<(Ball & { changed: boolean; sqlMs: number })[]>(statement)
    const writing = performance.now()
    // Settlement needs a fresh snapshot after any concurrent pick commits.
    // Recheck the cursor under lock before running either prediction CTE.
    const timer = setTimeout(() => void sampleWriter(seq).catch(report), 120)
    const [result] = await (
      !manual && (settle || finished)
        ? db.$transaction(async (writer) => {
            const [current] = await writer.$queryRaw<{ seq: number }[]>`
            SELECT seq FROM "Match" WHERE id = ${matchId} FOR UPDATE SKIP LOCKED`
            if (current?.seq !== match.seq) return []
            return save(writer)
          })
        : save(tx)
    ).finally(() => clearTimeout(timer))
    if (!result) return { nextAt: performance.now() }
    const { changed: standingsChanged, sqlMs, ...ball } = result
    const updated = { ...match, seq, state, lastAt: now, currentInnings: innings, round }
    return {
      ball,
      updated,
      delivery,
      state,
      standingsChanged,
      sqlMs,
      overTotal,
      guided: guided !== null,
      started,
      writing,
      nextAt: started + fixture.interval,
    }
  }
  const committed = manual ? await db.$transaction(advance) : await advance(db)
  if (!committed.ball) return { nextAt: committed.nextAt, event: undefined }
  const { ball, updated, delivery, state, standingsChanged, overTotal } = committed
  const event = asBall(ball, updated)
  event.commentarySource = committed.guided ? 'neural+gemini' : 'neural'
  const saved = performance.now()
  event.writeMs = Math.round(saved - committed.writing)
  event.sqlMs = committed.sqlMs
  hub.publish(event)
  if (saved - begin > 120) {
    console.warn(
      'Slow delivery',
      JSON.stringify({
        seq: ball.seq,
        readMs: Math.round(committed.started - begin),
        computeMs: Math.round(committed.writing - committed.started),
        writeMs: event.writeMs,
        sqlMs: event.sqlMs,
        settlement: Boolean(standingsChanged),
      }),
    )
  }
  if (ball.wicket) void notifyWicket(ball).catch(report)
  if (standingsChanged) {
    const { round, innings, over } = delivery
    hub.publish({
      type: 'standings',
      matchId,
      settled: { round, innings, over, actual: overTotal, finished: state.current.finished },
    })
  }
  // Publish the score first. Persist any later call for ordered replay.
  void broadcast
    .ready()
    .then(async () => {
      if (committed.guided && env.GEMINI_COMMENTARY === 'cached') return
      const individual = env.GEMINI_COMMENTARY === 'delivery' ? await deliveryCall(delivery) : null
      const text = individual ?? broadcast.render(delivery)
      if (!text) return
      await db.ball.update({ where: { id: ball.id }, data: { commentary: text, ai: true } })
      hub.publish({ type: 'commentary', matchId, seq: ball.seq, commentary: text })
    })
    .catch(report)
  if (state.current.finished)
    void highlights(state.current)
      .then(async (lines) => {
        const summary = await db.summary.create({
          data: { matchId, innings: state.innings, round: state.round, highlights: lines },
        })
        hub.publish({ type: 'summary', matchId, summary })
      })
      .catch(report)
  return { nextAt: committed.nextAt, event }
}
export function simulate(hub: Hub) {
  // Let the last writer lead. A standby checks shortly after each deadline.
  let stopped = false
  const timers = new Map<string, NodeJS.Timeout>()
  for (const [index, { id }] of fixtures.entries()) {
    const check = async () => {
      let delay = 250
      try {
        const { nextAt, event } = await runTick(hub, false, undefined, id)
        delay = Math.max(10, Math.ceil(nextAt - performance.now())) + (event ? 0 : 100)
      } catch (error) {
        report(error)
      }
      if (!stopped) timers.set(id, setTimeout(check, delay))
    }
    timers.set(id, setTimeout(check, index * 150))
  }
  return () => {
    stopped = true
    for (const timer of timers.values()) clearTimeout(timer)
  }
}
export async function matches() {
  const rows = await db.match.findMany({ where: { id: { in: fixtures.map((f) => f.id) } } })
  return fixtures.map((f) => snapshot(rows.find((row) => row.id === f.id)!))
}
export async function centre(matchId: string) {
  const where = { id: matchId }
  return db.$transaction(
    async (tx) => {
      const match = await tx.match.findUniqueOrThrow({ where })
      const balls = await tx.ball.findMany({
        where: { matchId, round: match.round },
        orderBy: { seq: 'asc' },
      })
      const summary = await tx.summary.findFirst({ where: { matchId }, orderBy: { id: 'desc' } })
      return { match: snapshot(match), balls, summary }
    },
    { isolationLevel: 'RepeatableRead' },
  )
}
export async function predict(
  matchId: string,
  userId: string,
  input: { round?: number; innings: number; over: number; bucket: string },
) {
  return db.$transaction(async (tx) => {
    const { state } = await readMatch(tx, matchId, true)
    const next = windowFor(state)
    if (
      input.over !== next.over ||
      input.innings !== next.innings ||
      (input.round !== undefined && input.round !== next.round)
    )
      throw new HttpError(409, 'That over is locked. Pick the new over.')
    // Pending picks affect the board only when a fan joins it for the first time.
    const existing = await tx.prediction.findFirst({
      where: { matchId, userId, void: false },
      select: { id: true },
    })
    const pick = await tx.prediction.create({ data: { userId, matchId, ...next, bucket: input.bucket } })
    return { pick, joined: !existing }
  })
}
export function history(matchId: string, userId: string) {
  return db.prediction.findMany({ where: { userId, matchId }, orderBy: { id: 'desc' }, take: 50 })
}
export async function board(matchId: string) {
  return db.$queryRaw`SELECT u.id AS "userId", u.name, COALESCE(SUM(p.points),0)::int AS points,
  COUNT(*) FILTER(WHERE p.points=10)::int AS correct, COUNT(p.points)::int AS total,
  COALESCE(ROUND(100.0 * COUNT(*) FILTER(WHERE p.points=10) / NULLIF(COUNT(p.points),0)),0)::int AS accuracy,
  (ROW_NUMBER() OVER (ORDER BY COALESCE(SUM(p.points),0) DESC, COUNT(*) FILTER(WHERE p.points=10) DESC, u.id))::int AS rank
  FROM "Prediction" p JOIN "User" u ON p."userId"=u.id
  WHERE p."matchId"=${matchId} AND NOT p.void GROUP BY u.id ORDER BY rank`
}
export async function messages(matchId: string) {
  return (
    await db.chatMessage.findMany({ where: { matchId }, include, orderBy: { id: 'desc' }, take: 60 })
  ).reverse()
}
const moderationAttempts = new WindowLimit(10, 10000)
export async function post(hub: Hub, matchId: string, userId: string, text: string) {
  // Limit attempts (including blocked messages) before any provider work.
  // Still enforce the exact delivery limit under the user lock after moderation.
  if (!moderationAttempts.allow(userId)) throw new HttpError(429, 'Try again shortly.')
  const [quota] = await db.$queryRaw<{ full: boolean }[]>`
    SELECT EXISTS(SELECT 1 FROM "ChatMessage"
      WHERE "userId" = ${userId} AND "createdAt" > (NOW() AT TIME ZONE 'UTC') - INTERVAL '10 seconds'
      OFFSET 4) AS full`
  if (quota.full) throw new HttpError(429, 'Five messages in ten seconds. Try again shortly.')
  if (await abusive(text))
    throw new HttpError(422, 'That message was blocked. Keep the chat respectful.')
  const message = await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`
    const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`
    const count = await tx.chatMessage.count({
      where: { userId, createdAt: { gt: new Date(now.getTime() - 10000) } },
    })
    if (count >= 5) throw new HttpError(429, 'Five messages in ten seconds. Try again shortly.')
    return tx.chatMessage.create({ data: { userId, matchId, text, createdAt: now }, include })
  })
  hub.publish({ type: 'chat', matchId, message })
  return message
}
export async function ask(matchId: string, question: string, language?: Language) {
  const where = { id: matchId }
  const match = await db.match.findUniqueOrThrow({ where })
  const state = match.state as unknown as State
  const last = await db.ball.findUnique({ where: { matchId_seq: { matchId, seq: match.seq } } })
  const over = Math.floor(state.current.legalBalls / 6)
  const previous = over
    ? await db.ball.aggregate({
        where: {
          matchId,
          round: match.round,
          innings: match.currentInnings,
          over,
          seq: { lte: match.seq },
        },
        _sum: { totalRuns: true },
      })
    : null
  return {
    answer: await answer(
      question,
      facts(state, last ?? undefined, previous?._sum.totalRuns ?? null),
      language,
    ),
  }
}
