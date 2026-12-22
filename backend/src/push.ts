import { setVapidDetails, sendNotification, generateRequestDetails } from 'web-push'
import { fixtureFor } from './cricket.js'
import { z } from 'zod'
import { db, HttpError, report } from './config.js'
import type { Ball } from '@prisma/client'
const { VAPID_PRIVATE_KEY, VAPID_PUBLIC_KEY, VAPID_SUBJECT } = process.env
export const publicKey = VAPID_PRIVATE_KEY && VAPID_PUBLIC_KEY && VAPID_SUBJECT ? VAPID_PUBLIC_KEY : null
if (publicKey) setVapidDetails(VAPID_SUBJECT!, publicKey, VAPID_PRIVATE_KEY!)

// Accept only HTTPS browser push services. Never make arbitrary requests to a supplied URL.
const endpoint = z
  .string()
  .url()
  .max(1800)
  .refine((value) => {
    if (!URL.canParse(value)) return false
    const u = new URL(value)
    return (
      value.startsWith('https://') &&
      !u.username &&
      !u.password &&
      !u.port &&
      !u.hash &&
      u.href === value &&
      ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com'].includes(
        u.hostname,
      ) &&
      u.pathname.length > 1
    )
  })
const subscription = z.object({
  endpoint,
  keys: z.object({
    p256dh: z.string().regex(/^[a-zA-Z0-9_-]{87}$/),
    auth: z.string().regex(/^[a-zA-Z0-9_-]{22}$/),
  }),
})
export async function subscribe(userId: string, input: unknown, matchId: string) {
  if (!publicKey) throw new HttpError(503, 'Background alerts are unavailable.')
  const data = subscription.parse(input)
  try {
    generateRequestDetails(data, 'check')
  } catch {
    throw new HttpError(400, 'Invalid subscription.')
  }
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`
    const where = { endpoint: data.endpoint }
    await tx.$queryRaw`SELECT id FROM "PushSubscription" WHERE endpoint=${data.endpoint} FOR UPDATE`
    const device = await tx.pushSubscription.findUnique({ where })
    // Only a browser with both original keys can claim a legacy subscription.
    if (device) {
      if (
        (device.userId && device.userId !== userId) ||
        device.auth !== data.keys.auth ||
        device.p256dh !== data.keys.p256dh
      )
        throw new HttpError(409, 'Subscription already registered.')
      if (device.userId) {
        if (!device.matchIds.includes(matchId))
          await tx.pushSubscription.update({ where, data: { matchIds: { push: matchId } } })
        return
      }
    }
    if ((await tx.pushSubscription.count({ where: { userId } })) >= 5)
      throw new HttpError(429, 'Remove an existing device before enabling more alerts.')
    if (device) {
      const bound = await tx.pushSubscription.updateMany({
        where: { id: device.id, userId: null },
        data: { userId, matchIds: [...new Set([...device.matchIds, matchId])] },
      })
      if (!bound.count) throw new HttpError(409, 'Subscription changed. Try again.')
    } else
      await tx.pushSubscription.create({ data: { ...where, userId, matchIds: [matchId], ...data.keys } })
  })
}
export async function unsubscribe(input: unknown, matchId: string) {
  const { endpoint, keys } = subscription.parse(input)
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "PushSubscription" WHERE endpoint=${endpoint} FOR UPDATE`
    const device = await tx.pushSubscription.findFirst({ where: { endpoint, ...keys } })
    if (!device) return 0
    const matchIds = device.matchIds.filter((id) => id !== matchId)
    if (matchIds.length) await tx.pushSubscription.update({ where: { endpoint }, data: { matchIds } })
    else await tx.pushSubscription.delete({ where: { endpoint } })
    return matchIds.length
  })
}
export async function notifyWicket(
  ball: Pick<Ball, 'batter' | 'commentary' | 'seq' | 'matchId'>,
  send = sendNotification,
) {
  if (!publicKey) return
  let after = 0
  const payload = JSON.stringify({
    title:
      fixtureFor(ball.matchId)
        ?.sides.map((t) => t.code)
        .join(' v ') +
      ' · Wicket! ' +
      ball.batter,
    matchId: ball.matchId,
    body: ball.commentary,
    tag: ball.matchId + '-ball-' + ball.seq,
  })
  for (;;) {
    const batch = await db.pushSubscription.findMany({
      where: { id: { gt: after }, matchIds: { has: ball.matchId } },
      take: 20,
      orderBy: { id: 'asc' },
    })
    if (!batch.length) return
    await Promise.all(
      batch.map(async ({ endpoint, id, auth, p256dh }) => {
        try {
          await send({ endpoint, keys: { auth, p256dh } }, payload, {
            TTL: 45,
            timeout: 3500,
          })
        } catch (e) {
          if ([404, 410].includes((e as { statusCode: number }).statusCode))
            await db.pushSubscription.deleteMany({ where: { id } })
          else report(e)
        }
      }),
    )
    after = batch.at(-1)!.id
  }
}
