import { createServer } from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import express, { type ErrorRequestHandler } from 'express'
import helmet from 'helmet'
import cors from 'cors'
import { z } from 'zod'
import { Prisma } from '@prisma/client'
import { db, env, HttpError, report } from './config.js'
import { ipLimit } from './limits.js'
import { auth, currentUser } from './auth.js'
import { Hub, cursor } from './hub.js'
import { buckets, fixtureFor } from './cricket.js'
import { subscribe, unsubscribe, publicKey } from './push.js'
import * as match from './match.js'

const assets = new URL('../../frontend/out/', import.meta.url)
const hashes = new URL('script-hashes.json', assets)
const indexPath = new URL('index.html', assets)
const index = existsSync(indexPath) ? readFileSync(indexPath, 'utf8') : null
// In Compose, Nginx owns the frontend and API containers have no static assets.
const scripts = existsSync(hashes)
  ? z.array(z.string()).parse(JSON.parse(readFileSync(hashes, 'utf8')))
  : []

const predictions = z.object({
  over: z.number().int().min(1).max(20),
  innings: z.union([z.literal(1), z.literal(2)]),
  round: z.number().int().positive().optional(),
  bucket: z.enum(buckets),
})
const errors: ErrorRequestHandler = (error, _req, res, _next) => {
  if (res.headersSent) return res.end()
  if (error instanceof HttpError) return res.status(error.status).json({ error: error.message })
  if (error instanceof z.ZodError) {
    const issue = error.issues[0]
    return res
      .status(400)
      .json({ error: 'Invalid ' + String(issue.path[0] ?? 'body') + '. ' + issue.message })
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
    return res.status(409).json({ error: 'That entry already exists.' })
  if (error?.type === 'entity.parse.failed' || error?.type === 'entity.too.large')
    return res.status(400).json({ error: 'Invalid request body.' })
  report(error)
  res.status(500).json({ error: 'Something went wrong. Try again shortly.' })
}
export async function createApp(automatic = true) {
  await match.bootstrap()
  const app = express()
  const server = createServer(app)
  const hub = new Hub(server)
  await hub.connect()
  app.disable('x-powered-by')
  app.use(
    helmet({
      frameguard: { action: 'deny' },
      contentSecurityPolicy: {
        directives: {
          'script-src': ["'self'", ...scripts],
          'connect-src': ["'self'", env.PUBLIC_ORIGIN.replace(/^http/, 'ws')],
          'base-uri': ["'none'"],
          'frame-ancestors': ["'none'"],
          'upgrade-insecure-requests': env.PUBLIC_ORIGIN.startsWith('https:') ? [] : null,
        },
      },
    }),
  )
  app.use((_req, res, next) => {
    res.setHeader('Permissions-Policy', 'camera=(), geolocation=(), microphone=(self)')
    next()
  })
  app.use('/api', cors({ origin: env.PUBLIC_ORIGIN, credentials: true }))
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store')
    if (req.method === 'POST') {
      const origin = req.get('Origin')
      const cookieAuth = /(?:^|;\s*)kb=/.test(req.headers.cookie ?? '') && !req.get('Authorization')
      if ((origin && origin !== env.PUBLIC_ORIGIN) || (cookieAuth && !origin))
        throw new HttpError(403, 'Origin not allowed.')
    }
    next()
  })
  app.use('/api', express.json({ limit: '8kb' }))
  app.get('/api/health', async (_req, res) => {
    await db.$queryRaw`SELECT 1`
    res.json({ status: 'ok' })
  })
  auth(app)
  app.get('/api/matches', async (_req, res) => {
    res.json(await match.matches())
  })
  const router = express.Router()
  app.use(
    '/api/matches/:matchId',
    (req, res, next) => {
      const fixture = fixtureFor(req.params.matchId)
      if (!fixture) throw new HttpError(404, 'Match not found.')
      res.locals.matchId = fixture.id
      next()
    },
    router,
  )
  router.get('/', async (_, res) => {
    res.json(await match.centre(res.locals.matchId))
  })
  // Reuse the navigation's HTTP/2 connection for a short public score stream.
  router.get('/preview', ipLimit(180), (req, res) => {
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    })
    const stop = hub.preview(res.locals.matchId, (score) => {
      if (!res.write('data: ' + JSON.stringify(score) + '\n\n')) res.end()
    })
    const timeout = setTimeout(() => res.end(), 10000)
    res.once('close', () => {
      clearTimeout(timeout)
      stop()
    })
  })
  router.get('/balls', ipLimit(60), async (req, res) => {
    let after = cursor(req.query.since)
    const { matchId } = res.locals
    const { seq: head } = await db.match.findUniqueOrThrow({
      where: { id: matchId },
      select: { seq: true },
    })
    res.type('json').write('{"balls":[')
    let separator = ''
    while (after < head && !res.destroyed) {
      const rows = await db.ball.findMany({
        where: { matchId, seq: { gt: after, lte: head } },
        orderBy: { seq: 'asc' },
        take: 500,
      })
      if (!rows.length) break
      const part = JSON.stringify(rows).slice(1, -1)
      if (!res.write(separator + part) && !res.destroyed) {
        await new Promise<void>((resolve) => {
          function done() {
            res.off('close', done)
            res.off('drain', done)
            resolve()
          }
          res.once('close', done)
          res.once('drain', done)
        })
      }
      separator = ','
      after = rows.at(-1)!.seq
    }
    res.end(']}')
  })
  router.get('/alerts', (_, res) => {
    res.json({ publicKey })
  })
  router.post('/alerts', ipLimit(40), async (req, res) => {
    const user = await currentUser(req)
    await subscribe(user.id, req.body, res.locals.matchId)
    res.sendStatus(204)
  })
  router.post('/alerts/remove', ipLimit(40), async (req, res) => {
    const remaining = await unsubscribe(req.body, res.locals.matchId)
    if (remaining) res.json({ remaining })
    else res.sendStatus(204)
  })
  router.post('/simulate', ipLimit(60), async (req, res) => {
    await currentUser(req, true)
    res.json(await match.tick(hub, true, undefined, res.locals.matchId))
  })
  router.get('/predictions', async (req, res) => {
    res.json(await match.history(res.locals.matchId, (await currentUser(req)).id))
  })
  router.post('/predictions', ipLimit(120), async (req, res) => {
    const user = await currentUser(req)
    const { pick, joined } = await match.predict(
      res.locals.matchId,
      user.id,
      predictions.parse(req.body),
    )
    if (joined) hub.publish({ type: 'standings', matchId: res.locals.matchId })
    res.status(201).json(pick)
  })
  router.get('/leaderboard', async (_, res) => {
    res.json(await match.board(res.locals.matchId))
  })
  router.get('/chat', async (_, res) => {
    res.json(await match.messages(res.locals.matchId))
  })
  router.post('/chat', ipLimit(180), async (req, res) => {
    const user = await currentUser(req)
    const { text } = z.object({ text: z.string().trim().min(1).max(280) }).parse(req.body)
    res.status(201).json(await match.post(hub, res.locals.matchId, user.id, text))
  })
  router.post('/ask', ipLimit(40), async (req, res) => {
    const { question, language } = z
      .object({
        question: z.string().trim().min(1).max(350),
        language: z.enum(['en', 'hi', 'hinglish']).optional(),
      })
      .parse(req.body)
    res.json(await match.ask(res.locals.matchId, question, language))
  })
  app.use('/api', () => {
    throw new HttpError(404, 'Match or endpoint not found.')
  })
  // Send the public totals with a fresh navigation. The service worker fetches
  // a static shell for offline use, never a particular fixture's snapshot.
  if (index) {
    app.get('/', (req, res, next) => {
      if (req.get('Sec-Fetch-Mode') !== 'navigate') return next()
      const score = hub.currentScore(fixtureFor(req.query.match)?.id ?? 'demo')
      if (!score) return next()
      const data = encodeURIComponent(JSON.stringify(score))
      res
        .set('Cache-Control', 'no-store')
        .send(
          index.replace(
            '<script id="score-bootstrap"',
            `<script id="score-bootstrap" data-score="${data}"`,
          ),
        )
    })
  }
  app.use(express.static(fileURLToPath(assets)))
  app.use(errors)
  const cleanup = setInterval(() => {
    db.session.deleteMany({ where: { expiresAt: { lte: new Date() } } }).catch(report)
  }, 3600000)
  cleanup.unref()
  const stopSimulation = automatic ? match.simulate(hub) : undefined
  return {
    hub,
    server,
    async listen(port: number, host = '127.0.0.1') {
      server.listen(port, host)
      await once(server, 'listening')
      return (server.address() as { port: number }).port
    },
    async close() {
      clearInterval(cleanup)
      stopSimulation?.()
      server.closeIdleConnections()
      await hub.close()
    },
  }
}
