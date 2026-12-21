import { PrismaClient } from '@prisma/client'
import { z } from 'zod'

export const env = z
  .object({
    DATABASE_URL: z.string().url(),
    JWT_SECRET: z.string().min(32),
    PUBLIC_ORIGIN: z.string().url().default('http://localhost:4080'),
    PORT: z.coerce.number().int().default(4080),
    REDIS_URL: z.string().optional(),
    GEMINI_API_KEY: z.string().optional(),
    GEMINI_MODEL: z.string().default('gemini-3.5-flash-lite'),
    GEMINI_BASE_URL: z.string().url().default('https://generativelanguage.googleapis.com/v1beta'),
  })
  .parse(process.env)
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
