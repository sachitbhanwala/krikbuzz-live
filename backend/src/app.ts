import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import express, { type ErrorRequestHandler } from 'express'
import helmet from 'helmet'
import cors from 'cors'
import { z } from 'zod'
import { Prisma } from '@prisma/client'
import { db, env, HttpError, report } from './config.js'
import { auth, currentUser } from './auth.js'
import { Hub, cursor } from './hub.js'
import { buckets } from './cricket.js'
import { subscribe, unsubscribe, publicKey } from './push.js'
import * as match from './match.js'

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
      contentSecurityPolicy: {
        directives: {
          'script-src': ["'self'", "'unsafe-inline'"],
          'connect-src': ["'self'", 'ws:', 'wss:'],
        },
      },
    }),
  )
  app.use('/api', cors({ origin: env.PUBLIC_ORIGIN, credentials: true }), express.json({ limit: '8kb' }))
  const attempts = new Map<string, { count: number; until: number }>()
  app.use('/api', (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store')
    if (req.method === 'POST') {
      if (req.headers.origin && req.headers.origin !== env.PUBLIC_ORIGIN)
        throw new HttpError(403, 'Origin not allowed.')
      const key = ((process.env.TRUST_EDGE === '1' && req.get('X-Real-IP')) || req.ip || '') + req.path
      const now = Date.now()
      if (attempts.size > 5000) for (const [k, v] of attempts) if (v.until <= now) attempts.delete(k)
      if (
        req.path.startsWith('/auth/') ||
        req.path.endsWith('/ask') ||
        req.path.endsWith('/chat') ||
        req.path.includes('/alerts')
      ) {
        const old = attempts.get(key)
        const v = old && old.until > now ? old : { count: 0, until: now + 60000 }
        attempts.set(key, v)
        if (++v.count > (req.path.endsWith('/chat') ? 180 : 40))
          throw new HttpError(429, 'Try again in a minute.')
      }
    }
    next()
  })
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
  router.get('/balls', async (req, res) => {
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
  router.post('/alerts', async (req, res) => {
    await currentUser(req)
    await subscribe(req.body)
    res.sendStatus(204)
  })
  router.post('/alerts/remove', async (req, res) => {
    await unsubscribe(req.body)
    res.sendStatus(204)
  })
  router.post('/simulate', async (req, res) => {
    await currentUser(req, true)
    res.json(await match.tick(hub, true))
  })
  router.get('/predictions', async (req, res) => {
    res.json(await match.history((await currentUser(req)).id))
  })
  router.post('/predictions', async (req, res) => {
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
  router.post('/chat', async (req, res) => {
    const user = await currentUser(req)
    const { text } = z.object({ text: z.string().trim().min(1).max(280) }).parse(req.body)
    res.status(201).json(await match.post(hub, user.id, text))
  })
  router.post('/ask', async (req, res) => {
    const { question } = z.object({ question: z.string().trim().min(1).max(350) }).parse(req.body)
    res.json(await match.ask(question))
  })
  app.use('/api', () => {
    throw new HttpError(404, 'Match or endpoint not found.')
  })
  app.use(express.static(fileURLToPath(new URL('../../frontend/out/', import.meta.url))))
  app.use(errors)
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
      clearInterval(timer)
      server.closeIdleConnections()
      await hub.close()
    },
  }
}
