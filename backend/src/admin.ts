import { createAdmin } from './auth.js'
import { db } from './config.js'
try {
  await createAdmin({ email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD })
  console.log('Admin created.')
} catch {
  console.error(
    'Use a valid email that is not registered and a password of at least 14 characters and at most 72 UTF-8 bytes. Check the database connection.',
  )
  process.exitCode = 1
} finally {
  await db.$disconnect()
}
