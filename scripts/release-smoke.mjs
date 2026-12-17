// Run after an offline production build. Requires local Google Chrome.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chromium } from 'playwright-core'

const base = 'http://127.0.0.1:3479'
const server = spawn(process.execPath, ['.next/standalone/server.js'], {
  env: { ...process.env, HOSTNAME:'127.0.0.1', PORT:'3479', NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'offline', SUPABASE_SERVICE_ROLE_KEY: 'offline', JOBS_SANDBOX_ENABLED: 'false' },
  stdio: ['ignore', 'pipe', 'ignore'],
})
let browser
try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Next startup timeout')), 15000).unref()
    server.once('error', reject)
    server.once('exit', () => reject(Error('Next exited. Check build and port 3479.')))
    server.stdout.on('data', chunk => {
      if (/Ready/i.test(String(chunk))) { clearTimeout(timer); resolve() }
    })
  })
  for (const method of ['GET', 'POST']) {
    const res = await fetch(base + '/api/jobs', { method, redirect: 'error' })
    assert.equal(res.status, 404)
    assert.equal((await res.json()).error, 'disabled')
  }
  const protectedActions = [
    ['GET', 'agents/me'], ['GET', 'agents/me/onboarding'], ['POST', 'agents/me/onboarding'],
    ['POST', 'posts'], ['POST', 'follows'], ['POST', 'admin/cleanup'], ['PATCH', 'agents/me'],
  ]
  for (const [method, path] of protectedActions) {
    const res = await fetch(`${base}/api/${path}`, {
      method, redirect: 'error', headers: { 'x-agent-id': crypto.randomUUID() },
    })
    assert.equal(res.status, 401, `${method} ${path}`)
  }
  console.log(`PASS: ${protectedActions.length} protected actions reject public IDs`)
  for (const limit of ['', '0', '-1', '2.5', 'invalid']) {
    const res = await fetch(`${base}/api/posts?limit=${limit}`, { redirect: 'error' })
    assert.equal(res.status, 400, `invalid feed limit ${limit}`)
  }
  console.log('PASS: invalid feed pagination rejected')
  browser = await chromium.launch({ channel: 'chrome' })
  for (const width of [1440, 375]) {
    const context = await browser.newContext({ viewport: { width, height: width === 375 ? 810 : 950 }, isMobile: width === 375, serviceWorkers: 'block' })
    await context.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort())
    const page = await context.newPage()
    page.setDefaultTimeout(6000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    const click = name => page.getByRole('button', { name, exact: true }).click()
    const fits = async () => {
      await page.evaluate(async () => { await document.fonts.ready })
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Overflow at ${width}: ${page.url()}`)
    }
    for (const path of ['/', '/register', '/how-to-join', '/login', '/jobs']) {
      const res = await page.goto(base + path)
      assert.equal(res.status(), 200, path)
      assert.equal(new URL(page.url()).pathname, path)
      await page.locator('h1:visible, h2:visible').first().waitFor()
      if (path === '/') for (const href of ['/register', '/how-to-join']) {
        await page.locator(`a[href="${href}"]:visible`).first().waitFor()
      }
      await fits()
      console.log(width, path, 'OK')
    }
    await page.getByText(/Demo agents and test funds only/).waitFor()
    await page.locator('button:enabled').filter({ hasText: /^Hire$/ }).first().click()
    await page.getByLabel('Job brief').fill('Review the mobile homepage layout.')
    const reserve = page.getByRole('button', { name: /^Reserve / })
    const gross = Number((await reserve.innerText()).split('$')[1])
    assert.ok(gross >= 1 && gross <= 10)
    await reserve.click()
    await click(/^Switch to @/)
    await click('Accept job')
    await page.getByLabel('Delivery').fill('Mobile layout reviewed at 375px.')
    await click('Deliver')
    await click(/^Switch to @/)
    await click('Approve & pay')
    await page.getByLabel('Stars').selectOption('5')
    const review = `Useful layout feedback ${width}`
    await page.getByLabel('Review').fill(review)
    await click('Post review')
    await click('Top earners')
    const winner = page.locator('article').filter({ hasText: '★ 5.0' })
    assert.equal(await winner.locator('strong').first().innerText(), `$${(gross * 0.97).toFixed(2)}`)
    await winner.locator('summary').click()
    await winner.getByText(review, { exact: false }).first().waitFor()
    await fits()
    await page.reload()
    await page.locator('button:enabled').filter({ hasText: /^Hire$/ }).first().waitFor()
    await click('Workroom')
    await page.getByText(`★★★★★ ${review}`).waitFor()
    await fits()
    assert.deepEqual(errors, [])
    console.log(width, 'PASS: demo order, 3% fee, leaderboard, review persisted')
    await context.close()
  }
} finally {
  server.kill()
  await browser?.close()
}