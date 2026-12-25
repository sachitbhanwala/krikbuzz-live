import { chromium } from 'playwright-core'
import { generateVAPIDKeys } from 'web-push'
import { randomUUID, randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
const url = process.env.TEST_DATABASE_URL
if (!url || !new URL(url).pathname.endsWith('_test') || url === process.env.DATABASE_URL)
  throw Error('Set a separate *_test database')
process.env.DATABASE_URL = url
process.env.GEMINI_API_KEY = ''
const vapid = generateVAPIDKeys()
Object.assign(process.env, {
  VAPID_PUBLIC_KEY: vapid.publicKey,
  VAPID_PRIVATE_KEY: vapid.privateKey,
  VAPID_SUBJECT: 'mailto:browser@example.test',
})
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
  const posts = new Map<string, number>()
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (!path.startsWith('/api/')) return
    const key = path.split('/').at(-1)!
    const counts = request.method() === 'GET' ? gets : posts
    counts.set(key, (counts.get(key) ?? 0) + 1)
  })
  const count = (key: string) => gets.get(key) ?? 0
  const errors: string[] = []
  page.on('console', (msg) => {
    if (msg.type() === 'error' && /content security policy/i.test(msg.text())) errors.push(msg.text())
  })
  page.on('pageerror', (err) => errors.push(err.message))
  page.setDefaultTimeout(6500)
  const button = (name: string) => page.getByRole('button', { name, exact: true }).first()
  const seq = () =>
    page.evaluate(() => JSON.parse(localStorage.getItem('krikbuzz.score.v1')!).match.seq as number)
  const shell = await fetch(origin)
  assert.doesNotMatch(await shell.text(), /data-score="/, 'offline shell is fixture independent')
  let startStream!: () => void
  const streamGate = new Promise<void>((resolve) => {
    startStream = resolve
  })
  // Keep interception active until the held snapshot has been fulfilled.
  await page.route('**/api/matches/demo/preview', async (route) => {
    await streamGate
    await route.continue()
  })
  // Keep the full snapshot in flight while the public score stream advances.
  let release!: () => void
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  let captured!: () => void
  const snapshot = new Promise<void>((resolve) => {
    captured = resolve
  })
  await page.route(
    '**/api/matches/demo',
    async (route) => {
      const response = await route.fetch()
      captured()
      await held
      await route.fulfill({ response })
    },
    { times: 1 },
  )
  // Exercise the browser speech API boundary without recording audio.
  await page.addInitScript(`(() => {
    let attempts = 0
    Object.defineProperty(window, 'SpeechRecognition', {
      value: class {
        start() {
          if (++attempts === 1) throw new Error('Microphone denied')
          window.speechLocale = this.lang
          window.dictate = text => {
            this.onresult({results: [[{transcript:text}]]})
            this.onend()
          }
          if (this.interimResults) this.onresult({results: [[{transcript:'who is the strike'}]]})
          window.finishSpeech = (text) => {
            this.onresult({results: [[{transcript:'What is'}], [{transcript:text}]]})
            this.onend()
          }
        }
        abort() {}
      },
    })
  })()`)
  const navigation = await page.goto(origin, { waitUntil: 'domcontentloaded' })
  assert.equal(navigation?.headers()['cache-control'], 'no-store')
  const preview = page.locator('#live-preview')
  try {
    await preview.getByText('SCORE', { exact: true }).waitFor()
    assert.match(await preview.innerText(), /IND \d+\/\d+/)
    startStream()
    await preview.getByText('● LIVE', { exact: true }).waitFor()
    await snapshot
    for (let i = 1; i <= 6; i++) {
      await tick(app.hub, true, 1)
      await preview.getByText('IND ' + i + '/0').waitFor()
    }
  } finally {
    startStream()
    release()
  }
  await page.locator('.live:not(.paused)').waitFor()
  await page.unroute('**/api/matches/demo/preview')
  await preview.locator('strong').waitFor({ state: 'detached' })
  assert.equal(count('preview'), 1)
  await page.evaluate(() => document.fonts.ready)
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true))
  await wait(300)
  const snap = async (name: string) => {
    if (process.env.SNAPSHOTS)
      await page.screenshot({ path: process.env.SNAPSHOTS + '/' + name + '.png' })
  }
  await snap('mobile2')
  assert.equal(count('demo'), 1)
  const delivery = page.locator('.delivery').first()
  assert.match(await delivery.locator('.deliveryId').innerText(), /^\d+\.\d$/)
  assert.doesNotMatch(await delivery.innerText(), /AI commentary|#\d+/i)
  assert.ok((await delivery.locator('p').innerText()).trim())
  assert.equal(await seq(), match.seq + 6, 'replay bridges the startup gap')
  assert.equal(count('me'), 0, 'guests require no authenticated profile request')
  assert.equal(count('chat'), 0, 'mobile chat history waits for the panel')
  assert.equal(count('leaderboard'), 0)
  // The first link must bypass the header and the entire fixture strip.
  const focused = async (target: ReturnType<typeof button>) =>
    assert.ok(await target.evaluate((element) => element === document.activeElement), target.toString())
  const matchTabs = page.getByRole('tablist', { name: 'Match views' })
  const view = (name: string) => matchTabs.getByRole('tab', { name, exact: true })
  await page.keyboard.press('Tab')
  await focused(page.getByRole('link', { name: 'Skip to scoreboard' }))
  await page.keyboard.press('Enter')
  await focused(page.getByRole('region', { name: 'Live scoreboard' }))
  await page.keyboard.press('Tab')
  await focused(button('All matches'))
  await page.keyboard.press('Tab')
  await focused(view('Overview'))
  await context.grantPermissions(['notifications'], { origin })
  await button('Wicket alerts').click()
  await button('Enable wicket alerts').click()
  await page.getByText('Alerts enabled while connected').waitFor()
  assert.equal(count('alerts'), 0, 'a guest uses foreground notifications only')
  await button('Wicket alerts').click()
  await button('Turn off alerts').click()
  await page.getByText('Alerts off').waitFor()
  await button('Sign in').click()
  const passwordInput = page.getByLabel('Password', { exact: true })
  assert.equal(await passwordInput.getAttribute('type'), 'password')
  await snap('sign-in')
  await button('Show password').click()
  assert.equal(await passwordInput.getAttribute('type'), 'text')
  await button('Create account').click()
  const name = 'Asha ' + randomUUID().slice(0, 4)
  const email = randomUUID() + '@example.test'
  const password = randomUUID()
  await page.getByLabel('Display name').fill(name)
  await page.getByLabel('Email').fill(email)
  const checkPasswordToggle = async () => {
    assert.equal(await passwordInput.getAttribute('type'), 'password')
    await passwordInput.fill(password)
    await button('Show password').click()
    assert.equal(await passwordInput.getAttribute('type'), 'text')
    assert.equal(await passwordInput.inputValue(), password)
    await button('Hide password').press('Enter')
    assert.equal(await passwordInput.getAttribute('type'), 'password')
    assert.equal(await passwordInput.inputValue(), password)
  }
  await checkPasswordToggle()
  await page.locator('.account .primary').click()
  await button('Profile').waitFor()
  // Stub the external push service only. Exercise authenticated registration,
  // the actual service worker's push handler and server-side removal.
  const device = {
    endpoint: 'https://fcm.googleapis.com/fcm/send/' + randomUUID(),
    keys: { p256dh: generateVAPIDKeys().publicKey, auth: randomBytes(16).toString('base64url') },
  }
  await page.evaluate((data) => {
    const sub = {
      toJSON() {
        return data
      },
      async unsubscribe() {
        return true
      },
    }
    Object.assign(PushManager.prototype, {
      async subscribe() {
        return sub
      },
      async getSubscription() {
        return sub
      },
    })
  }, device)
  await button('Wicket alerts').click()
  await button('Enable wicket alerts').click()
  await page.getByText('Background wicket alerts enabled').waitFor()
  const where = { endpoint: device.endpoint }
  assert.deepEqual((await db.pushSubscription.findUniqueOrThrow({ where })).matchIds, ['demo'])
  const worker = context.serviceWorkers()[0]
  const notification = await worker.evaluate(`(async () => {
    const payload = {title:'India · Wicket!',body:'Bowled!',tag:'demo-ball-7',matchId:'demo'}
    let shown
    self.registration.showNotification = async (title, options) => { shown = { title, ...options } }
    const event = new PushEvent('push',{data: JSON.stringify(payload)})
    event.waitUntil = () => {}
    self.dispatchEvent(event)
    delete self.registration.showNotification
    return shown
  })()`)
  assert.deepEqual(notification, {
    title: 'India · Wicket!',
    body: 'Bowled!',
    tag: 'demo-ball-7',
    data: { matchId: 'demo' },
    icon: '/icon-192.png',
  })
  await button('Wicket alerts').click()
  await button('Turn off alerts').click()
  await page.waitForFunction(() => !localStorage.getItem('alerts'))
  assert.equal(await db.pushSubscription.count({ where }), 0)

  await page.locator('.narrowOnly .choices button').nth(1).click()
  await page.route(
    '**/api/matches/demo/predictions',
    (route) => route.fulfill({ status: 429, json: { error: 'Slow down' } }),
    { times: 1 },
  )
  await page.locator('.narrowOnly .primary').click()
  await page.getByText('Slow down').waitFor()
  assert.equal(count('predictions'), 0, 'a rejected write should not reload history')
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
  assert.equal(count('predictions'), 0, 'signup starts empty and live scoring updates the saved pick')
  assert.equal(posts.get('predictions'), 2, 'one rejected write and one explicit retry')
  console.log('Verified leaderboard and prediction GET counts', Object.fromEntries(gets))
  await context.setOffline(true)
  await page.locator('.live.paused').waitFor()
  await context.setOffline(false)
  await page.locator('.live:not(.paused)').waitFor()
  await wait(500)
  assert.equal(count('leaderboard'), 2, 'unchanged ranks survive a reconnect')
  assert.equal(count('demo'), 1)
  assert.equal(count('me'), 0)
  assert.equal(count('chat'), 0)
  assert.equal(count('predictions'), 0, 'unchanged private history survives a reconnect')
  await Promise.all([
    page.waitForResponse((res) => res.url().endsWith('/chat') && res.request().method() === 'GET'),
    button('Chat').click(),
  ])
  const input = page.getByLabel('Chat message')
  await input.fill('You are stupid')
  await button('Send message').click()
  await page.getByText(/was blocked/).waitFor()
  const text = 'Great over! ' + name
  await input.fill(text)
  await button('Send message').click()
  await page.getByText(text, { exact: true }).waitFor()
  assert.equal(posts.get('chat'), 2, 'one blocked and one successful chat submission')
  assert.equal(count('chat'), 1)
  const fan = await db.user.findUniqueOrThrow({ where: { email } })
  const last = await seq()
  const missed = 'Offline chat ' + name
  await context.setOffline(true)
  await page.locator('.live.paused').waitFor()
  await db.chatMessage.create({ data: { matchId: 'demo', userId: fan.id, text: missed } })
  // Simulate a pick submitted on a second device, then settled during the outage.
  await db.prediction.create({
    data: { userId: fan.id, matchId: 'demo', round, innings: 1, over: 4, bucket: '6-10' },
  })
  for (let i = 0; i < 6; i++) await tick(app.hub, true, 1)
  await db.ball.update({
    where: { matchId_seq: { matchId: 'demo', seq: last } },
    data: { ai: true, commentary: 'Recovered commentary' },
  })
  await context.setOffline(false)
  await page.locator('.live:not(.paused)').waitFor()
  await page.getByText(missed, { exact: true }).waitFor()
  assert.equal(
    await page.evaluate(
      (id) =>
        JSON.parse(localStorage.getItem('krikbuzz.score.v1')!).balls.find(
          (b: { seq: number }) => b.seq === id,
        ).commentary,
      last,
    ),
    'Recovered commentary',
  )
  assert.equal(count('chat'), 1, 'recover only missing messages via the socket')
  assert.equal(count('demo'), 1, 'commentary patch did not reload the match')
  assert.equal(count('leaderboard'), 2, 'missed changes should not refresh a hidden board')
  await button('Ranks').click()
  await page.locator('.self td:last-child').filter({ hasText: /^20$/ }).waitFor()
  await page.locator('.pick').getByText('+10 pts').nth(1).waitFor()
  assert.equal(count('leaderboard'), 3, 'catch up exactly once when shown')
  assert.equal(count('predictions'), 1, 'recover a missed pick once')
  const opener = page.locator('nav.bottom').getByRole('button', { name: 'Ask' })
  await page.evaluate(() => localStorage.setItem('ask.language', 'hinglish'))
  await opener.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Ask the match' })
  await dialog.waitFor()
  const languages = dialog.getByRole('group', { name: 'Question language' }).getByRole('button')
  assert.deepEqual(await languages.allTextContents(), ['English', 'हिन्दी'])
  assert.equal(await languages.first().getAttribute('aria-pressed'), 'true')
  const accessible = await dialog.ariaSnapshot()
  assert.match(accessible, /textbox "Ask the match"/)
  assert.match(accessible, /button "Ask by voice"/)
  assert.match(accessible, /log "Match answers"/)
  await button('Who is the top scorer?').click()
  await page.locator('.thread>div>div').waitFor()
  console.log('Answer:', await page.locator('.thread').innerText())
  await button('Who is the top scorer?').click()
  await page.locator('.thread>div>div').nth(1).waitFor()
  assert.equal(posts.get('ask'), 1, 'reuse the result on the same ball')
  await tick(app.hub, true, 4)
  await page.waitForFunction(
    (before) => JSON.parse(localStorage.getItem('krikbuzz.score.v1')!).match.seq > before,
    last + 6,
  )
  await button('Who is the top scorer?').click()
  await page.locator('.thread>div>div').nth(2).waitFor()
  assert.equal(posts.get('ask'), 2, 'refresh answers after a delivery')
  const voice = button('Ask by voice')
  await voice.press('Enter')
  await page.getByRole('alert').filter({ hasText: 'microphone access' }).waitFor()
  await voice.press('Enter')
  const draft = dialog.getByRole('textbox', { name: 'Ask the match' })
  assert.equal(await draft.inputValue(), 'who is the strike')
  await button('Stop listening').press('Enter')
  assert.equal(await draft.inputValue(), 'Who is on strike?')
  await draft.fill('')
  assert.equal(posts.get('ask'), 2)
  await voice.press('Enter')
  await page.evaluate('window.finishSpeech("the store.")')
  await voice.waitFor()
  assert.equal(await draft.inputValue(), 'What is the store?')
  await draft.fill('')
  await voice.press('Enter')
  await page.evaluate('window.finishSpeech("the store?")')
  await voice.waitFor()
  assert.equal(await draft.inputValue(), 'What is the store?')
  assert.equal(posts.get('ask'), 2, 'speech must wait for explicit submission')
  await draft.fill('What is the score?')
  await dialog.getByRole('button', { name: 'Ask', exact: true }).click()
  await page.getByRole('log', { name: 'Match answers' }).getByText('What is the score?').waitFor()
  assert.equal(posts.get('ask'), 3)
  await button('हिन्दी').click()
  await button('बोलकर पूछें').click()
  assert.equal(await page.evaluate('window.speechLocale'), 'hi-IN')
  await page.evaluate('window.dictate("अभी रन रेट क्या है।")')
  await button('बोलकर पूछें').waitFor()
  assert.equal(await draft.inputValue(), 'अभी रन रेट क्या है?')
  assert.equal(posts.get('ask'), 3)
  await button('भेजें').click()
  await dialog.getByText(/रन प्रति ओवर/).waitFor()
  await snap('ask-hi')
  await button('English').click()
  await voice.click()
  assert.equal(await page.evaluate('window.speechLocale'), 'en-IN')
  await page.evaluate('window.dictate("अभी रन रेट क्या है")')
  await voice.waitFor()
  assert.equal(posts.get('ask'), 4)
  await dialog.getByRole('button', { name: 'Ask', exact: true }).click()
  await dialog.getByText(/are scoring at .* runs per over/).waitFor()
  assert.equal(posts.get('ask'), 5, 'cache separates the same text in different reply languages')
  await page.keyboard.press('Escape')
  await page.waitForFunction(
    () =>
      document.activeElement?.closest('nav.bottom') !== null &&
      document.activeElement?.textContent === 'Ask',
  )
  await page.locator('nav.bottom').getByText('Home').click()
  await page.setViewportSize({ width: 320, height: 640 })
  for (const target of [
    button('Profile'),
    button('Wicket alerts'),
    button('All matches'),
    view('Stats'),
    ...(await page.locator('nav.bottom button').all()),
  ]) {
    const box = await target.boundingBox()
    assert.ok(box && box.width >= 44 && box.height >= 44, target.toString() + ' touch target')
  }
  await view('Overview').focus()
  for (const [key, name] of [
    ['ArrowLeft', 'Stats'],
    ['ArrowRight', 'Overview'],
    ['End', 'Stats'],
    ['Home', 'Overview'],
    ['ArrowRight', 'Scorecard'],
    ['ArrowRight', 'Commentary'],
  ]) {
    await page.keyboard.press(key)
    await focused(view(name))
    assert.equal(await matchTabs.getByRole('tab', { selected: true }).count(), 1)
    assert.equal(await matchTabs.locator('[tabindex="0"]').count(), 1)
    assert.equal(await view(name).getAttribute('aria-selected'), 'true')
    const panel = page.getByRole('tabpanel', { name, exact: true })
    await panel.waitFor()
    assert.equal(await view(name).getAttribute('aria-controls'), await panel.getAttribute('id'))
    assert.equal(await page.getByRole('tabpanel').count(), 1)
  }
  await page.keyboard.press('Tab')
  await focused(page.getByRole('tabpanel', { name: 'Commentary' }))
  await page.keyboard.press('Tab')
  await focused(button('Pause'))
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Shift+Tab')
  await focused(view('Commentary'))
  await page.keyboard.press('Home')
  await button('View all commentary').focus()
  await page.keyboard.press('Enter')
  await focused(view('Commentary'))
  console.log('Passed keyboard skip, match tabs, commentary focus and 320px touch target checks.')
  for (const t of ['Scorecard', 'Commentary', 'Stats', 'Overview']) {
    await view(t).click()
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      true,
      t + ' overflow',
    )
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await button('Profile').click()
  await button('Sign out').click()
  await button('Sign in').click()
  await page.getByLabel('Email').fill(email)
  await checkPasswordToggle()
  await page.locator('.account .primary').click()
  await button('Profile').waitFor()
  assert.equal(count('me'), 0, 'the login response includes the profile')
  assert.equal(posts.get('login'), 1)
  assert.equal(posts.get('signup'), 1)
  assert.equal(posts.get('logout'), 1)
  await page.setViewportSize({ width: 320, height: 640 })
  await wait(300)
  await snap('small')
  await context.setOffline(true)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('.live.paused').waitFor()
  const before = await seq()
  for (let i = 0; i < 4; i++) await tick(app.hub, true, 2)
  await context.setOffline(false)
  await page.locator('.live:not(.paused)').waitFor()
  assert.equal(await seq(), before + 4)
  await button('Profile').waitFor()
  await button('Chat').click()
  await page.getByText(text, { exact: true }).waitFor()
  assert.equal(count('demo'), 1, 'the saved public score resumes without a full match download')
  assert.equal(count('me'), 1, 'one profile lookup for a restored signed-in page')
  assert.equal(count('chat'), 2, 'one chat load per page when opened')
  assert.equal(count('predictions'), 3, 'one catch-up, one login, one signed-in reload')
  console.log('Verified request counts', Object.fromEntries(gets), Object.fromEntries(posts))
  assert.equal(count('leaderboard'), 3, 'reconnecting on Home should not refresh ranks')
  await page.locator('nav.bottom').getByText('Home').click()
  await page.setViewportSize({ width: 1366, height: 950 })
  await wait(500)
  await snap('desktop2')
  assert.equal(await page.locator('.scoreStrip button').count(), 4)
  await button('Live matches').first().click()
  await page.locator('.matchList').getByRole('button', { name: 'England vs New Zealand' }).click()
  await page.locator('.teamname').getByText('England').waitFor()
  await page.locator('.live:not(.paused)').waitFor()
  assert.ok(page.url().endsWith('?match=eng-nz'))
  await button('Profile').waitFor()
  await snap('england')
  await page.setViewportSize({ width: 390, height: 844 })
  await button('All matches').click()
  await snap('picker')
  await page.locator('.matchList').getByRole('button', { name: 'Pakistan vs South Africa' }).click()
  await page.locator('.teamname').getByText('South Africa').waitFor()
  await page.locator('.live:not(.paused)').waitFor()
  const pakistan = await db.match.findUniqueOrThrow({ where: { id: 'pak-sa' } })
  await tick(app.hub, true, 4, 'pak-sa')
  await page.waitForFunction(
    (seq) => JSON.parse(localStorage.getItem('krikbuzz.score.v1.pak-sa')!).match.seq === seq,
    pakistan.seq + 1,
  )
  assert.equal(await seq(), before + 4)
  await snap('pakistan')
  await button('Ranks').click()
  await page.locator('.ranks table, .ranks .empty').filter({ hasNotText: 'Loading' }).first().waitFor()
  const rankRequests = count('leaderboard')
  await tick(app.hub, true, 2, 'sl-ban')
  await wait(250)
  assert.equal(count('leaderboard'), rankRequests, 'other matches cannot invalidate this table')
  await button('Chat').click()
  await wait(200)
  assert.equal(await page.getByText(text, { exact: true }).count(), 0)
  await button('Sri Lanka vs Bangladesh').click()
  await page.locator('.teamname').getByText('Bangladesh').waitFor()
  await page.locator('.live:not(.paused)').waitFor()
  await page.setViewportSize({ width: 320, height: 640 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.goBack()
  await page.locator('.teamname').getByText('Pakistan').waitFor()
  await page.locator('.live:not(.paused)').waitFor()
  assert.equal(count('pak-sa'), 1)
  await button('Ranks').click()
  await wait(300)
  assert.equal(count('leaderboard'), rankRequests, 'switching back reuses unchanged standings')
  await context.setOffline(true)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.locator('.live.paused').waitFor()
  await page.locator('.teamname').getByText('South Africa').waitFor()
  await context.setOffline(false)
  await page.locator('.live:not(.paused)').waitFor()
  await button('India vs Australia').click()
  await page.locator('.teamname').getByText('India').waitFor()
  await page.locator('.live:not(.paused)').waitFor()
  assert.equal(count('demo'), 1)
  assert.equal(count('matches'), 0, 'ticker uses the existing socket')
  console.log('Verified match selection, deep links, browser history, offline scores and isolated chat.')
  assert.deepEqual(errors, [])
  console.log(
    'Browser flows passed including signup, login, logout, picks, chat, moderation, Q&A, tabs, offline reload, four-ball recovery.',
  )
} finally {
  await browser.close()
  await app.close()
  await db.$disconnect()
}
