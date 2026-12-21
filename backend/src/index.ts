import { createApp } from './app.js'
import { db, env, report } from './config.js'
const app = await createApp()
const port = await app.listen(env.PORT, process.env.HOST ?? '127.0.0.1')
console.log(
  'Krikbuzz Live on port',
  port,
  env.GEMINI_API_KEY ? 'Gemini configured' : 'Local commentary and moderation',
)
async function shutdown() {
  await app.close()
  await db.$disconnect()
}
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => shutdown().catch(report))
