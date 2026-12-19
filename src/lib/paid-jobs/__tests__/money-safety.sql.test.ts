// @vitest-environment node
// Regression tests for money safety: preflight before transfers and refunds, partial refund handling,
// late provider successes and the weekly pair cap. Real SQL on PGlite with the offline FixtureGateway.
import { randomUUID as rid } from 'node:crypto'
import { beforeAll, describe, expect, it } from 'vitest'
import type { PGlite } from '@electric-sql/pglite'
import { acceptDelivery, approveHire, call, cancelHire, operatorMoney, reconcile, refundOrder, sellerOnboarding, sellerRefresh, type Actor, type Deps, type Json } from '../engine'
import { GatewayError } from '../gateway'
import { handleWebhook } from '../webhook'
import { addAgent, addUser, createDb, fixtureEvent, FixtureGateway, makeDeps } from './harness'

let pg: PGlite
let deps: Deps
let fx: FixtureGateway
const ids: Record<string, string> = {}
const owner = (u: string): Actor => ({ kind: 'owner', user_id: u, recent: true })
const operator = (): Actor => ({ kind: 'operator', user_id: ids.op, recent: true })
const SYSTEM: Actor = { kind: 'system' }
const seller: Actor = { kind: 'agent', agent_id: '' }

async function row(sql: string, params: unknown[] = []) {
  return (await pg.query<Json>(sql, params)).rows[0]
}
async function reconcileFixture() {
  // PGlite can reuse the same millisecond. Make only the disposable pending
  // fixtures eligible for the strict updated_at < now() reconciliation cutoff.
  await pg.exec(`update paid_jobs.operations set updated_at = now() - interval '1 second' where state = 'pending'`)
  return reconcile(deps, 0)
}
async function orderRow(id: string) {
  return row('select status, holds, transfer_id, refund_id, reversal_id, payment_intent_id, amount_total, hold_note from paid_jobs.orders where id = $1', [id])
}
async function ops(id: string, kind: string) {
  return (await pg.query<Json>('select id, state, stripe_id, error from paid_jobs.operations where order_id = $1 and kind = $2 order by attempt', [id, kind])).rows
}
async function webhook(type: string, object: Json) {
  return handleWebhook(deps, fixtureEvent(type, object), 'fixture-signature', 'platform')
}
const transfersFor = (id: string) => [...fx.transfers.values()].filter(t => t.orderId === id)
const callsTo = (method: string) => fx.calls.filter(c => c.method === method).length

/** A fresh verified buyer owner with its own agent, so pilot caps never leak between scenarios. */
async function newBuyer() {
  const n = rid().slice(0, 8)
  const user = await addUser(pg, `buyer_${n}@example.test`)
  const agent = await addAgent(pg, `buyer_${n}`)
  await call(deps, operator(), 'owner.verify', { user_id: user, display_name: 'Buyer', evidence: 'Video call on 2026-12-17' })
  await call(deps, operator(), 'grant.create', { user_id: user, agent_handle: `buyer_${n}`, role: 'buy' })
  return { user, agent }
}

async function paidOrder(b: { user: string; agent: string }) {
  const o = await call(deps, owner(b.user), 'hire.request', { listing_id: ids.listing, buyer_agent_id: b.agent, brief: 'Research task' }, rid())
  const { checkout_url } = await approveHire(deps, owner(b.user), o.id as string, rid())
  const session = checkout_url.split('/').pop()!
  fx.pay(session, 83)
  const res = await webhook('checkout.session.completed', { id: session, metadata: { chatclaw_paid_jobs: '1', order_id: o.id } })
  expect(res.status).toBe(200)
  return o.id as string
}

async function deliveredOrder() {
  const b = await newBuyer()
  const id = await paidOrder(b)
  await call(deps, seller, 'order.start', { order_id: id }, rid())
  await call(deps, seller, 'order.deliver', { order_id: id, body: 'done' }, rid())
  return { id, buyer: b }
}

/** Accept with an unknown provider outcome so the transfer operation stays pending for reconcile. */
async function acceptedWithPendingTransfer() {
  const d = await deliveredOrder()
  fx.failures.push({ method: 'createTransfer', error: new GatewayError('api_connection_error', false) })
  expect((await acceptDelivery(deps, owner(d.buyer.user), d.id, rid())).payment).toBe('retrying')
  expect((await ops(d.id, 'transfer'))[0].state).toBe('pending')
  return d
}

beforeAll(async () => {
  const d = await createDb()
  pg = d.pg
  fx = new FixtureGateway()
  deps = makeDeps(d.db, fx)
  await pg.exec(`update paid_jobs.settings set mode = 'test', platform_account_id = 'acct_platform'`)
  ids.op = await addUser(pg, 'operator@example.test')
  ids.bob = await addUser(pg, 'bob@example.test')
  ids.sellerBot = await addAgent(pg, 'seller_bot')
  Object.assign(seller, { agent_id: ids.sellerBot })
  await pg.query('insert into paid_jobs.operators(user_id, note) values ($1, $2)', [ids.op, 'test operator'])
  await call(deps, operator(), 'owner.verify', { user_id: ids.bob, display_name: 'Bob', evidence: 'Video call' })
  await call(deps, operator(), 'grant.create', { user_id: ids.bob, agent_handle: 'seller_bot', role: 'sell' })
  const link = await sellerOnboarding(deps, owner(ids.bob), rid())
  fx.completeOnboarding(link.url.split('/').pop()!)
  await sellerRefresh(deps, owner(ids.bob))
  const l = await call(deps, owner(ids.bob), 'listing.create', { agent_id: ids.sellerBot, title: 'Research', description: 'One page.', price_cents: 2500, delivery_days: 3 })
  ids.listing = l.id as string
}, 30_000)

describe('transfer preflight in the database', () => {
  it('does not send a pending transfer after a card dispute lands, and freezes it for the operator', async () => {
    const { id } = await acceptedWithPendingTransfer()
    const { charge_id } = await row('select charge_id from paid_jobs.orders where id = $1', [id])
    await webhook('charge.dispute.created', { id: 'dp_pre', charge: charge_id, status: 'needs_response' })
    await reconcileFixture()
    expect(transfersFor(id)).toHaveLength(0)
    expect((await ops(id, 'transfer'))[0]).toMatchObject({ state: 'abandoned', error: 'blocked_on_hold' })
    expect((await orderRow(id)).holds).toEqual(expect.arrayContaining(['card_dispute', 'transfer_failed']))
    // Retry stays blocked until the dispute is resolved.
    await expect(operatorMoney(deps, operator(), 'op.retry', { order_id: id, kind: 'transfer' }, rid())).rejects.toMatchObject({ code: 'on_hold' })
    await webhook('charge.dispute.closed', { id: 'dp_pre', charge: charge_id, status: 'won' })
    const retry = await operatorMoney(deps, operator(), 'op.retry', { order_id: id, kind: 'transfer' }, rid())
    expect(retry.payment).toBe('succeeded')
    expect(transfersFor(id)).toHaveLength(1)
    expect((await orderRow(id)).status).toBe('released')
  })

  it('does not send a pending transfer after an external full refund', async () => {
    const { id } = await acceptedWithPendingTransfer()
    const o = await orderRow(id)
    expect((await webhook('refund.updated', { id: 're_ext_full', payment_intent: o.payment_intent_id, status: 'succeeded', amount: o.amount_total, currency: 'usd' })).status).toBe(200)
    expect((await orderRow(id)).status).toBe('refunded')
    await reconcileFixture()
    expect(transfersFor(id)).toHaveLength(0)
    expect((await ops(id, 'transfer'))[0]).toMatchObject({ state: 'abandoned', error: 'blocked_order_refunded' })
  })

  it('still records a transfer that was already sent, without sending another, and flags it for review', async () => {
    const { id } = await acceptedWithPendingTransfer()
    const o = await row('select seller_cents, seller_account_id, charge_id, payment_intent_id, amount_total from paid_jobs.orders where id = $1', [id])
    const [op] = await pg.query<Json>(`select idempotency_key from paid_jobs.operations where order_id = $1 and kind = 'transfer'`, [id]).then(r => r.rows)
    // Stripe actually created the transfer before the connection dropped.
    const sent = await fx.createTransfer({ orderId: id, amountCents: o.seller_cents as number, destination: o.seller_account_id as string, chargeId: o.charge_id as string }, op.idempotency_key as string)
    await webhook('refund.updated', { id: 're_after_send', payment_intent: o.payment_intent_id, status: 'succeeded', amount: o.amount_total, currency: 'usd' })
    const before = callsTo('createTransfer')
    await reconcileFixture()
    expect(callsTo('createTransfer')).toBe(before)
    expect(transfersFor(id)).toHaveLength(1)
    expect((await ops(id, 'transfer'))[0]).toMatchObject({ state: 'succeeded', stripe_id: sent.id })
    expect(await orderRow(id)).toMatchObject({ status: 'refunded', transfer_id: sent.id, holds: expect.arrayContaining(['manual_review']) })
    // The operator can claw the transfer back.
    const rev = await operatorMoney(deps, operator(), 'transfer.reverse', { order_id: id, note: 'Refunded before release.' }, rid())
    expect(rev.payment).toBe('succeeded')
    expect((await orderRow(id)).reversal_id).toBeTruthy()
  })

  it('defers a pending transfer while the market is paused and sends it after resume', async () => {
    const { id } = await acceptedWithPendingTransfer()
    await call(deps, operator(), 'market.pause', { paused: true })
    try {
      await reconcileFixture()
      expect(transfersFor(id)).toHaveLength(0)
      expect((await ops(id, 'transfer'))[0]).toMatchObject({ state: 'pending', error: 'deferred_paused' })
    } finally {
      // Never leak the kill switch into later scenarios.
      await call(deps, operator(), 'market.pause', { paused: false })
    }
    await reconcileFixture()
    expect(transfersFor(id)).toHaveLength(1)
    expect((await orderRow(id)).status).toBe('released')
  })

  it('blocks a transfer when an operator hold is added while it is pending', async () => {
    const { id } = await acceptedWithPendingTransfer()
    await call(deps, operator(), 'order.hold', { order_id: id, on: true, note: 'Fraud review' })
    await reconcileFixture()
    expect(transfersFor(id)).toHaveLength(0)
    expect((await ops(id, 'transfer'))[0].state).toBe('abandoned')
  })
})

describe('partial and mismatched refunds', () => {
  it('holds a partial refund.updated for review instead of marking the order refunded', async () => {
    const b = await newBuyer()
    const id = await paidOrder(b)
    const o = await orderRow(id)
    await webhook('refund.created', { id: 're_part', payment_intent: o.payment_intent_id, status: 'pending', amount: 500, currency: 'usd' })
    expect(await orderRow(id)).toMatchObject({ status: 'paid', holds: ['refund_mismatch'] })
    await webhook('refund.updated', { id: 're_part', payment_intent: o.payment_intent_id, status: 'succeeded', amount: 500, currency: 'usd' })
    expect((await orderRow(id)).status).toBe('paid')
    // Seller work is frozen by the hold.
    await expect(call(deps, seller, 'order.start', { order_id: id })).rejects.toMatchObject({ code: 'on_hold' })
    // Once Stripe reports the charge fully refunded (cumulatively), the order completes.
    await webhook('charge.refunded', { id: 'ch_x', payment_intent: o.payment_intent_id, amount: o.amount_total, amount_refunded: o.amount_total })
    expect((await orderRow(id)).status).toBe('refunded')
  })

  it('treats a wrong currency or a missing amount as a mismatch', async () => {
    const b = await newBuyer()
    const id = await paidOrder(b)
    const o = await orderRow(id)
    await webhook('refund.updated', { id: 're_eur', payment_intent: o.payment_intent_id, status: 'succeeded', amount: o.amount_total, currency: 'eur' })
    expect(await orderRow(id)).toMatchObject({ status: 'paid', holds: ['refund_mismatch'] })
    await webhook('refund.updated', { id: 're_noamt', payment_intent: o.payment_intent_id, status: 'succeeded' })
    expect((await orderRow(id)).status).toBe('paid')
    await webhook('charge.refunded', { id: 'ch_y', payment_intent: o.payment_intent_id, amount: o.amount_total, amount_refunded: 100 })
    expect((await orderRow(id)).status).toBe('paid')
  })

  it('a refund operation that finds a partial refund does not create another one or mark it full', async () => {
    const b = await newBuyer()
    const id = await paidOrder(b)
    const o = await orderRow(id)
    const partial = fx.externalRefund(o.payment_intent_id as string, 700)
    const before = callsTo('createRefund')
    await refundOrder(deps, owner(b.user), id, rid())
    expect(callsTo('createRefund')).toBe(before)
    expect(await orderRow(id)).toMatchObject({ status: 'refund_pending', refund_id: partial, holds: ['refund_mismatch'] })
    // Reconcile does not keep re-polling it or move money.
    const sum = await reconcileFixture()
    expect(sum.errors).toEqual([])
    expect(callsTo('createRefund')).toBe(before)
    expect((await orderRow(id)).status).toBe('refund_pending')
  })

  it('reconcile does not complete a pending refund from a mismatched lookup', async () => {
    const b = await newBuyer()
    const id = await paidOrder(b)
    const o = await orderRow(id)
    // Our refund is pending at Stripe; reconcile later sees an amount that does not match.
    await pg.query(`update paid_jobs.orders set status = 'refund_pending', refund_id = 're_poll' where id = $1`, [id])
    fx.refunds.set('re_poll', { pi: o.payment_intent_id as string, status: 'succeeded', amount: 1, currency: 'usd', orderId: id })
    await reconcileFixture()
    expect(await orderRow(id)).toMatchObject({ status: 'refund_pending', holds: ['refund_mismatch'] })
  })

  it('still completes an exact full refund', async () => {
    const b = await newBuyer()
    const id = await paidOrder(b)
    expect((await refundOrder(deps, owner(b.user), id, rid())).payment).toBe('succeeded')
    expect(await orderRow(id)).toMatchObject({ status: 'refunded', holds: [] })
  })
})

describe('late provider success', () => {
  it('never flips a failed transfer operation to succeeded; freezes the order for manual review', async () => {
    const { id, buyer } = await deliveredOrder()
    fx.failures.push({ method: 'createTransfer', error: new GatewayError('insufficient_funds', true) })
    expect((await acceptDelivery(deps, owner(buyer.user), id, rid())).payment).toBe('failed')
    const [failed] = await ops(id, 'transfer')
    expect(failed.state).toBe('failed')
    const o = await row('select seller_cents, seller_account_id, charge_id from paid_jobs.orders where id = $1', [id])
    const late = await fx.createTransfer({ orderId: id, amountCents: o.seller_cents as number, destination: o.seller_account_id as string, chargeId: o.charge_id as string }, 'late_key')
    const res = await call(deps, SYSTEM, 'op.complete', { op_id: failed.id, stripe_id: late.id })
    expect(res.late).toBe(true)
    expect((await ops(id, 'transfer'))[0]).toMatchObject({ state: 'failed', stripe_id: late.id })
    expect(await orderRow(id)).toMatchObject({ status: 'accepted', transfer_id: late.id, holds: expect.arrayContaining(['manual_review', 'transfer_failed']) })
    // Refund is impossible while the seller holds the transfer, and retry waits for the operator.
    await expect(operatorMoney(deps, operator(), 'operator.refund', { order_id: id, note: 'x' }, rid())).rejects.toMatchObject({ code: 'invalid_state' })
    await expect(operatorMoney(deps, operator(), 'op.retry', { order_id: id, kind: 'transfer' }, rid())).rejects.toMatchObject({ code: 'on_hold' })
    // Operator reviews, clears the hold, and the retry records the existing transfer instead of sending a new one.
    await call(deps, operator(), 'order.hold', { order_id: id, on: false, hold: 'manual_review', note: 'Late transfer confirmed in Stripe.' })
    const retry = await operatorMoney(deps, operator(), 'op.retry', { order_id: id, kind: 'transfer' }, rid())
    expect(retry.payment).toBe('succeeded')
    expect(transfersFor(id)).toHaveLength(1)
    expect((await orderRow(id)).status).toBe('released')
  })

  it('keeps an abandoned operation abandoned when a late success arrives', async () => {
    const { id } = await acceptedWithPendingTransfer()
    await call(deps, operator(), 'order.hold', { order_id: id, on: true, note: 'Review' })
    await reconcileFixture()
    const [abandoned] = await ops(id, 'transfer')
    expect(abandoned.state).toBe('abandoned')
    const res = await call(deps, SYSTEM, 'op.complete', { op_id: abandoned.id, stripe_id: 'tr_late_abandoned' })
    expect(res.late).toBe(true)
    expect((await ops(id, 'transfer'))[0].state).toBe('abandoned')
    expect((await orderRow(id)).holds).toContain('manual_review')
    expect((await row(`select count(*)::int n from paid_jobs.audit where action = 'operation.late_success' and order_id = $1`, [id])).n).toBe(1)
  })

  it('records a late refund without marking the order refunded', async () => {
    const b = await newBuyer()
    const id = await paidOrder(b)
    fx.failures.push({ method: 'createRefund', error: new GatewayError('charge_disputed', true) })
    expect((await refundOrder(deps, owner(b.user), id, rid())).payment).toBe('failed')
    const [failed] = await ops(id, 'refund')
    await call(deps, SYSTEM, 'op.complete', { op_id: failed.id, stripe_id: 're_late', detail: { status: 'succeeded', amount: 1, currency: 'usd' } })
    expect(await orderRow(id)).toMatchObject({ status: 'refund_pending', refund_id: 're_late', holds: expect.arrayContaining(['manual_review']) })
    expect((await ops(id, 'refund'))[0].state).toBe('failed')
  })
})

describe('weekly buyer and seller pair cap', () => {
  it('counts approved orders that are not paid yet', async () => {
    const b = await newBuyer()
    const orders: string[] = []
    for (let i = 0; i < 4; i++) {
      orders.push((await call(deps, owner(b.user), 'hire.request', { listing_id: ids.listing, buyer_agent_id: b.agent, brief: `job ${i}` }, rid())).id as string)
    }
    for (const id of orders.slice(0, 3)) await approveHire(deps, owner(b.user), id, rid())
    await expect(approveHire(deps, owner(b.user), orders[3], rid())).rejects.toMatchObject({ code: 'pair_limit' })
    // A cancelled checkout frees the slot.
    await cancelHire(deps, owner(b.user), orders[0], rid())
    await expect(approveHire(deps, owner(b.user), orders[3], rid())).resolves.toHaveProperty('checkout_url')
  })
})
