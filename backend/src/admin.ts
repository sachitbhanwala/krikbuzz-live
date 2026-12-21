import { createAdmin } from './auth.js'
import { db } from './config.js'
try {
  await createAdmin({ email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD })
  console.log('Admin created.')
} catch {
  console.error(
    'Use an unused valid email and a password of 14–72 bytes. Check the database connection.',
  )
  process.exitCode = 1
} finally {
  await db.$disconnect()
}
