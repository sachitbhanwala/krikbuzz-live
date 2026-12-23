import { PrismaClient } from '@prisma/client'
import { z } from 'zod'

const serviceUrl = z
  .string()
  .url()
  .refine((value) => {
    if (!URL.canParse(value)) return false
    const url = new URL(value)
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    return (
      !url.username &&
      !url.password &&
      !url.hash &&
      !url.search &&
      (url.protocol === 'https:' || (local && url.protocol === 'http:'))
    )
  }, 'Use HTTPS or a loopback HTTP URL without credentials, query or fragment.')

export const env = z
  .object({
    DATABASE_URL: z.string().url(),
    JWT_SECRET: z.string().min(32),
    PUBLIC_ORIGIN: serviceUrl
      .refine((s) => URL.canParse(s) && new URL(s).pathname === '/')
      .transform((s) => new URL(s).origin),
    PORT: z.coerce.number().int().default(4080),
    REDIS_URL: z.string().optional(),
    GEMINI_API_KEY: z.string().optional(),
    GEMINI_COMMENTARY: z.enum(['cached', 'delivery']).default('cached'),
    GEMINI_MODEL: z.string().default('gemini-3.5-flash-lite'),
    GEMINI_REQUESTS_PER_MINUTE: z.coerce.number().int().min(0).max(10000).default(4),
    GEMINI_REQUESTS_PER_DAY: z.coerce.number().int().min(0).max(10000).default(15),
    GEMINI_BASE_URL: serviceUrl.default('https://generativelanguage.googleapis.com/v1beta'),
  })
  .parse({
    ...(process.env.NODE_ENV !== 'production' && { PUBLIC_ORIGIN: 'http://localhost:4080' }),
    ...process.env,
  })
export const db = new PrismaClient()
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message)
  }
}
export function report(error: unknown) {
  console.error(
    new Date().toISOString(),
    error instanceof Error ? error.name : 'Service error',
    (error as { code?: string })?.code ?? '',
  )
}
