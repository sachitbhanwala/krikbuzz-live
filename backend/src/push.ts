import { setVapidDetails, sendNotification, generateRequestDetails } from 'web-push'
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
    const u = new URL(value)
    return (
      value.startsWith('https://') &&
      !u.username &&
      !u.password &&
      !u.port &&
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
export async function subscribe(input: unknown) {
  if (!publicKey) throw new HttpError(503, 'Background alerts are unavailable.')
  const data = subscription.parse(input)
  try {
    generateRequestDetails(data, 'check')
  } catch {
    throw new HttpError(400, 'Invalid subscription.')
  }
  await db.pushSubscription.upsert({
    where: { endpoint: data.endpoint },
    update: { ...data.keys },
    create: { endpoint: data.endpoint, ...data.keys },
  })
}
export async function unsubscribe(input: unknown) {
  const { endpoint, keys } = subscription.parse(input)
  await db.pushSubscription.deleteMany({ where: { endpoint, auth: keys.auth } })
}
export async function notifyWicket(ball: Ball) {
  if (!publicKey) return
  let after = 0
  const payload = JSON.stringify({
    title: 'Wicket! ' + ball.batter,
    body: ball.commentary,
    tag: 'ball-' + ball.seq,
  })
  for (;;) {
    const batch = await db.pushSubscription.findMany({
      where: { id: { gt: after } },
      take: 20,
      orderBy: { id: 'asc' },
    })
    if (!batch.length) return
    await Promise.all(
      batch.map(async ({ endpoint, id, auth, p256dh }) => {
        try {
          await sendNotification({ endpoint, keys: { auth, p256dh } }, payload, {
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
