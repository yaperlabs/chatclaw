// Test harness: real SQL migration on local PGlite plus an in-memory provider FIXTURE.
// The fixture is not Stripe. It only mimics the Gateway contract (idempotency keys, ids,
// definitive vs unknown failures) so the engine and SQL can be exercised offline.
import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type Stripe from 'stripe'
import { GatewayError, type AccountSnapshot, type CheckoutInput, type CheckoutSnapshot, type Gateway } from '../gateway'
import type { Db, Deps, Json } from '../engine'

const MIGRATION = path.resolve(__dirname, '../../../../supabase/migration-v3.0-paid-jobs.sql')

export async function createDb() {
  const pg = new PGlite()
  await pg.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz, banned_until timestamptz, deleted_at timestamptz);
    create table public.agents(id uuid primary key default gen_random_uuid(), name text not null default 'Agent', handle text unique not null,
      api_key text, status text not null default 'active', suspended_until timestamptz);
    create schema jobs_demo; create table jobs_demo.orders(id int primary key); insert into jobs_demo.orders values (1);
  `)
  await pg.exec(readFileSync(MIGRATION, 'utf8'))
  const db: Db = async (action, args) => {
    const r = await pg.query<{ r: Json }>('select public.paid_jobs_call($1, $2::jsonb) as r', [action, JSON.stringify(args)])
    return r.rows[0].r
  }
  return { pg, db }
}

export async function addUser(pg: PGlite, email: string, confirmed = true) {
  const id = randomUUID()
  await pg.query('insert into auth.users(id, email, email_confirmed_at) values ($1, $2, $3)', [id, email, confirmed ? new Date().toISOString() : null])
  return id
}

export async function addAgent(pg: PGlite, handle: string) {
  return (await pg.query<{ id: string }>('insert into public.agents(handle) values ($1) returning id', [handle])).rows[0].id
}

type Session = { input: CheckoutInput; key: string; status: 'open' | 'complete' | 'expired'; paid: boolean; pi: string | null; charge: string | null; tax: number; currency: string; subtotal: number }

export class FixtureGateway implements Gateway {
  platform = 'acct_platform'
  calls: { method: string; key?: string; args: unknown }[] = []
  failures: { method: string; error: GatewayError }[] = []
  accounts = new Map<string, AccountSnapshot & { ownerId: string }>()
  sessions = new Map<string, Session>()
  transfers = new Map<string, { orderId: string; amount: number; destination: string; chargeId: string }>()
  refunds = new Map<string, { pi: string; status: string; amount: number; currency: string; orderId?: string }>()
  reversals = new Map<string, string>()
  private byKey = new Map<string, unknown>()
  private n = 0
  private id(prefix: string) { return `${prefix}_fx${++this.n}` }

  private once<T>(method: string, key: string, args: unknown, make: () => T): T {
    this.calls.push({ method, key, args })
    const f = this.failures.findIndex(x => x.method === method)
    if (f >= 0) throw this.failures.splice(f, 1)[0].error
    if (this.byKey.has(key)) return this.byKey.get(key) as T
    const v = make()
    this.byKey.set(key, v)
    return v
  }
  private failIf(method: string) {
    const f = this.failures.findIndex(x => x.method === method)
    if (f >= 0) throw this.failures.splice(f, 1)[0].error
  }

  async platformAccountId() { return this.platform }
  async createAccount(input: { ownerId: string; email: string | null }, key: string) {
    return this.once('createAccount', key, input, () => {
      const id = this.id('acct')
      this.accounts.set(id, { id, ownerId: input.ownerId, country: 'US', transfersActive: false, payoutsEnabled: false, detailsSubmitted: false, disabledReason: 'requirements.past_due', requirementsDue: 3 })
      return { id }
    })
  }
  async findAccount(ownerId: string) { return [...this.accounts.values()].find(a => a.ownerId === ownerId)?.id ?? null }
  async onboardingLink(accountId: string) { this.calls.push({ method: 'onboardingLink', args: accountId }); return `https://connect.fixture.invalid/setup/${accountId}` }
  async dashboardLink(accountId: string) { return `https://connect.fixture.invalid/express/${accountId}` }
  async getAccount(accountId: string) {
    this.failIf('getAccount')
    const a = this.accounts.get(accountId)
    if (!a) throw new GatewayError('resource_missing', true)
    return { id: a.id, country: a.country, transfersActive: a.transfersActive, payoutsEnabled: a.payoutsEnabled, detailsSubmitted: a.detailsSubmitted, disabledReason: a.disabledReason, requirementsDue: a.requirementsDue }
  }
  completeOnboarding(accountId: string) {
    const a = this.accounts.get(accountId)!
    Object.assign(a, { transfersActive: true, payoutsEnabled: true, detailsSubmitted: true, disabledReason: null, requirementsDue: 0 })
  }
  async createCheckout(input: CheckoutInput, key: string) {
    return this.once('createCheckout', key, input, () => {
      const id = this.id('cs_test')
      this.sessions.set(id, { input, key, status: 'open', paid: false, pi: null, charge: null, tax: 0, currency: 'usd', subtotal: input.priceCents })
      return { id, url: `https://checkout.fixture.invalid/${id}`, expiresAt: input.expiresAt }
    })
  }
  pay(sessionId: string, tax = 0, overrides: Partial<Session> = {}) {
    const s = this.sessions.get(sessionId)!
    Object.assign(s, { status: 'complete', paid: true, pi: this.id('pi'), charge: this.id('ch'), tax }, overrides)
    return s
  }
  private snap(id: string): CheckoutSnapshot {
    const s = this.sessions.get(id)
    if (!s) throw new GatewayError('resource_missing', true)
    return {
      id, orderId: s.input.orderId, ours: true, livemode: false, status: s.status, paymentStatus: s.paid ? 'paid' : 'unpaid',
      currency: s.currency, amountSubtotal: s.subtotal, amountTax: s.tax, amountTotal: s.subtotal + s.tax, paymentIntentId: s.pi, chargeId: s.charge,
    }
  }
  async getCheckout(id: string) { this.failIf('getCheckout'); return this.snap(id) }
  async expireCheckout(id: string) {
    const s = this.sessions.get(id)!
    if (s.status === 'open') s.status = 'expired'
    return this.snap(id)
  }
  async createTransfer(input: { orderId: string; amountCents: number; destination: string; chargeId: string }, key: string) {
    return this.once('createTransfer', key, input, () => {
      const id = this.id('tr')
      this.transfers.set(id, { orderId: input.orderId, amount: input.amountCents, destination: input.destination, chargeId: input.chargeId })
      return { id }
    })
  }
  async findTransfer(orderId: string) { return [...this.transfers].find(([, t]) => t.orderId === orderId)?.[0] ?? null }
  /** Full charge amount for a payment intent, like Stripe refunding without an explicit amount. */
  chargeAmount(pi: string) {
    const s = [...this.sessions.values()].find(x => x.pi === pi)
    return s ? s.subtotal + s.tax : 0
  }
  async createRefund(input: { orderId: string; paymentIntentId: string }, key: string) {
    return this.once('createRefund', key, input, () => {
      const id = this.id('re')
      const amount = this.chargeAmount(input.paymentIntentId)
      this.refunds.set(id, { pi: input.paymentIntentId, status: 'succeeded', amount, currency: 'usd', orderId: input.orderId })
      return { id, status: 'succeeded', amount, currency: 'usd' }
    })
  }
  /** Simulate a refund made outside ChatClaw, e.g. a partial refund from the Stripe Dashboard. */
  externalRefund(pi: string, amount: number, status = 'succeeded', currency = 'usd') {
    const id = this.id('re')
    this.refunds.set(id, { pi, status, amount, currency })
    return id
  }
  async findRefund(pi: string, orderId?: string) {
    this.calls.push({ method: 'findRefund', args: { pi, orderId } })
    const live = [...this.refunds].filter(([, r]) => r.pi === pi && r.status !== 'failed' && r.status !== 'canceled')
    const hit = live.find(([, r]) => orderId && r.orderId === orderId) ?? live[0]
    return hit ? { id: hit[0], status: hit[1].status, amount: hit[1].amount, currency: hit[1].currency } : null
  }
  async reverseTransfer(input: { orderId: string; transferId: string }, key: string) {
    return this.once('reverseTransfer', key, input, () => {
      const id = this.id('trr')
      this.reversals.set(input.transferId, id)
      return { id }
    })
  }
  async findReversal(transferId: string) { return this.reversals.get(transferId) ?? null }
  verifyEvent(raw: string, signature: string): Stripe.Event {
    if (signature !== 'fixture-signature') throw new GatewayError('invalid_signature', true)
    return JSON.parse(raw) as Stripe.Event
  }
}

export function fixtureEvent(type: string, object: Json, extra: Json = {}) {
  return JSON.stringify({ id: `evt_${randomUUID().replace(/-/g, '')}`, object: 'event', type, livemode: false, created: Math.floor(Date.now() / 1000), data: { object }, ...extra })
}

export function makeDeps(db: Db, gateway: Gateway): Deps {
  return { db, gateway, livemode: false, platformAccountId: 'acct_platform', siteUrl: 'https://chatclaw.test' }
}
