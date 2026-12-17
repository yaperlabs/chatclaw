// Orchestrates durable operations: the database records intent atomically, then the server
// calls Stripe with the operation's idempotency key, then records the result. Anything that
// stops halfway stays 'pending' and is retried with the same key by reconcile().
import { classify, type CheckoutSnapshot, type Gateway } from './gateway'

export type Json = Record<string, unknown>
export type Db = (action: string, args: Json) => Promise<Json>
export type Actor =
  | { kind: 'owner'; user_id: string; recent: boolean }
  | { kind: 'operator'; user_id: string; recent: boolean }
  | { kind: 'agent'; agent_id: string }
  | { kind: 'system' }
export type Deps = { db: Db; gateway: Gateway; livemode: boolean; platformAccountId: string; siteUrl: string }

export class PaidJobsError extends Error {
  constructor(public code: string, public status = 409) {
    super(code)
    this.name = 'PaidJobsError'
  }
}

const SYSTEM: Actor = { kind: 'system' }

export type Op = {
  id: string; kind: 'account' | 'checkout' | 'transfer' | 'refund' | 'reversal'; key: string; attempt: number
  state: string; stripe_id: string | null; created_at: string; order_id: string | null; owner_id: string | null
  title?: string; price_cents?: number; seller_cents?: number; seller_account_id?: string; charge_id?: string | null
  payment_intent_id?: string | null; transfer_id?: string | null; buyer_email?: string | null; seller_handle?: string; email?: string | null
}

export async function call(deps: Deps, actor: Actor, action: string, args: Json = {}, requestId?: string): Promise<Json> {
  const res = await deps.db(action, {
    ...args,
    actor,
    livemode: deps.livemode,
    platform: deps.platformAccountId,
    ...(requestId ? { request_id: requestId } : {}),
  })
  if (!res || typeof res !== 'object') throw new PaidJobsError('database_unavailable', 503)
  if (typeof res.error === 'string') throw new PaidJobsError(res.error, errorStatus(res.error))
  return res
}

function errorStatus(code: string) {
  if (code === 'reauth_required') return 401
  if (code === 'forbidden' || code === 'owner_required' || code.startsWith('not_invited') || code === 'not_eligible' || code === 'operator_is_party') return 403
  if (code === 'not_found') return 404
  if (code.startsWith('invalid') || code === 'price_out_of_range') return 422
  if (code === 'disabled') return 404
  if (code === 'mode_mismatch' || code === 'platform_mismatch') return 503
  if (code === 'rate_limited' || code.endsWith('_limit') || code === 'too_many_open_orders') return 429
  return 409
}

/** The configured key must belong to the pinned platform account. */
export async function ensurePlatform(deps: Deps) {
  let id: string
  try { id = await deps.gateway.platformAccountId() } catch { throw new PaidJobsError('payment_provider_unavailable', 503) }
  if (id !== deps.platformAccountId) throw new PaidJobsError('platform_mismatch', 503)
}

const DAY_MS = 24 * 60 * 60 * 1000

export async function runOp(deps: Deps, op: Op, opts: { recover?: boolean } = {}): Promise<Json> {
  await ensurePlatform(deps)
  const g = deps.gateway
  let stripeId: string | null = null
  let detail: Json = {}
  try {
    switch (op.kind) {
      case 'account':
        if (opts.recover || op.attempt > 1) stripeId = await g.findAccount(op.owner_id!)
        stripeId ??= (await g.createAccount({ ownerId: op.owner_id!, email: op.email ?? null }, op.key)).id
        break
      case 'checkout': {
        if (opts.recover && Date.now() - Date.parse(op.created_at) > DAY_MS - 60 * 60 * 1000) {
          // Too old to replay safely. Any session from it has expired; webhooks still record a late payment.
          return await call(deps, SYSTEM, 'op.fail', { op_id: op.id, error: 'stale_checkout', state: 'abandoned' })
        }
        const s = await g.createCheckout({
          orderId: op.order_id!, title: op.title!, priceCents: op.price_cents!, sellerHandle: op.seller_handle ?? 'agent',
          buyerEmail: op.buyer_email ?? null,
          successUrl: `${deps.siteUrl}/jobs/paid?order=${op.order_id}&checkout=success`,
          cancelUrl: `${deps.siteUrl}/jobs/paid?order=${op.order_id}&checkout=cancel`,
          expiresAt: Math.floor(Date.parse(op.created_at) / 1000) + 60 * 60,
        }, op.key)
        stripeId = s.id
        detail = { url: s.url, expires_at: s.expiresAt }
        break
      }
      case 'transfer': {
        // Always look first: never create a second transfer for an order. An existing transfer is
        // recorded whatever the order state now is; the database flags it for review if needed.
        stripeId = await g.findTransfer(op.order_id!)
        if (!stripeId) {
          if (!op.charge_id || !op.seller_account_id || !op.seller_cents) throw new PaidJobsError('transfer_inputs_missing', 500)
          const gate = await preflight(deps, op)
          if (gate) return gate
          stripeId = (await g.createTransfer({ orderId: op.order_id!, amountCents: op.seller_cents, destination: op.seller_account_id, chargeId: op.charge_id }, op.key)).id
        }
        break
      }
      case 'refund': {
        if (!op.payment_intent_id) throw new PaidJobsError('refund_inputs_missing', 500)
        // Any live refund (ours, partial or external) stops a new one; the database checks its amount.
        let r = await g.findRefund(op.payment_intent_id, op.order_id ?? undefined)
        if (!r) {
          const gate = await preflight(deps, op)
          if (gate) return gate
          r = await g.createRefund({ orderId: op.order_id!, paymentIntentId: op.payment_intent_id }, op.key)
        }
        stripeId = r.id
        detail = { status: r.status, amount: r.amount, currency: r.currency }
        break
      }
      case 'reversal':
        if (!op.transfer_id) throw new PaidJobsError('reversal_inputs_missing', 500)
        stripeId = (await g.findReversal(op.transfer_id)) ?? (await g.reverseTransfer({ orderId: op.order_id!, transferId: op.transfer_id }, op.key)).id
        break
    }
  } catch (err) {
    if (err instanceof PaidJobsError) throw err
    const ge = classify(err)
    if (ge.definitive) {
      await call(deps, SYSTEM, 'op.fail', { op_id: op.id, error: ge.code })
      throw new PaidJobsError('payment_provider_rejected', 502)
    }
    throw new PaidJobsError('payment_provider_unavailable', 503)
  }
  return call(deps, SYSTEM, 'op.complete', { op_id: op.id, stripe_id: stripeId, detail })
}

/**
 * Recheck the order under a database lock right before money leaves. Returns null to go ahead, or the
 * database result when the operation was deferred (market paused) or abandoned (state or holds changed).
 */
async function preflight(deps: Deps, op: Op): Promise<Json | null> {
  const p = await call(deps, SYSTEM, 'op.preflight', { op_id: op.id })
  return p.proceed === true ? null : p
}

function paymentState(done: Json) {
  if (done.late || done.review) return 'manual_review'
  if (done.deferred) return 'deferred'
  if (done.blocked) return 'blocked'
  return (done.op as Op | undefined)?.state ?? 'succeeded'
}

/** Run an operation returned by the database, reporting the money step without failing the recorded action. */
async function follow(deps: Deps, res: Json) {
  const op = res.op as Op | undefined
  if (!op || op.state !== 'pending') return { ...res, payment: op ? op.state : undefined }
  try {
    const done = await runOp(deps, op)
    return { ...res, op: done.op, payment: paymentState(done) }
  } catch (err) {
    if (err instanceof PaidJobsError && (err.code === 'payment_provider_unavailable' || err.code === 'payment_provider_rejected')) {
      return { ...res, payment: err.code === 'payment_provider_rejected' ? 'failed' : 'retrying' }
    }
    throw err
  }
}

// ---------------------------------------------------------------------------------------------
// Owner flows
// ---------------------------------------------------------------------------------------------
export async function approveHire(deps: Deps, actor: Actor, orderId: string, requestId: string) {
  const res = await call(deps, actor, 'hire.approve', { order_id: orderId }, requestId)
  if (typeof res.checkout_url === 'string') return { checkout_url: res.checkout_url }
  const op = res.op as Op
  if (op.state === 'pending') await runOp(deps, op)
  // State based lookup returns the stored hosted Checkout URL.
  const again = await call(deps, actor, 'hire.approve', { order_id: orderId })
  if (typeof again.checkout_url !== 'string') throw new PaidJobsError('checkout_unavailable', 503)
  return { checkout_url: again.checkout_url }
}

export async function applyCheckout(deps: Deps, snap: CheckoutSnapshot) {
  if (!snap.ours || !snap.orderId || snap.livemode !== deps.livemode) return { ignored: 'not_ours' }
  if (snap.paymentStatus === 'paid') {
    return call(deps, SYSTEM, 'payment.record', {
      order_id: snap.orderId, session_id: snap.id, payment_intent_id: snap.paymentIntentId, charge_id: snap.chargeId,
      amount_subtotal: snap.amountSubtotal, amount_tax: snap.amountTax, amount_total: snap.amountTotal,
      currency: snap.currency, payment_status: snap.paymentStatus,
    })
  }
  if (snap.status === 'expired') return call(deps, SYSTEM, 'checkout.expired', { order_id: snap.orderId, session_id: snap.id })
  return { ignored: 'not_final' }
}

export async function cancelHire(deps: Deps, actor: Actor, orderId: string, requestId: string) {
  const res = await call(deps, actor, 'hire.cancel', { order_id: orderId }, requestId)
  if (typeof res.expire_session !== 'string') return res
  await ensurePlatform(deps)
  const snap = await deps.gateway.expireCheckout(res.expire_session).catch(err => { throw new PaidJobsError(classify(err).definitive ? 'payment_provider_rejected' : 'payment_provider_unavailable', 503) })
  await applyCheckout(deps, snap)
  if (snap.paymentStatus === 'paid') throw new PaidJobsError('already_paid')
  return { ok: true }
}

export async function syncCheckout(deps: Deps, actor: Actor, orderId: string) {
  const info = await call(deps, actor, 'checkout.info', { order_id: orderId })
  if (typeof info.session_id !== 'string') return { ok: true }
  await ensurePlatform(deps)
  const snap = await deps.gateway.getCheckout(info.session_id).catch(() => { throw new PaidJobsError('payment_provider_unavailable', 503) })
  await applyCheckout(deps, snap)
  return { ok: true }
}

export async function acceptDelivery(deps: Deps, actor: Actor, orderId: string, requestId: string) {
  return follow(deps, await call(deps, actor, 'order.accept', { order_id: orderId }, requestId))
}

export async function refundOrder(deps: Deps, actor: Actor, orderId: string, requestId: string) {
  return follow(deps, await call(deps, actor, 'order.refund', { order_id: orderId }, requestId))
}

export async function sellerOnboarding(deps: Deps, actor: Actor, requestId: string) {
  const res = await call(deps, actor, 'seller.begin', {}, requestId)
  let account = typeof res.account_id === 'string' ? res.account_id : null
  if (!account) {
    const op = res.op as Op
    const done = op.state === 'pending' ? await runOp(deps, op) : { op }
    account = (done.op as Op).stripe_id
    if (!account) account = ((await call(deps, actor, 'seller.account')).account_id as string) ?? null
  }
  if (!account) throw new PaidJobsError('account_unavailable', 503)
  await ensurePlatform(deps)
  try {
    const url = await deps.gateway.onboardingLink(account, `${deps.siteUrl}/jobs/paid?onboarding=refresh`, `${deps.siteUrl}/jobs/paid?onboarding=return`)
    return { url }
  } catch { throw new PaidJobsError('payment_provider_unavailable', 503) }
}

export async function sellerRefresh(deps: Deps, actor: Actor) {
  const res = await call(deps, actor, 'seller.account')
  if (typeof res.account_id !== 'string') return { ok: true, connected: false }
  await ensurePlatform(deps)
  const a = await deps.gateway.getAccount(res.account_id).catch(() => { throw new PaidJobsError('payment_provider_unavailable', 503) })
  return syncAccount(deps, a)
}

export async function sellerDashboard(deps: Deps, actor: Actor) {
  const res = await call(deps, actor, 'seller.account')
  if (typeof res.account_id !== 'string') throw new PaidJobsError('account_unavailable', 404)
  await ensurePlatform(deps)
  try { return { url: await deps.gateway.dashboardLink(res.account_id) } } catch { throw new PaidJobsError('payment_provider_unavailable', 503) }
}

function syncAccount(deps: Deps, a: Awaited<ReturnType<Gateway['getAccount']>>) {
  return call(deps, SYSTEM, 'account.sync', {
    account_id: a.id, country: a.country, transfers_active: a.transfersActive, payouts_enabled: a.payoutsEnabled,
    details_submitted: a.detailsSubmitted, disabled_reason: a.disabledReason, requirements_due: a.requirementsDue, fetched_at: Date.now(),
  })
}

// ---------------------------------------------------------------------------------------------
// Operator flows
// ---------------------------------------------------------------------------------------------
export async function operatorMoney(deps: Deps, actor: Actor, action: 'dispute.resolve' | 'operator.refund' | 'transfer.reverse' | 'op.retry', args: Json, requestId: string) {
  return follow(deps, await call(deps, actor, action, args, requestId))
}

/** Retry stuck operations with their original keys and pull final state for open sessions and refunds. */
export async function reconcile(deps: Deps, olderThanSeconds = 120) {
  await ensurePlatform(deps)
  const pending = await call(deps, SYSTEM, 'ops.pending', { older_than_s: olderThanSeconds })
  const summary = { ops: 0, opsFailed: 0, checkouts: 0, refunds: 0, errors: [] as string[] }
  for (const op of (pending.ops as Op[]) ?? []) {
    try { await runOp(deps, op, { recover: true }); summary.ops++ } catch (err) {
      summary.opsFailed++
      summary.errors.push(`${op.kind}:${err instanceof PaidJobsError ? err.code : 'error'}`)
    }
  }
  for (const c of (pending.checkouts as { session_id: string | null }[]) ?? []) {
    if (!c.session_id) continue
    try { await applyCheckout(deps, await deps.gateway.getCheckout(c.session_id)); summary.checkouts++ } catch { summary.errors.push('checkout:error') }
  }
  for (const r of (pending.refunds as { order_id: string; payment_intent_id: string }[]) ?? []) {
    try {
      const found = await deps.gateway.findRefund(r.payment_intent_id, r.order_id)
      if (found) await call(deps, SYSTEM, 'refund.update', { payment_intent_id: r.payment_intent_id, refund_id: found.id, status: found.status, amount: found.amount, currency: found.currency })
      summary.refunds++
    } catch { summary.errors.push('refund:error') }
  }
  return summary
}

export { SYSTEM, syncAccount }
