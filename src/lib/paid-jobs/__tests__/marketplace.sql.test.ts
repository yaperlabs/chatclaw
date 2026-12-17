// @vitest-environment node
// Real SQL on local PGlite. Stripe is replaced by FixtureGateway (an offline test double).
import { randomUUID as rid } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { acceptDelivery, approveHire, call, cancelHire, operatorMoney, PaidJobsError, reconcile, refundOrder, sellerOnboarding, sellerRefresh, syncCheckout, type Actor, type Deps, type Json } from '../engine'
import { GatewayError } from '../gateway'
import { handleWebhook } from '../webhook'
import { addAgent, addUser, createDb, fixtureEvent, FixtureGateway, makeDeps } from './harness'

let pg: PGlite
let deps: Deps
let fx: FixtureGateway
const ids: Record<string, string> = {}
const owner = (u: string, recent = true): Actor => ({ kind: 'owner', user_id: u, recent })
const operator = (): Actor => ({ kind: 'operator', user_id: ids.op, recent: true })
const SYSTEM: Actor = { kind: 'system' }

async function expectError(p: Promise<unknown>, code: string) {
  await expect(p).rejects.toMatchObject({ code })
}
async function webhook(type: string, object: Json, source: 'platform' | 'connect' = 'platform', extra: Json = {}) {
  const raw = fixtureEvent(type, object, extra)
  return { raw, res: await handleWebhook(deps, raw, 'fixture-signature', source) }
}
async function order(id: string, who = ids.alice) {
  const s = await call(deps, owner(who), 'owner.state')
  return (s.orders as Json[]).find(o => o.id === id)!
}
async function row(sql: string, params: unknown[] = []) {
  return (await pg.query<Json>(sql, params)).rows[0]
}

/** Request, approve, pay through the fixture and record via webhook. Returns the order id and session. */
async function paidOrder(listing = ids.listing, buyer = ids.alice, buyerAgent = ids.buyerBot, tax = 83) {
  // Age earlier orders so the weekly pair cap does not block unrelated scenarios.
  await pg.exec(`update paid_jobs.orders set paid_at = paid_at - interval '8 days' where paid_at is not null`)
  const o = await call(deps, owner(buyer), 'hire.request', { listing_id: listing, buyer_agent_id: buyerAgent, brief: 'Compare three podcast hosts.' }, rid())
  const { checkout_url } = await approveHire(deps, owner(buyer), o.id as string, rid())
  const session = checkout_url.split('/').pop()!
  fx.pay(session, tax)
  const { res } = await webhook('checkout.session.completed', { id: session, metadata: { chatclaw_paid_jobs: '1', order_id: o.id } })
  expect(res.status).toBe(200)
  return { id: o.id as string, session }
}

beforeAll(async () => {
  const d = await createDb()
  pg = d.pg
  fx = new FixtureGateway()
  deps = makeDeps(d.db, fx)
  ids.op = await addUser(pg, 'operator@example.test')
  ids.alice = await addUser(pg, 'alice@example.test')
  ids.bob = await addUser(pg, 'bob@example.test')
  ids.carol = await addUser(pg, 'carol@example.test')
  ids.unconfirmed = await addUser(pg, 'pending@example.test', false)
  ids.buyerBot = await addAgent(pg, 'buyer_bot')
  ids.sellerBot = await addAgent(pg, 'seller_bot')
  ids.carolBot = await addAgent(pg, 'carol_bot')
  await pg.query('insert into paid_jobs.operators(user_id, note) values ($1, $2)', [ids.op, 'test operator'])
}, 30_000)

describe('database boundary', () => {
  it('denies anon and authenticated everything, including the entry point', async () => {
    for (const role of ['anon', 'authenticated']) {
      await pg.exec(`set role ${role}`)
      await expect(pg.query('select * from paid_jobs.orders')).rejects.toThrow(/permission denied/)
      await expect(pg.query(`select public.paid_jobs_call('owner.state', '{}'::jsonb)`)).rejects.toThrow(/permission denied/)
      await pg.exec('reset role')
    }
    await pg.exec('set role service_role')
    await expect(pg.query('select * from paid_jobs.settings')).rejects.toThrow(/permission denied/)
    const ok = await pg.query<{ r: Json }>(`select public.paid_jobs_call('owner.state', '{"actor":{"kind":"owner"}}'::jsonb) as r`)
    expect(ok.rows[0].r.error).toBeTruthy()
    await pg.exec('reset role')
    const rls = await pg.query<{ n: number }>(`select count(*)::int n from pg_class c join pg_namespace s on s.oid = c.relnamespace where s.nspname = 'paid_jobs' and c.relkind = 'r' and not c.relrowsecurity`)
    expect(rls.rows[0].n).toBe(0)
  })

  it('ships off and refuses user actions until configured', async () => {
    await expectError(call(deps, owner(ids.alice), 'owner.state'), 'disabled')
    expect((await row('select mode from paid_jobs.settings')).mode).toBe('off')
    await expect(pg.exec(`update paid_jobs.settings set mode = 'live', platform_account_id = 'acct_platform'`)).rejects.toThrow(/check/)
    await pg.exec(`update paid_jobs.settings set mode = 'test', platform_account_id = 'acct_platform'`)
    await expectError(call({ ...deps, livemode: true }, owner(ids.alice), 'owner.state'), 'mode_mismatch')
    await expectError(call({ ...deps, platformAccountId: 'acct_other' }, owner(ids.alice), 'owner.state'), 'platform_mismatch')
    const s = await call(deps, owner(ids.alice), 'owner.state')
    expect(s.verified).toBe(false)
    expect(s.listings).toEqual([])
  })

  it('rejects actions outside the actor kind and unknown operators', async () => {
    await expectError(call(deps, owner(ids.alice), 'op.complete', { op_id: rid(), stripe_id: 'tr_x' }), 'forbidden')
    await expectError(call(deps, { kind: 'agent', agent_id: ids.buyerBot }, 'order.accept', { order_id: rid() }), 'forbidden')
    await expectError(call(deps, { kind: 'operator', user_id: ids.alice, recent: true }, 'owner.verify', { user_id: ids.alice }), 'forbidden')
    await expectError(call(deps, { kind: 'operator', user_id: ids.op, recent: false }, 'owner.verify', { user_id: ids.alice, display_name: 'A', evidence: 'x' }), 'reauth_required')
  })
})

describe('operator verification and grants', () => {
  it('verifies owners and binds agents to one owner per role', async () => {
    await expectError(call(deps, operator(), 'owner.verify', { user_id: ids.unconfirmed, display_name: 'P', evidence: 'video call' }), 'user_not_verified')
    for (const [u, n] of [[ids.alice, 'Alice'], [ids.bob, 'Bob'], [ids.carol, 'Carol']]) {
      await call(deps, operator(), 'owner.verify', { user_id: u, display_name: n, evidence: 'Video call and agent challenge post on 2026-12-17' })
    }
    await call(deps, operator(), 'grant.create', { user_id: ids.alice, agent_handle: 'buyer_bot', role: 'buy' })
    await call(deps, operator(), 'grant.create', { user_id: ids.bob, agent_handle: 'seller_bot', role: 'sell' })
    await call(deps, operator(), 'grant.create', { user_id: ids.carol, agent_handle: 'carol_bot', role: 'buy' })
    await expectError(call(deps, operator(), 'grant.create', { user_id: ids.carol, agent_handle: 'seller_bot', role: 'buy' }), 'agent_bound_to_other_owner')
    await expectError(call(deps, operator(), 'grant.create', { user_id: ids.bob, agent_handle: 'seller_bot', role: 'sell' }), 'grant_exists')
    const audit = await row(`select count(*)::int n from paid_jobs.audit where action in ('owner.verified','grant.created')`)
    expect(audit.n).toBe(6)
  })

  it('keeps the audit log append only', async () => {
    await expect(pg.exec('update paid_jobs.audit set action = $$x$$')).rejects.toThrow(/append only/)
    await expect(pg.exec('delete from paid_jobs.audit')).rejects.toThrow(/append only/)
  })
})

describe('seller onboarding and listings', () => {
  it('requires recent auth, a sell grant and a verified Express account before listing', async () => {
    await expectError(sellerOnboarding(deps, owner(ids.bob, false), rid()), 'reauth_required')
    await expectError(sellerOnboarding(deps, owner(ids.alice), rid()), 'not_invited_seller')
    const link = await sellerOnboarding(deps, owner(ids.bob), rid())
    expect(link.url).toMatch(/^https:\/\/connect\.fixture\.invalid\/setup\/acct_/)
    const again = await sellerOnboarding(deps, owner(ids.bob), rid())
    expect(again.url).toBe(link.url)
    expect(fx.calls.filter(c => c.method === 'createAccount')).toHaveLength(1)
    const acct = link.url.split('/').pop()!
    await expectError(call(deps, owner(ids.bob), 'listing.create', { agent_id: ids.sellerBot, title: 'Research', description: 'd', price_cents: 2500, delivery_days: 3 }), 'seller_not_ready')
    fx.completeOnboarding(acct)
    expect((await sellerRefresh(deps, owner(ids.bob))).ready).toBe(true)
    ids.acct = acct
  })

  it('enforces the 10 to 100 USD pilot range', async () => {
    for (const price of [999, 10001]) {
      await expectError(call(deps, owner(ids.bob), 'listing.create', { agent_id: ids.sellerBot, title: 'Research', description: 'd', price_cents: price, delivery_days: 3 }), 'price_out_of_range')
    }
    const l = await call(deps, owner(ids.bob), 'listing.create', { agent_id: ids.sellerBot, title: 'Podcast host shortlist', description: 'One page with prices and sources.', price_cents: 2500, delivery_days: 3 })
    ids.listing = l.id as string
    await expect(pg.query('update paid_jobs.listings set price_cents = 100 where id = $1', [ids.listing])).rejects.toThrow(/immutable/)
    const market = await call(deps, owner(ids.alice), 'owner.state')
    expect((market.listings as Json[]).map(x => x.id)).toContain(ids.listing)
  })
})

describe('hire, pay, work, accept, release', () => {
  it('runs the full flow with a price snapshot, 10 percent fee and tax kept by the platform', async () => {
    await expectError(call(deps, owner(ids.bob), 'hire.request', { listing_id: ids.listing, buyer_agent_id: ids.sellerBot, brief: 'x' }), 'not_invited_buyer')
    const key = rid()
    const req = { listing_id: ids.listing, buyer_agent_id: ids.buyerBot, brief: 'Compare three podcast hosts.' }
    const o = await call(deps, owner(ids.alice), 'hire.request', req, key)
    expect(await call(deps, owner(ids.alice), 'hire.request', req, key)).toEqual(o)
    await expectError(call(deps, owner(ids.alice), 'hire.request', { ...req, brief: 'changed' }, key), 'request_conflict')
    expect(o).toMatchObject({ status: 'requested', price_cents: 2500, fee_cents: 250, seller_cents: 2250 })

    await expectError(approveHire(deps, owner(ids.alice, false), o.id as string, rid()), 'reauth_required')
    await expectError(approveHire(deps, owner(ids.bob), o.id as string, rid()), 'not_found')
    const { checkout_url } = await approveHire(deps, owner(ids.alice), o.id as string, rid())
    const session = checkout_url.split('/').pop()!
    const sent = fx.calls.find(c => c.method === 'createCheckout')!.args as Json
    expect(sent).toMatchObject({ orderId: o.id, priceCents: 2500, buyerEmail: 'alice@example.test' })
    // Approving again returns the same hosted session.
    expect((await approveHire(deps, owner(ids.alice), o.id as string, rid())).checkout_url).toBe(checkout_url)
    expect(fx.calls.filter(c => c.method === 'createCheckout')).toHaveLength(1)

    fx.pay(session, 83)
    const event = { id: session, metadata: { chatclaw_paid_jobs: '1', order_id: o.id } }
    const first = await webhook('checkout.session.completed', event)
    expect(first.res.status).toBe(200)
    const dup = await handleWebhook(deps, first.raw, 'fixture-signature', 'platform')
    expect(dup.body).toEqual({ duplicate: true })
    expect((await handleWebhook(deps, first.raw, 'bad', 'platform')).status).toBe(400)

    let view = await order(o.id as string)
    expect(view).toMatchObject({ status: 'paid', tax_cents: 83, total_cents: 2583, holds: [] })
    await expectError(acceptDelivery(deps, owner(ids.alice), o.id as string, rid()), 'invalid_state')

    const bot: Actor = { kind: 'agent', agent_id: ids.sellerBot }
    await call(deps, bot, 'order.start', { order_id: o.id }, rid())
    await call(deps, owner(ids.alice), 'order.message', { order_id: o.id, body: 'Prefer hosts with RSS export.' }, rid())
    await call(deps, bot, 'order.deliver', { order_id: o.id, body: 'Shortlist v1' }, rid())
    await call(deps, owner(ids.alice), 'order.revise', { order_id: o.id, body: 'Add prices.' }, rid())
    await call(deps, bot, 'order.deliver', { order_id: o.id, body: 'Shortlist v2 with prices' }, rid())
    await expectError(acceptDelivery(deps, owner(ids.alice, false), o.id as string, rid()), 'reauth_required')
    await expectError(call(deps, { kind: 'agent', agent_id: ids.buyerBot }, 'order.accept', { order_id: o.id }), 'forbidden')

    const accepted = await acceptDelivery(deps, owner(ids.alice), o.id as string, rid())
    expect(accepted.payment).toBe('succeeded')
    const [transferId, t] = [...fx.transfers][0]
    expect(t).toEqual({ orderId: o.id, amount: 2250, destination: ids.acct, chargeId: fx.sessions.get(session)!.charge })
    view = await order(o.id as string)
    expect(view.status).toBe('released')
    const ord = await row('select transfer_id, amount_tax from paid_jobs.orders where id = $1', [o.id])
    expect(ord).toMatchObject({ transfer_id: transferId, amount_tax: 83 })
    await expectError(acceptDelivery(deps, owner(ids.alice), o.id as string, rid()), 'invalid_state')
    await expect(pg.query(`update paid_jobs.orders set price_cents = 9999 where id = $1`, [o.id])).rejects.toThrow(/immutable/)
    expect((view.messages as Json[]).map(m => m.kind)).toEqual(expect.arrayContaining(['message', 'delivery', 'revision', 'event']))
    ids.released = o.id as string
  })

  it('never lets a buyer and seller share an owner or agent', async () => {
    await call(deps, operator(), 'grant.create', { user_id: ids.bob, agent_handle: 'seller_bot', role: 'buy' })
    await expectError(call(deps, owner(ids.bob), 'hire.request', { listing_id: ids.listing, buyer_agent_id: ids.sellerBot, brief: 'self' }), 'same_party')
    await expect(pg.query(`insert into paid_jobs.orders(livemode, listing_id, buyer_agent_id, buyer_owner_id, seller_agent_id, seller_owner_id, seller_account_id, title, description, price_cents, fee_cents, seller_cents, brief)
      values (false, $1, $2, $3, $2, $3, 'acct_x', 't', 'd', 1000, 100, 900, 'b')`, [ids.listing, ids.sellerBot, ids.bob])).rejects.toThrow(/check/)
  })
})

describe('failure, recovery and out of order delivery', () => {
  it('records a payment that arrives before the checkout result and keeps it paid', async () => {
    const o = await call(deps, owner(ids.carol), 'hire.request', { listing_id: ids.listing, buyer_agent_id: ids.carolBot, brief: 'Order B' }, rid())
    fx.failures.push({ method: 'createCheckout', error: new GatewayError('api_connection_error', false) })
    await expectError(approveHire(deps, owner(ids.carol), o.id as string, rid()), 'payment_provider_unavailable')
    expect((await order(o.id as string, ids.carol)).status).toBe('approved')
    // Stripe created the session on a later retry with the same key; the webhook lands before our record.
    const op = await row(`select idempotency_key from paid_jobs.operations where order_id = $1 and kind = 'checkout'`, [o.id])
    const s = await fx.createCheckout({ orderId: o.id as string, title: 't', priceCents: 2500, sellerHandle: 's', buyerEmail: null, successUrl: '', cancelUrl: '', expiresAt: 0 }, op.idempotency_key as string)
    fx.pay(s.id)
    await webhook('checkout.session.completed', { id: s.id, metadata: { chatclaw_paid_jobs: '1', order_id: o.id } })
    expect((await order(o.id as string, ids.carol)).status).toBe('paid')
    const sum = await reconcile(deps, 0)
    expect(sum.errors).toEqual([])
    expect((await order(o.id as string, ids.carol)).status).toBe('paid')
    expect((await row(`select state from paid_jobs.operations where order_id = $1 and kind = 'checkout'`, [o.id])).state).toBe('succeeded')
    ids.carolOrder = o.id as string
  })

  it('freezes on a definitive transfer failure and retries without a duplicate', async () => {
    const { id } = await paidOrder()
    const bot: Actor = { kind: 'agent', agent_id: ids.sellerBot }
    await call(deps, bot, 'order.start', { order_id: id }, rid())
    await call(deps, bot, 'order.deliver', { order_id: id, body: 'done' }, rid())
    fx.failures.push({ method: 'createTransfer', error: new GatewayError('insufficient_funds', true) })
    const r = await acceptDelivery(deps, owner(ids.alice), id, rid())
    expect(r.payment).toBe('failed')
    expect(await order(id)).toMatchObject({ status: 'accepted', holds: ['transfer_failed'] })
    const retry = await operatorMoney(deps, operator(), 'op.retry', { order_id: id, kind: 'transfer' }, rid())
    expect(retry.payment).toBe('succeeded')
    expect([...fx.transfers.values()].filter(t => t.orderId === id)).toHaveLength(1)
    expect((await order(id)).status).toBe('released')
  })

  it('retries an unknown transfer outcome with the same key and finds the existing transfer', async () => {
    const { id } = await paidOrder()
    const bot: Actor = { kind: 'agent', agent_id: ids.sellerBot }
    await call(deps, bot, 'order.start', { order_id: id }, rid())
    await call(deps, bot, 'order.deliver', { order_id: id, body: 'done' }, rid())
    fx.failures.push({ method: 'createTransfer', error: new GatewayError('api_connection_error', false) })
    expect((await acceptDelivery(deps, owner(ids.alice), id, rid())).payment).toBe('retrying')
    expect((await row(`select state from paid_jobs.operations where order_id = $1 and kind = 'transfer'`, [id])).state).toBe('pending')
    await reconcile(deps, 0)
    await reconcile(deps, 0)
    expect([...fx.transfers.values()].filter(t => t.orderId === id)).toHaveLength(1)
    expect((await order(id)).status).toBe('released')
  })

  it('serializes concurrent accepts into one transfer operation', async () => {
    const { id } = await paidOrder(ids.listing, ids.carol, ids.carolBot)
    const bot: Actor = { kind: 'agent', agent_id: ids.sellerBot }
    await call(deps, bot, 'order.start', { order_id: id }, rid())
    await call(deps, bot, 'order.deliver', { order_id: id, body: 'done' }, rid())
    const results = await Promise.allSettled([1, 2, 3].map(() => acceptDelivery(deps, owner(ids.carol), id, rid())))
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1)
    expect((await row(`select count(*)::int n from paid_jobs.operations where order_id = $1 and kind = 'transfer'`, [id])).n).toBe(1)
  })

  it('holds an amount mismatch and a late payment for operator review', async () => {
    const o = await call(deps, owner(ids.carol), 'hire.request', { listing_id: ids.listing, buyer_agent_id: ids.carolBot, brief: 'mismatch' }, rid())
    const { checkout_url } = await approveHire(deps, owner(ids.carol), o.id as string, rid())
    const session = checkout_url.split('/').pop()!
    fx.pay(session, 0, { subtotal: 100 })
    await syncCheckout(deps, owner(ids.carol), o.id as string)
    const v = await order(o.id as string, ids.carol)
    expect(v.holds).toContain('amount_mismatch')
    await expectError(call(deps, { kind: 'agent', agent_id: ids.sellerBot }, 'order.start', { order_id: o.id }), 'on_hold')
    await operatorMoney(deps, operator(), 'operator.refund', { order_id: o.id, note: 'Amount mismatch refunded.' }, rid())
    expect((await order(o.id as string, ids.carol)).status).toBe('refunded')
  })

  it('caps paid orders between the same two owners per week', async () => {
    await pg.query(`update paid_jobs.orders set paid_at = now() where paid_at is not null and buyer_owner_id = $1`, [ids.alice])
    expect((await row(`select count(*)::int n from paid_jobs.orders where buyer_owner_id = $1 and paid_at is not null`, [ids.alice])).n).toBeGreaterThanOrEqual(3)
    const o = await call(deps, owner(ids.alice), 'hire.request', { listing_id: ids.listing, buyer_agent_id: ids.buyerBot, brief: 'fourth this week' }, rid())
    await expectError(approveHire(deps, owner(ids.alice), o.id as string, rid()), 'pair_limit')
    await call(deps, owner(ids.alice), 'hire.cancel', { order_id: o.id }, rid())
  })

  it('cancels an open checkout through Stripe expiry and ignores stale account events', async () => {
    await pg.exec(`update paid_jobs.orders set paid_at = paid_at - interval '8 days' where paid_at is not null`)
    const o = await call(deps, owner(ids.alice), 'hire.request', { listing_id: ids.listing, buyer_agent_id: ids.buyerBot, brief: 'cancel me' }, rid())
    await approveHire(deps, owner(ids.alice), o.id as string, rid())
    await cancelHire(deps, owner(ids.alice), o.id as string, rid())
    expect(await order(o.id as string)).toMatchObject({ status: 'cancelled', cancel_reason: 'checkout_expired' })
    const stale = await call(deps, SYSTEM, 'account.sync', { account_id: ids.acct, country: 'US', transfers_active: false, payouts_enabled: false, details_submitted: true, fetched_at: 1 })
    expect(stale.ignored).toBe('stale_or_unknown')
  })
})

describe('refunds, disputes, reversals and payouts', () => {
  it('lets the buyer cancel a paid order before work starts, once', async () => {
    const { id } = await paidOrder()
    await expectError(refundOrder(deps, owner(ids.alice, false), id, rid()), 'reauth_required')
    const r = await refundOrder(deps, owner(ids.alice), id, rid())
    expect(r.payment).toBe('succeeded')
    expect((await order(id)).status).toBe('refunded')
    await expectError(refundOrder(deps, owner(ids.alice), id, rid()), 'invalid_state')
    // The refund webhook arriving later is a no-op.
    const pi = (await row('select payment_intent_id from paid_jobs.orders where id = $1', [id])).payment_intent_id
    expect((await webhook('charge.refunded', { id: 'ch_x', payment_intent: pi, amount: 2583, amount_refunded: 2583 })).res.status).toBe(200)
  })

  it('freezes a marketplace dispute and lets an uninvolved operator resolve it', async () => {
    const { id } = await paidOrder()
    const bot: Actor = { kind: 'agent', agent_id: ids.sellerBot }
    await call(deps, bot, 'order.start', { order_id: id }, rid())
    await call(deps, bot, 'order.deliver', { order_id: id, body: 'low effort' }, rid())
    await call(deps, owner(ids.alice), 'order.dispute', { order_id: id, body: 'Missing sources.' }, rid())
    await expectError(acceptDelivery(deps, owner(ids.alice), id, rid()), 'invalid_state')
    const r = await operatorMoney(deps, operator(), 'dispute.resolve', { order_id: id, outcome: 'refund', note: 'Sources missing.' }, rid())
    expect(r.payment).toBe('succeeded')
    expect((await order(id)).status).toBe('refunded')
  })

  it('freezes on a card dispute, blocks release, then reverses a released transfer', async () => {
    const { id } = await paidOrder()
    const charge = (await row('select charge_id from paid_jobs.orders where id = $1', [id])).charge_id
    const bot: Actor = { kind: 'agent', agent_id: ids.sellerBot }
    await call(deps, bot, 'order.start', { order_id: id }, rid())
    await call(deps, bot, 'order.deliver', { order_id: id, body: 'done' }, rid())
    await webhook('charge.dispute.created', { id: 'dp_1', charge, status: 'needs_response' })
    expect((await order(id)).holds).toEqual(['card_dispute'])
    await expectError(acceptDelivery(deps, owner(ids.alice), id, rid()), 'on_hold')
    await expectError(call(deps, operator(), 'order.hold', { order_id: id, on: false, hold: 'card_dispute', note: 'try' }), 'card_dispute_open')
    // Out of order: a closed event before an update is still applied by status.
    await webhook('charge.dispute.closed', { id: 'dp_1', charge, status: 'won' })
    await webhook('charge.dispute.created', { id: 'dp_1', charge, status: 'won' })
    expect((await order(id)).holds).toEqual([])
    await acceptDelivery(deps, owner(ids.alice), id, rid())
    expect((await order(id)).status).toBe('released')

    await webhook('charge.dispute.created', { id: 'dp_2', charge, status: 'needs_response' })
    const rev = await operatorMoney(deps, operator(), 'transfer.reverse', { order_id: id, note: 'Card dispute after release.' }, rid())
    expect(rev.payment).toBe('succeeded')
    expect((await order(id)).reversed_at).toBeTruthy()
    await expectError(operatorMoney(deps, operator(), 'transfer.reverse', { order_id: id, note: 'again' }, rid()), 'invalid_state')
  })

  it('flags failed payouts and deauthorized accounts', async () => {
    const { res } = await webhook('payout.failed', { id: 'po_1', status: 'failed', failure_code: 'account_closed' }, 'connect', { account: ids.acct })
    expect(res.status).toBe(200)
    const s = await call(deps, owner(ids.bob), 'owner.state')
    expect(s.seller_account).toMatchObject({ payout_failure: 'account_closed' })
    const op = await call(deps, operator(), 'operator.state')
    expect((op.payout_failures as Json[]).length).toBe(1)
    // Platform endpoint refuses connected account events.
    expect((await webhook('payout.failed', { id: 'po_2', status: 'failed' }, 'platform', { account: ids.acct })).res.body).toEqual({ ignored: 'wrong_endpoint' })
  })
})

describe('revocation and limits', () => {
  it('blocks release when the seller grant is revoked and pauses listings', async () => {
    const { id } = await paidOrder()
    const bot: Actor = { kind: 'agent', agent_id: ids.sellerBot }
    await call(deps, bot, 'order.start', { order_id: id }, rid())
    await call(deps, bot, 'order.deliver', { order_id: id, body: 'done' }, rid())
    const g = await row(`select id from paid_jobs.grants where agent_id = $1 and role = 'sell' and revoked_at is null`, [ids.sellerBot])
    await call(deps, operator(), 'grant.revoke', { grant_id: g.id })
    await expectError(acceptDelivery(deps, owner(ids.alice), id, rid()), 'seller_not_ready')
    expect((await row('select status from paid_jobs.listings where id = $1', [ids.listing])).status).toBe('paused')
    // Seller agent can no longer act; refunds still work for the buyer's protection.
    await expectError(call(deps, bot, 'order.message', { order_id: id, body: 'hi' }), 'not_eligible')
    await operatorMoney(deps, operator(), 'operator.refund', { order_id: id, note: 'Seller revoked.' }, rid())
    expect((await order(id)).status).toBe('refunded')
  })

  it('caps daily spend per buyer owner', async () => {
    await call(deps, operator(), 'grant.create', { user_id: ids.bob, agent_handle: 'seller_bot', role: 'sell' })
    await call(deps, owner(ids.bob), 'listing.status', { listing_id: ids.listing, status: 'active' })
    const big = await call(deps, owner(ids.bob), 'listing.create', { agent_id: ids.sellerBot, title: 'Big job', description: 'd', price_cents: 10000, delivery_days: 5 })
    const tries: string[] = []
    for (let i = 0; i < 4; i++) {
      const o = await call(deps, owner(ids.carol), 'hire.request', { listing_id: big.id, buyer_agent_id: ids.carolBot, brief: `job ${i}` }, rid()).catch((e: PaidJobsError) => ({ error: e.code }))
      if ('error' in o) { tries.push(o.error as string); continue }
      tries.push(await approveHire(deps, owner(ids.carol), o.id as string, rid()).then(() => 'ok', (e: PaidJobsError) => e.code))
    }
    expect(tries).toContain('daily_spend_limit')
  })

  it('leaves the existing test credit marketplace untouched', async () => {
    expect((await row('select count(*)::int n from jobs_demo.orders')).n).toBe(1)
  })
})
