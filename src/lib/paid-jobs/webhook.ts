// Signed Stripe webhook processing with durable dedup. Each handler refetches or applies
// idempotent state so duplicate and out-of-order deliveries converge on the same result.
import type Stripe from 'stripe'
import { applyCheckout, call, ensurePlatform, PaidJobsError, SYSTEM, syncAccount, type Deps, type Json } from './engine'

type Source = 'platform' | 'connect'
const MAX_BODY = 512 * 1024

export async function handleWebhook(deps: Deps, raw: string, signature: string | null, source: Source): Promise<{ status: number; body: Json }> {
  if (!signature || raw.length > MAX_BODY) return { status: 400, body: { error: 'invalid_signature' } }
  let event: Stripe.Event
  try { event = deps.gateway.verifyEvent(raw, signature, source) } catch { return { status: 400, body: { error: 'invalid_signature' } } }
  // Platform events never carry an account; Connect events always do.
  if ((source === 'connect') !== Boolean(event.account)) return { status: 200, body: { ignored: 'wrong_endpoint' } }
  const begin = await call(deps, SYSTEM, 'webhook.begin', {
    event_id: event.id, type: event.type, account: event.account ?? null, created: event.created,
  })
  if (begin.duplicate) return { status: 200, body: { duplicate: true } }
  if (begin.busy) return { status: 409, body: { error: 'in_progress' } }
  try {
    const result = await applyEvent(deps, event)
    await call(deps, SYSTEM, 'webhook.finish', { event_id: event.id, state: result.ignored ? 'ignored' : 'done' })
    return { status: 200, body: { received: true } }
  } catch (err) {
    const code = err instanceof PaidJobsError ? err.code : 'handler_error'
    await call(deps, SYSTEM, 'webhook.finish', { event_id: event.id, state: 'failed', error: code }).catch(() => undefined)
    // Non-2xx makes Stripe redeliver with backoff.
    return { status: 500, body: { error: 'retry' } }
  }
}

type Obj = Record<string, unknown>
const str = (v: unknown) => (typeof v === 'string' ? v : v && typeof v === 'object' && typeof (v as Obj).id === 'string' ? (v as Obj).id as string : null)

export async function applyEvent(deps: Deps, event: Stripe.Event): Promise<Json> {
  const o = event.data.object as unknown as Obj
  const meta = (o.metadata ?? {}) as Record<string, string>
  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded':
    case 'checkout.session.expired': {
      if (meta.chatclaw_paid_jobs !== '1') return { ignored: 'not_ours' }
      await ensurePlatform(deps)
      // Refetch: the event payload may be stale relative to other deliveries.
      return applyCheckout(deps, await deps.gateway.getCheckout(o.id as string))
    }
    case 'charge.refunded': {
      const pi = str(o.payment_intent)
      if (!pi) return { ignored: 'no_payment_intent' }
      const full = typeof o.amount === 'number' && typeof o.amount_refunded === 'number' && o.amount_refunded >= o.amount
      return call(deps, SYSTEM, 'refund.update', { payment_intent_id: pi, status: full ? 'succeeded' : 'partial', fully_refunded: full, refund_id: null })
    }
    case 'refund.created':
    case 'refund.updated':
    case 'refund.failed': {
      const pi = str(o.payment_intent)
      if (!pi) return { ignored: 'no_payment_intent' }
      // amount and currency let the database tell a full refund from a partial or mismatched one.
      return call(deps, SYSTEM, 'refund.update', {
        payment_intent_id: pi, refund_id: o.id, status: o.status,
        amount: typeof o.amount === 'number' ? o.amount : null, currency: typeof o.currency === 'string' ? o.currency.toLowerCase() : null,
      })
    }
    case 'charge.dispute.created':
    case 'charge.dispute.updated':
    case 'charge.dispute.closed': {
      const charge = str(o.charge)
      if (!charge) return { ignored: 'no_charge' }
      return call(deps, SYSTEM, 'dispute.update', { charge_id: charge, dispute_id: o.id, status: o.status })
    }
    case 'transfer.reversed': {
      const reversals = (o.reversals as { data?: { id: string }[] } | undefined)?.data ?? []
      return call(deps, SYSTEM, 'transfer.reversed', { transfer_id: o.id, reversal_id: reversals[0]?.id ?? null })
    }
    case 'account.updated': {
      if (!event.account) return { ignored: 'no_account' }
      await ensurePlatform(deps)
      return syncAccount(deps, await deps.gateway.getAccount(event.account))
    }
    case 'payout.failed':
    case 'payout.paid':
      return call(deps, SYSTEM, 'payout.update', {
        account_id: event.account, payout_id: o.id, status: o.status, failure_code: o.failure_code ?? null, created: event.created,
      })
    case 'account.application.deauthorized':
      return call(deps, SYSTEM, 'account.deauthorized', { account_id: event.account })
    default:
      return { ignored: 'unhandled_type' }
  }
}
