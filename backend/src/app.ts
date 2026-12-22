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
import { buckets } from './cricket.js'
import { subscribe, unsubscribe, publicKey } from './push.js'
import * as match from './match.js'

const assets = new URL('../../frontend/out/', import.meta.url)
const hashes = new URL('script-hashes.json', assets)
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
  app.use('/api/matches/demo', router)
  router.get('/', async (_, res) => {
    res.json(await match.centre())
  })
  router.get('/balls', ipLimit(60), async (req, res) => {
    let after = cursor(req.query.since)
    const head = (await match.matches())[0].seq
    res.type('json').write('{"balls":[')
    let separator = ''
    while (after < head && !res.destroyed) {
      const rows = await db.ball.findMany({
        where: { matchId: 'demo', seq: { gt: after, lte: head } },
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
    await subscribe(user.id, req.body)
    res.sendStatus(204)
  })
  router.post('/alerts/remove', ipLimit(40), async (req, res) => {
    await unsubscribe(req.body)
    res.sendStatus(204)
  })
  router.post('/simulate', ipLimit(60), async (req, res) => {
    await currentUser(req, true)
    res.json(await match.tick(hub, true))
  })
  router.get('/predictions', async (req, res) => {
    res.json(await match.history((await currentUser(req)).id))
  })
  router.post('/predictions', ipLimit(120), async (req, res) => {
    const user = await currentUser(req)
    const { pick, joined } = await match.predict(user.id, predictions.parse(req.body))
    if (joined) hub.publish({ type: 'standings', matchId: 'demo' })
    res.status(201).json(pick)
  })
  router.get('/leaderboard', async (_, res) => {
    res.json(await match.board())
  })
  router.get('/chat', async (_, res) => {
    res.json(await match.messages())
  })
  router.post('/chat', ipLimit(180), async (req, res) => {
    const user = await currentUser(req)
    const { text } = z.object({ text: z.string().trim().min(1).max(280) }).parse(req.body)
    res.status(201).json(await match.post(hub, user.id, text))
  })
  router.post('/ask', ipLimit(40), async (req, res) => {
    const { question } = z.object({ question: z.string().trim().min(1).max(350) }).parse(req.body)
    res.json(await match.ask(question))
  })
  app.use('/api', () => {
    throw new HttpError(404, 'Match or endpoint not found.')
  })
  app.use(express.static(fileURLToPath(assets)))
  app.use(errors)
  const cleanup = setInterval(() => {
    db.session.deleteMany({ where: { expiresAt: { lte: new Date() } } }).catch(report)
  }, 3600000)
  cleanup.unref()
  const timer = automatic ? match.simulate(hub) : undefined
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
      clearInterval(timer)
      server.closeIdleConnections()
      await hub.close()
    },
  }
}
