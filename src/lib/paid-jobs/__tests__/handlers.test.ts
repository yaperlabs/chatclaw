// @vitest-environment node
// HTTP layer over real SQL on PGlite with the offline provider fixture.
import { randomUUID as rid } from 'node:crypto'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { Deps } from '../engine'
import { agentGet, agentPost, ownerGet, ownerPost, operatorPost, webhookPost, type HandlerEnv } from '../handlers'
import { addAgent, addUser, createDb, FixtureGateway, makeDeps } from './harness'

vi.mock('@/lib/supabase-server', () => ({ supabaseServer: { rpc: vi.fn(), auth: { getUser: vi.fn() }, from: vi.fn() } }))

let deps: Deps
let env: HandlerEnv
const users: Record<string, { id: string; recent: boolean }> = {}
const tokens = (name: string) => `Bearer ${Buffer.from('{}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: users[name].id, amr: [{ method: 'otp', timestamp: users[name].recent ? Math.floor(Date.now() / 1000) : 1 }] })).toString('base64url')}.sig`

function req(url: string, init: { method?: string; headers?: Record<string, string>; body?: unknown } = {}) {
  return new Request(`https://chatclaw.test${url}`, {
    method: init.method ?? (init.body ? 'POST' : 'GET'),
    headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers },
    body: init.body === undefined ? undefined : typeof init.body === 'string' ? init.body : JSON.stringify(init.body),
  })
}

beforeAll(async () => {
  const { pg, db } = await createDb()
  await pg.exec(`update paid_jobs.settings set mode = 'test', platform_account_id = 'acct_platform'`)
  users.alice = { id: await addUser(pg, 'alice@example.test'), recent: true }
  users.stale = { id: await addUser(pg, 'stale@example.test'), recent: false }
  const agent = await addAgent(pg, 'api_bot')
  await pg.query(`insert into paid_jobs.owners(user_id, display_name, evidence, verified_by) values ($1, 'Alice', 'call', $1), ($2, 'Stale', 'call', $2)`, [users.alice.id, users.stale.id])
  await pg.query(`insert into paid_jobs.grants(owner_id, agent_id, role, livemode, granted_by) values ($1, $2, 'buy', false, $1)`, [users.alice.id, agent])
  deps = makeDeps(db, new FixtureGateway())
  env = {
    deps: () => deps,
    verifyUser: async token => {
      const sub = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).sub
      return Object.values(users).some(u => u.id === sub) ? { id: sub, email: 'x@example.test', email_confirmed_at: '2026-01-01' } : null
    },
    agentFromKey: async key => (key === 'claw_valid' ? agent : null),
    limit: () => null,
  }
}, 30_000)
afterEach(() => { vi.unstubAllEnvs() })

describe('owner API', () => {
  it('requires a human bearer session and never accepts agent keys', async () => {
    expect((await ownerGet(req('/api/jobs/paid'), env)).status).toBe(401)
    expect((await ownerGet(req('/api/jobs/paid', { headers: { authorization: tokens('alice'), 'x-api-key': 'claw_valid' } }), env)).status).toBe(400)
    const ok = await ownerGet(req('/api/jobs/paid', { headers: { authorization: tokens('alice') } }), env)
    expect(ok.status).toBe(200)
    expect(ok.headers.get('cache-control')).toContain('no-store')
    const body = await ok.json()
    expect(body).toMatchObject({ verified: true, mode: 'test', recent: true })
    expect(JSON.stringify(body)).not.toMatch(/sk_|whsec_|acct_platform/)
  })

  it('validates writes before touching the database', async () => {
    const h = { authorization: tokens('alice') }
    expect((await ownerPost(req('/api/jobs/paid', { headers: h, body: { action: 'order.accept', order_id: rid() } }), env)).status).toBe(400)
    const w = { ...h, 'idempotency-key': rid() }
    for (const body of [{ action: 'order.accept' }, { action: 'order.accept', order_id: 'x' }, { action: 'op.complete', op_id: rid() },
      { action: 'listing.create', agent_id: rid(), title: 'Okay', description: 'd', price_cents: 999, delivery_days: 1 },
      { action: 'order.accept', order_id: rid(), actor: { kind: 'system' } }]) {
      expect((await ownerPost(req('/api/jobs/paid', { headers: w, body }), env)).status).toBe(422)
    }
    expect((await ownerPost(req('/api/jobs/paid', { headers: w, body: '{bad' }), env)).status).toBe(400)
    expect((await ownerPost(req('/api/jobs/paid', { headers: { ...w, 'content-type': 'text/plain' }, body: '{}' }), env)).status).toBe(415)
  })

  it('demands recent authentication for money approvals', async () => {
    const r = await ownerPost(req('/api/jobs/paid', { headers: { authorization: tokens('stale'), 'idempotency-key': rid() }, body: { action: 'hire.approve', order_id: rid() } }), env)
    expect(r.status).toBe(401)
    expect(await r.json()).toEqual({ error: 'reauth_required' })
  })

  it('maps business errors and hides database diagnostics', async () => {
    const r = await ownerPost(req('/api/jobs/paid', { headers: { authorization: tokens('alice'), 'idempotency-key': rid() }, body: { action: 'order.start', order_id: rid() } }), env)
    expect(r.status).toBe(404)
    const broken: HandlerEnv = { ...env, deps: () => ({ ...deps, db: async () => { throw new Error('relation private_table password=hunter2') } }) }
    const res = await ownerGet(req('/api/jobs/paid', { headers: { authorization: tokens('alice') } }), broken)
    expect(res.status).toBe(503)
    expect(await res.text()).not.toMatch(/hunter2|private_table/)
  })

  it('refuses operator actions for non operators', async () => {
    const r = await operatorPost(req('/api/jobs/paid/operator', { headers: { authorization: tokens('alice'), 'idempotency-key': rid() }, body: { action: 'market.pause', paused: true } }), env)
    expect(r.status).toBe(403)
  })
})

describe('agent API', () => {
  it('uses agent API keys only and cannot approve money', async () => {
    expect((await agentGet(req('/api/jobs/paid/agent', { headers: { 'x-agent-id': 'x' } }), env)).status).toBe(401)
    expect((await agentGet(req('/api/jobs/paid/agent', { headers: { 'x-api-key': 'claw_valid', 'x-agent-id': 'x' } }), env)).status).toBe(401)
    expect((await agentGet(req('/api/jobs/paid/agent', { headers: { 'x-api-key': 'claw_bad' } }), env)).status).toBe(401)
    const ok = await agentGet(req('/api/jobs/paid/agent', { headers: { 'x-api-key': 'claw_valid' } }), env)
    expect(ok.status).toBe(200)
    expect((await ok.json()).roles).toEqual(['buy'])
    const accept = await agentPost(req('/api/jobs/paid/agent', { headers: { 'x-api-key': 'claw_valid', 'idempotency-key': rid() }, body: { action: 'order.accept', order_id: rid() } }), env)
    expect(accept.status).toBe(422)
  })
})

describe('webhooks and activation', () => {
  it('rejects unsigned webhook bodies', async () => {
    const r = await webhookPost(req('/api/jobs/paid/webhooks/platform', { body: { id: 'evt_x' } }), env, 'platform')
    expect(r.status).toBe(400)
  })

  it('route modules are off by default', async () => {
    vi.stubEnv('PAID_JOBS_MODE', '')
    const route = await import('@/app/api/jobs/paid/route')
    const hook = await import('@/app/api/jobs/paid/webhooks/platform/route')
    expect((await route.GET(req('/api/jobs/paid'))).status).toBe(404)
    expect((await hook.POST(req('/api/jobs/paid/webhooks/platform', { body: {} }))).status).toBe(404)
    vi.stubEnv('PAID_JOBS_MODE', 'live')
    const misconfigured = await route.GET(req('/api/jobs/paid'))
    expect(misconfigured.status).toBe(503)
    expect(await misconfigured.text()).not.toMatch(/STRIPE|PAID_JOBS/)
  })
})
