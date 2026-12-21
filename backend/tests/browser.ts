import { chromium } from 'playwright-core'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
const url = process.env.TEST_DATABASE_URL
if (!url || !new URL(url).pathname.endsWith('_test') || url === process.env.DATABASE_URL)
  throw Error('Set a separate *_test database')
process.env.DATABASE_URL = url
process.env.GEMINI_API_KEY = ''
const port = Number(process.env.BROWSER_TEST_PORT || 4489)
const origin = 'http://127.0.0.1:' + port
process.env.PUBLIC_ORIGIN = origin
const { createApp } = await import('../src/app.js')
const { db } = await import('../src/config.js')
const { tick } = await import('../src/match.js')
const { initial } = await import('../src/cricket.js')
const app = await createApp(false)
const match = await db.match.findUniqueOrThrow({ where: { id: 'demo' } })
const round = match.round + 1
await db.match.update({
  where: { id: 'demo' },
  data: { round, state: initial(round), currentInnings: 1 },
})
await app.listen(port)
const browser = await chromium.launch({
  channel: process.env.CHROME_CHANNEL || 'chrome',
  headless: true,
})
try {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  })
  const page = await context.newPage()
  const gets = new Map<string, number>()
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (request.method() !== 'GET' || !path.startsWith('/api/')) return
    const key = path.split('/').at(-1)!
    gets.set(key, (gets.get(key) ?? 0) + 1)
  })
  const count = (key: string) => gets.get(key) ?? 0
  const errors: string[] = []
  page.on('pageerror', (err) => errors.push(err.message))
  page.setDefaultTimeout(6500)
  const button = (name: string) => page.getByRole('button', { name, exact: true }).first()
  await page.goto(origin)
  await page.locator('.live:not(.paused)').waitFor()
  await page.evaluate(() => document.fonts.ready)
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true))
  await wait(300)
  const snap = async (name: string) => {
    if (process.env.SNAPSHOTS)
      await page.screenshot({ path: process.env.SNAPSHOTS + '/' + name + '.png' })
  }
  await snap('mobile2')
  assert.equal(count('demo'), 1)
  assert.equal(count('me'), 1)
  assert.equal(count('chat'), 1)
  assert.equal(count('leaderboard'), 0)
  await button('Sign in').click()
  await button('Create account').click()
  const name = 'Asha ' + randomUUID().slice(0, 4)
  const email = randomUUID() + '@example.test'
  const password = randomUUID()
  await page.getByLabel('Display name').fill(name)
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await page.locator('.account .primary').click()
  await button('Profile').waitFor()
  await page.locator('.narrowOnly .choices button').nth(1).click()
  await page.locator('.narrowOnly .primary').click()
  await page.getByText('Prediction locked').first().waitFor()
  assert.equal(count('leaderboard'), 0, 'Home should not load ranks after a pick')
  await button('Ranks').click()
  await page.locator('.self').getByText(name, { exact: false }).waitFor()
  await wait(400)
  assert.equal(count('leaderboard'), 1, 'first view only')
  for (let i = 0; i < 6; i++) await tick(app.hub, true, 1)
  await page.locator('.self td:last-child').filter({ hasText: /^10$/ }).waitFor()
  await page.locator('.pick').getByText('+10 pts').waitFor()
  assert.equal(count('leaderboard'), 2, 'one refresh for a real score change')
  for (let i = 0; i < 6; i++) await tick(app.hub, true, 1)
  await wait(500)
  await page.locator('nav.bottom').getByText('Home').click()
  await button('Ranks').click()
  await page.locator('.self').waitFor()
  await wait(350)
  assert.equal(count('leaderboard'), 2, 'empty overs and tab changes reuse the board')
  assert.equal(count('predictions'), 1, 'a saved pick and live score need no history reload')
  console.log('Verified leaderboard and prediction GET counts', Object.fromEntries(gets))
  await context.setOffline(true)
  await page.locator('.live.paused').waitFor()
  await context.setOffline(false)
  await page.locator('.live:not(.paused)').waitFor()
  await wait(500)
  assert.equal(count('leaderboard'), 3, 'one recovery fetch when reconnecting on Ranks')
  await button('Chat').click()
  const input = page.getByLabel('Chat message')
  await input.fill('You are stupid')
  await button('Send message').click()
  await page.getByText(/was blocked/).waitFor()
  const text = 'Great over! ' + name
  await input.fill(text)
  await button('Send message').click()
  await page.getByText(text, { exact: true }).waitFor()
  await button('Ask').click()
  await button('Who is the top scorer?').click()
  await page.locator('.thread>div>div').waitFor()
  console.log('Answer:', await page.locator('.thread').innerText())
  await page.keyboard.press('Escape')
  await page.locator('nav.bottom').getByText('Home').click()
  for (const t of ['Scorecard', 'Commentary', 'Stats', 'Overview']) {
    await button(t).click()
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
      t + ' overflow',
    )
  }
  await button('Profile').click()
  await button('Sign out').click()
  await button('Sign in').click()
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await page.locator('.account .primary').click()
  await button('Profile').waitFor()
  await page.setViewportSize({ width: 320, height: 640 })
  await wait(300)
  await snap('small')
  await context.setOffline(true)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('.live.paused').waitFor()
  const seq = () =>
    page.evaluate(() => JSON.parse(localStorage.getItem('krikbuzz.score.v1')!).match.seq as number)
  const before = await seq()
  for (let i = 0; i < 4; i++) await tick(app.hub, true, 2)
  await context.setOffline(false)
  await page.locator('.live:not(.paused)').waitFor()
  assert.equal(await seq(), before + 4)
  await button('Profile').waitFor()
  await page.getByText(text, { exact: true }).waitFor()
  assert.equal(count('leaderboard'), 3, 'reconnecting on Home should not refresh ranks')
  await page.setViewportSize({ width: 1366, height: 950 })
  await wait(500)
  await snap('desktop2')
  assert.deepEqual(errors, [])
  console.log(
    'Browser flows passed including signup, login, logout, picks, chat, moderation, Q&A, tabs, offline reload, four-ball recovery.',
  )
} finally {
  await browser.close()
  await app.close()
  await db.$disconnect()
}
