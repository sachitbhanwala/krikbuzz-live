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

function issue(res: Response, user: { id: string; name: string; email: string; role: string }) {
  const token = jwt.sign({}, env.JWT_SECRET, {
    subject: user.id,
    expiresIn: '7d',
    issuer: 'krikbuzz',
    algorithm: 'HS256',
  })
  res.cookie('kb', token, { ...cookie, maxAge: 7 * 86400000 }).json({ token, user })
}

export function sessionSubject(cookie?: string, header?: string) {
  const token = header
    ? header.match(/^Bearer (\S+)$/i)?.[1]
    : cookie?.match(/(?:^|;\s*)kb=([^;]+)/)?.[1]
  if (!token) return null
  try {
    const payload = jwt.verify(token, env.JWT_SECRET, {
      issuer: 'krikbuzz',
      algorithms: ['HS256'],
    })
    return typeof payload !== 'string' && typeof payload.sub === 'string' ? payload.sub : null
  } catch {
    return null
  }
}

export async function currentUser(req: Request, admin = false) {
  const id = sessionSubject(req.headers.cookie, req.get('Authorization'))
  if (!id) throw new HttpError(401, 'Sign in to continue.')
  const user = await db.user.findUnique({ where: { id }, select: publicUser })
  if (!user) throw new HttpError(401, 'Please sign in again.')
  if (admin && user.role !== 'admin') throw new HttpError(403, 'Admins only.')
  return user
}

export function auth(app: Express) {
  app.post('/api/auth/signup', async (req, res) => {
    const { name, email, password } = registration.parse(req.body)
    const user = await db.user.create({
      data: { name, email, passwordHash: await bcrypt.hash(password, 11) },
      select: publicUser,
    })
    res.status(201)
    issue(res, user)
  })
  app.post('/api/auth/login', async (req, res) => {
    const { email, password } = credentials.parse(req.body)
    const record = await db.user.findUnique({ where: { email } })
    const valid = await bcrypt.compare(password, record?.passwordHash ?? dummy)
    if (!record || !valid) throw new HttpError(401, 'Check your email and password.')
    const { name, id, role } = record
    issue(res, { id, name, email, role })
  })
  app.get('/api/auth/me', async (req, res) => {
    res.json({ user: await currentUser(req) })
  })
  app.post('/api/auth/logout', (_, res) => {
    res.clearCookie('kb', cookie).sendStatus(204)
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
