import { createHash } from 'node:crypto'
import { ipLimit, WindowLimit } from './limits.js'
import bcrypt from 'bcryptjs'
import jwt from 'jsonwebtoken'
import { z } from 'zod'
import type { Express, Request, Response } from 'express'
import { db, env, HttpError } from './config.js'

const credentials = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z
    .string()
    .min(8)
    .max(72)
    .refine((p) => Buffer.byteLength(p) <= 72, 'Use at most 72 bytes'),
})
const registration = credentials.extend({
  name: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .regex(/^[^<>\p{Cc}]+$/u),
})
const publicUser = { id: true, email: true, name: true, role: true }
const cookie = {
  httpOnly: true,
  secure: env.PUBLIC_ORIGIN.startsWith('https:'),
  sameSite: 'lax' as const,
  path: '/',
}
const dummy = bcrypt.hashSync('invalid-login-placeholder', 11)

async function issue(res: Response, user: { id: string; name: string; email: string; role: string }) {
  const expiresAt = new Date(Date.now() + 7 * 86400000)
  const { id } = await db.session.create({ data: { userId: user.id, expiresAt } })
  const token = jwt.sign({}, env.JWT_SECRET, {
    subject: user.id,
    jwtid: id,
    audience: 'krikbuzz-api',
    expiresIn: '7d',
    issuer: 'krikbuzz',
    algorithm: 'HS256',
  })
  res.cookie('kb', token, { ...cookie, maxAge: 7 * 86400000 }).json({ token, user })
}

function sessionClaims(cookie?: string, header?: string) {
  const token = header
    ? header.match(/^Bearer (\S+)$/i)?.[1]
    : cookie?.match(/(?:^|;\s*)kb=([^;]+)/)?.[1]
  if (!token) return null
  try {
    const payload = jwt.verify(token, env.JWT_SECRET, {
      issuer: 'krikbuzz',
      audience: 'krikbuzz-api',
      algorithms: ['HS256'],
    })
    if (
      typeof payload === 'string' ||
      typeof payload.sub !== 'string' ||
      typeof payload.jti !== 'string' ||
      typeof payload.exp !== 'number'
    )
      return null
    return { id: payload.jti, userId: payload.sub }
  } catch {
    return null
  }
}

async function sessionUser(cookie?: string, header?: string) {
  const claims = sessionClaims(cookie, header)
  if (!claims) return null
  const session = await db.session.findUnique({
    where: { ...claims, expiresAt: { gt: new Date() } },
    select: { user: { select: publicUser } },
  })
  return session?.user ?? null
}

export async function sessionSubject(cookie?: string) {
  return (await sessionUser(cookie))?.id ?? null
}

export async function currentUser(req: Request, admin = false) {
  const user = await sessionUser(req.headers.cookie, req.get('Authorization'))
  if (!user) throw new HttpError(401, 'Please sign in again.')
  if (admin && user.role !== 'admin') throw new HttpError(403, 'Admins only.')
  return user
}

export function auth(app: Express) {
  const accounts = new WindowLimit(10)
  app.post('/api/auth/signup', ipLimit(40), async (req, res) => {
    const { name, email, password } = registration.parse(req.body)
    const user = await db.user.create({
      data: { name, email, passwordHash: await bcrypt.hash(password, 11) },
      select: publicUser,
    })
    res.status(201)
    await issue(res, user)
  })
  app.post('/api/auth/login', ipLimit(40), async (req, res) => {
    const { email, password } = credentials.parse(req.body)
    if (!accounts.allow(createHash('sha256').update(email).digest('hex')))
      throw new HttpError(429, 'Too many sign-in attempts. Try again in a minute.')
    const record = await db.user.findUnique({ where: { email } })
    const valid = await bcrypt.compare(password, record?.passwordHash ?? dummy)
    if (!record || !valid) throw new HttpError(401, 'Check your email and password.')
    const { name, id, role } = record
    await issue(res, { id, name, email, role })
  })
  app.get('/api/auth/me', async (req, res) => {
    res.json({ user: await currentUser(req) })
  })
  app.post('/api/auth/logout', async (req, res) => {
    const header = req.get('Authorization')
    const claims = sessionClaims(req.headers.cookie, header)
    if (claims) await db.session.deleteMany({ where: claims })
    // A bearer client may also have an unrelated browser session.
    if (!header || (claims && sessionClaims(req.headers.cookie)?.id === claims.id))
      res.clearCookie('kb', cookie)
    res.sendStatus(204)
  })
}

export async function createAdmin(input: unknown) {
  const { email, password } = credentials
    .extend({ password: credentials.shape.password.refine((v) => v.length >= 14) })
    .parse(input)
  return db.user.create({
    data: { name: 'Match admin', role: 'admin', email, passwordHash: await bcrypt.hash(password, 12) },
    select: publicUser,
  })
}
