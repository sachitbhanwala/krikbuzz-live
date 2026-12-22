import type { IncomingMessage } from 'node:http'
import { isIP } from 'node:net'
import type { RequestHandler } from 'express'
import { HttpError } from './config.js'

// Each instance owns one operation's fixed windows. Entries stay in expiry order.
export class WindowLimit {
  private entries = new Map<string, { count: number; until: number }>()
  constructor(
    private max: number,
    private duration = 60000,
  ) {}

  allow(key: string, now = Date.now()) {
    for (const [id, window] of this.entries) {
      if (window.until > now) break
      this.entries.delete(id)
    }
    let current = this.entries.get(key)
    if (!current) {
      if (this.entries.size >= 10000) return false
      current = { count: 0, until: now + this.duration }
      this.entries.set(key, current)
    }
    return ++current.count <= this.max
  }
}

export function clientAddress(req: IncomingMessage) {
  const edge = req.headers['x-real-ip']
  if (process.env.TRUST_EDGE === '1' && typeof edge === 'string' && isIP(edge)) return edge
  return req.socket.remoteAddress ?? 'unknown'
}

export function ipLimit(max: number): RequestHandler {
  const limit = new WindowLimit(max)
  return (req, _res, next) => {
    if (!limit.allow(clientAddress(req))) throw new HttpError(429, 'Try again in a minute.')
    next()
  }
}
