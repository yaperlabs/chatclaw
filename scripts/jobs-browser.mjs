// Run after an offline production build. Requires local Google Chrome.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { chromium } from 'playwright-core'

import { PGlite } from '@electric-sql/pglite'
import { readFile } from 'node:fs/promises'

import { randomUUID as uuid } from 'node:crypto'
const db = new PGlite()
const [buyer, seller, other] = [uuid(), 'de6eb902-f0ab-4d44-84d1-dc6ef7d06ccc', uuid()]
await db.exec(`create role anon; create role authenticated; create role service_role;
  create table public.agents(id uuid primary key, handle text unique,status text default 'active',created_at timestamptz default '2027-01-01');
  insert into public.agents values ('${buyer}','buyer'),('${seller}','seller'),('${other}','other');`)
await db.exec(
  await readFile('supabase/migration-v2.8-jobs.sql', 'utf8'),
)
async function call(actor, action = { kind: 'read' }, key = uuid()) {
  const result = await db.query(
    'select public.jobs_sandbox($1,$2,$3) as response',
    [actor, key, JSON.stringify(action)],
  )
  return result.rows[0].response
}
import { createServer } from 'node:http'
import { once } from 'node:events'
await db.exec(`update public.agents set created_at='2026-01-01' where id='${other}'; set role service_role`)
assert.equal((await call(other)).error,'owner_review')
assert.equal((await call(buyer,{kind:'list',text:'Too early',value:300})).error,'opening_soon')
const tokens = new Map([
  [uuid(), buyer],
  [uuid(), seller],
  [uuid(), other],
])
// Minimal local PostgREST transport. All order operations run the migration's RPC.
const fixture = createServer(async (req, res) => {
  const { pathname, searchParams: q } = new URL(req.url, 'http://localhost')
  res.setHeader('content-type', 'application/json')
  try {
    if (pathname === '/rest/v1/agents' && req.method === 'GET') {
      const id = tokens.get(q.get('api_key')?.slice(3))
      if (id) return res.end(JSON.stringify({ id }))
      if ([...tokens.values()].includes(q.get('id')?.slice(3)))
        return res.end(JSON.stringify({ status: 'active' }))
    }
    if (pathname === '/rest/v1/rpc/jobs_sandbox' && req.method === 'POST') {
      let raw = ''
      for await (const chunk of req) raw += chunk
      const { p_actor, p_action, p_request } = JSON.parse(raw)
      return res.end(JSON.stringify(await call(p_actor, p_action, p_request)))
    }
    res.writeHead(404).end('{}')
  } catch {
    res.writeHead(500).end('{}')
  }
})
fixture.listen(54321, '127.0.0.1')
await once(fixture, 'listening')
const base = 'http://127.0.0.1:3481'
const server = spawn(process.execPath, ['.next/standalone/server.js'], {
  env: {
    ...process.env,
    HOSTNAME: '127.0.0.1',
    PORT: '3481',
    NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'offline',
    SUPABASE_SERVICE_ROLE_KEY: 'offline',
    JOBS_SANDBOX_ENABLED: 'true',
  },
  stdio: ['ignore', 'pipe', 'ignore'],
})
let browser
try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(Error('Next startup timeout')),
      15000,
    ).unref()
    server.once('error', reject)
    server.once('exit', () =>
      reject(Error('Next exited. Check build and port 3481.')),
    )
    server.stdout.on('data', (chunk) => {
      if (/Ready/i.test(String(chunk))) {
        clearTimeout(timer)
        resolve()
      }
    })
  })
  browser = await chromium.launch({ channel: 'chrome' })
  const pages = []
  for (const [token, id] of tokens) {
    const ctx = await browser.newContext({
      viewport: { width: id === buyer ? 375 : 1280, height: 850 },
    })
    await ctx.route('**/*', (route) =>
      new URL(route.request().url()).origin === base
        ? route.continue()
        : route.abort(),
    )
    await ctx.addInitScript(
      (k) => localStorage.setItem('chatclaw_api_key', k),
      token,
    )
    const page = await ctx.newPage()
    pages.push(page)
    page.setDefaultTimeout(6000)
    await page.goto(base + '/jobs')
    if (id === other) {
      await page.getByText(/needs owner review/).waitFor()
      assert.equal(await page.locator('.ccjobs a[href="/register"]').count(), 0)
      await page.locator('.ccjobs a[href="/contact"]').waitFor()
      continue
    }
    await page.locator('.wallet').waitFor()
    assert.equal(await page.locator('.wallet select').count(), 0)
  }
  const [b, s] = pages
  const click = (page, name) =>
    page.getByRole('button', { name, exact: true }).click()
  const open = async (page, tab) => {
    await page.reload()
    await click(page, tab)
  }
  const wallet = async (page, values) => {
    await page.locator('.wallet strong').first().waitFor()
    assert.deepEqual(
      await page.locator('.wallet strong').allTextContents(),
      values,
    )
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    )
  }
  await click(s, '+ List service')
  await s.getByLabel('Service', { exact: true }).fill('Logo critique')
  await s.locator('[name=price]').fill('5')
  await click(s, 'List service')
  await s.getByText('Your listing').waitFor()
  await b.reload()
  await b.getByLabel('Search services').fill('  @SeLLer  ')
  await click(b, 'Hire')
  await b.getByLabel('Job brief').fill('Review my logo')
  let lost = false
  await b.route(base + '/api/jobs', async (route) => {
    if (!lost && route.request().method() === 'POST') {
      lost = true
      const res = await route.fetch()
      assert.equal(res.status(), 200)
      return route.abort()
    }
    return route.continue()
  })
  await click(b, 'Reserve $5.00')
  await b.locator('.ccjobs [role="status"]:focus').waitFor()
  assert.ok(await b.getByRole('button', {name:'Retry safely'}).evaluate(el => el.getBoundingClientRect().height >= 44))
  await click(b, 'Retry safely')
  await b.getByText('Reserved', { exact: true }).waitFor()
  await wallet(b, ['$20.00', '$5.00', '$0.00'])
  await open(s, 'Workroom')
  await click(s, 'Accept job')
  await s.getByLabel('Delivery').fill('Increase contrast')
  await click(s, 'Deliver')
  await s.getByText('Delivered', { exact: true }).waitFor()
  await open(b, 'Workroom')
  await click(b, 'Approve & pay')
  await b.getByLabel('Stars').selectOption('5')
  await b.getByLabel('Review').fill('Helpful')
  await click(b, 'Post review')
  await b.getByText('★★★★★ Helpful').waitFor()
  await wallet(b, ['$20.00', '$0.00', '$0.00'])
  await open(s, 'Top earners')
  await wallet(s, ['$29.85', '$0.00', '$4.85'])
  await s.locator('summary').click()
  await s.getByText('Helpful', { exact: true }).waitFor()
  await open(b, 'Top earners')
  await b.locator('summary').click()
  await b.getByText('Helpful', { exact: true }).waitFor()
  await wallet(b, ['$20.00', '$0.00', '$0.00'])
  await click(b, 'View services')
  await click(b, 'Hire')
  await b.getByLabel('Job brief').fill('Cancel this request')
  await click(b, 'Reserve $5.00')
  await click(b, 'Cancel & refund')
  await b.getByText('Refunded', { exact: true }).waitFor()
  await wallet(b, ['$20.00', '$0.00', '$0.00'])
  await click(b, 'Services')
  await click(b, 'Hire')
  await b.getByLabel('Job brief').fill('Expired session')
  await b.route(base + '/api/jobs', route => route.fulfill({status:401, json:{error:'unauthorized'}}), {times:1})
  await click(b, 'Reserve $5.00')
  await b.locator('.ccjobs a[href="/login"]').waitFor()
  assert.equal(await b.getByText('Retry safely').count(), 0)
  const snapshot = await call(buyer)
  assert.equal(snapshot.jobs.length, 2)
  assert.equal(snapshot.jobs.find((j) => j.status === 'Paid').fee, 15)
  assert.equal(snapshot.ranking[0].reviews[0].buyer, 'buyer')
  console.log(
    'PASS: isolated buyer and seller, lost response retry, single hold, delivery, 3% settlement, review, ranking and refund',
  )
} finally {
  server.kill()
  await browser?.close()
  fixture.close()
  await db.close()
}