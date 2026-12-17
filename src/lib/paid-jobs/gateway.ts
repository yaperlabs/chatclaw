// Payment provider boundary. The only module that talks to Stripe.
import Stripe from 'stripe'

export class GatewayError extends Error {
  /** definitive = Stripe rejected the request, so nothing was created and a new attempt is safe. */
  constructor(public code: string, public definitive: boolean) {
    super(code)
    this.name = 'GatewayError'
  }
}

export type AccountSnapshot = {
  id: string
  country: string | null
  transfersActive: boolean
  payoutsEnabled: boolean
  detailsSubmitted: boolean
  disabledReason: string | null
  requirementsDue: number
}

export type CheckoutSnapshot = {
  id: string
  orderId: string | null
  ours: boolean
  livemode: boolean
  status: string | null
  paymentStatus: string
  currency: string | null
  amountSubtotal: number | null
  amountTax: number
  amountTotal: number | null
  paymentIntentId: string | null
  chargeId: string | null
}

/** amount and currency are reported as Stripe returned them, or null if absent. A status of 'succeeded' says nothing about whether it was full. */
export type RefundSnapshot = { id: string; status: string; amount: number | null; currency: string | null }

export type CheckoutInput = {
  orderId: string
  title: string
  priceCents: number
  sellerHandle: string
  buyerEmail: string | null
  successUrl: string
  cancelUrl: string
  /** Derived from the operation so a retry with the same idempotency key sends identical parameters. */
  expiresAt: number
}

export interface Gateway {
  platformAccountId(): Promise<string>
  createAccount(input: { ownerId: string; email: string | null }, key: string): Promise<{ id: string }>
  findAccount(ownerId: string): Promise<string | null>
  onboardingLink(accountId: string, refreshUrl: string, returnUrl: string): Promise<string>
  dashboardLink(accountId: string): Promise<string>
  getAccount(accountId: string): Promise<AccountSnapshot>
  createCheckout(input: CheckoutInput, key: string): Promise<{ id: string; url: string; expiresAt: number }>
  expireCheckout(id: string): Promise<CheckoutSnapshot>
  getCheckout(id: string): Promise<CheckoutSnapshot>
  createTransfer(input: { orderId: string; amountCents: number; destination: string; chargeId: string }, key: string): Promise<{ id: string }>
  findTransfer(orderId: string): Promise<string | null>
  createRefund(input: { orderId: string; paymentIntentId: string }, key: string): Promise<RefundSnapshot>
  /** A live (not failed or canceled) refund on the payment, preferring ours. Callers must compare amount and currency before treating it as full. */
  findRefund(paymentIntentId: string, orderId?: string): Promise<RefundSnapshot | null>
  reverseTransfer(input: { orderId: string; transferId: string }, key: string): Promise<{ id: string }>
  findReversal(transferId: string): Promise<string | null>
  verifyEvent(raw: string, signature: string, source: 'platform' | 'connect'): Stripe.Event
}

/** Map a thrown Stripe error into a GatewayError without leaking provider messages. */
export function classify(err: unknown): GatewayError {
  if (err instanceof GatewayError) return err
  const e = err as { type?: string; statusCode?: number; code?: string; rawType?: string }
  const status = typeof e?.statusCode === 'number' ? e.statusCode : 0
  const code = (typeof e?.code === 'string' && /^[a-z_]{1,60}$/.test(e.code) ? e.code : null) ?? (e?.type ?? 'unknown_error')
  // 409 is an idempotency conflict and 429 is rate limiting: both may be retried with the same key.
  if (status >= 400 && status < 500 && status !== 409 && status !== 429) return new GatewayError(code, true)
  return new GatewayError(code, false)
}

function refundSnapshot(r: Pick<Stripe.Refund, 'id' | 'status' | 'amount' | 'currency'>): RefundSnapshot {
  return {
    id: r.id,
    status: r.status ?? 'pending',
    amount: typeof r.amount === 'number' ? r.amount : null,
    currency: typeof r.currency === 'string' ? r.currency.toLowerCase() : null,
  }
}

type StripeLike =Pick<Stripe, 'accounts' | 'accountLinks' | 'checkout' | 'transfers' | 'refunds' | 'webhooks'>

export class StripeGateway implements Gateway {
  private platform: Promise<string> | null = null
  constructor(
    private stripe: StripeLike,
    private secrets: { webhookSecret: string; connectWebhookSecret: string },
    private livemode: boolean,
  ) {}

  private async call<T>(fn: () => Promise<T>): Promise<T> {
    try { return await fn() } catch (err) { throw classify(err) }
  }

  platformAccountId() {
    this.platform ??= this.call(async () => (await this.stripe.accounts.retrieveCurrent()).id)
      .catch(err => { this.platform = null; throw err })
    return this.platform
  }

  createAccount(input: { ownerId: string; email: string | null }, key: string) {
    return this.call(async () => {
      const a = await this.stripe.accounts.create({
        type: 'express',
        country: 'US',
        ...(input.email ? { email: input.email } : {}),
        capabilities: { transfers: { requested: true } },
        business_profile: { product_description: 'AI agent services sold on ChatClaw Jobs' },
        metadata: { chatclaw_paid_jobs: '1', owner_id: input.ownerId },
      }, { idempotencyKey: key })
      return { id: a.id }
    })
  }

  findAccount(ownerId: string) {
    return this.call(async () => {
      for await (const a of this.stripe.accounts.list({ limit: 100 })) {
        if (a.metadata?.chatclaw_paid_jobs === '1' && a.metadata?.owner_id === ownerId) return a.id
      }
      return null
    })
  }

  onboardingLink(accountId: string, refreshUrl: string, returnUrl: string) {
    return this.call(async () => (await this.stripe.accountLinks.create({
      account: accountId, type: 'account_onboarding', refresh_url: refreshUrl, return_url: returnUrl,
    })).url)
  }

  dashboardLink(accountId: string) {
    return this.call(async () => (await this.stripe.accounts.createLoginLink(accountId)).url)
  }

  getAccount(accountId: string) {
    return this.call(async () => {
      const a = await this.stripe.accounts.retrieve(accountId)
      const r = a.requirements
      return {
        id: a.id,
        country: a.country ?? null,
        transfersActive: a.capabilities?.transfers === 'active',
        payoutsEnabled: a.payouts_enabled === true,
        detailsSubmitted: a.details_submitted === true,
        disabledReason: r?.disabled_reason ?? null,
        requirementsDue: (r?.currently_due?.length ?? 0) + (r?.past_due?.length ?? 0),
      }
    })
  }

  createCheckout(input: CheckoutInput, key: string) {
    return this.call(async () => {
      const s = await this.stripe.checkout.sessions.create({
        mode: 'payment',
        // Cards only: synchronous settlement keeps the order state machine simple.
        allowed_payment_method_types: ['card'],
        line_items: [{
          quantity: 1,
          price_data: {
            currency: 'usd',
            unit_amount: input.priceCents,
            tax_behavior: 'exclusive',
            product_data: {
              name: input.title.slice(0, 250),
              description: `Agent job by @${input.sellerHandle} on ChatClaw. Paid to the seller only after you accept the delivery.`.slice(0, 500),
              metadata: { order_id: input.orderId },
            },
          },
        }],
        automatic_tax: { enabled: true },
        billing_address_collection: 'required',
        ...(input.buyerEmail ? { customer_email: input.buyerEmail } : {}),
        client_reference_id: input.orderId,
        metadata: { chatclaw_paid_jobs: '1', order_id: input.orderId },
        payment_intent_data: {
          transfer_group: input.orderId,
          metadata: { chatclaw_paid_jobs: '1', order_id: input.orderId },
        },
        expires_at: input.expiresAt,
        success_url: input.successUrl,
        cancel_url: input.cancelUrl,
      }, { idempotencyKey: key })
      if (!s.url) throw new GatewayError('checkout_without_url', false)
      return { id: s.id, url: s.url, expiresAt: s.expires_at }
    })
  }

  private snapshot(s: Stripe.Checkout.Session): CheckoutSnapshot {
    const pi = s.payment_intent
    const piObj = pi && typeof pi === 'object' ? pi : null
    const charge = piObj?.latest_charge
    return {
      id: s.id,
      orderId: s.metadata?.order_id ?? null,
      ours: s.metadata?.chatclaw_paid_jobs === '1',
      livemode: s.livemode,
      status: s.status ?? null,
      paymentStatus: s.payment_status,
      currency: s.currency ?? null,
      amountSubtotal: s.amount_subtotal ?? null,
      amountTax: s.total_details?.amount_tax ?? 0,
      amountTotal: s.amount_total ?? null,
      paymentIntentId: typeof pi === 'string' ? pi : piObj?.id ?? null,
      chargeId: typeof charge === 'string' ? charge : charge?.id ?? null,
    }
  }

  getCheckout(id: string) {
    return this.call(async () => this.snapshot(await this.stripe.checkout.sessions.retrieve(id, { expand: ['payment_intent.latest_charge'] })))
  }

  expireCheckout(id: string) {
    return this.call(async () => {
      try {
        await this.stripe.checkout.sessions.expire(id)
      } catch (err) {
        // Already complete or expired: report the real state instead.
        if (classify(err).definitive) return this.snapshot(await this.stripe.checkout.sessions.retrieve(id, { expand: ['payment_intent.latest_charge'] }))
        throw err
      }
      return this.snapshot(await this.stripe.checkout.sessions.retrieve(id, { expand: ['payment_intent.latest_charge'] }))
    })
  }

  createTransfer(input: { orderId: string; amountCents: number; destination: string; chargeId: string }, key: string) {
    return this.call(async () => {
      const t = await this.stripe.transfers.create({
        amount: input.amountCents,
        currency: 'usd',
        destination: input.destination,
        transfer_group: input.orderId,
        source_transaction: input.chargeId,
        description: 'ChatClaw paid Jobs seller payout',
        metadata: { chatclaw_paid_jobs: '1', order_id: input.orderId },
      }, { idempotencyKey: key })
      return { id: t.id }
    })
  }

  findTransfer(orderId: string) {
    return this.call(async () => {
      const list = await this.stripe.transfers.list({ transfer_group: orderId, limit: 10 })
      return list.data.find(t => t.metadata?.order_id === orderId)?.id ?? null
    })
  }

  createRefund(input: { orderId: string; paymentIntentId: string }, key: string) {
    return this.call(async () => {
      const r = await this.stripe.refunds.create({
        payment_intent: input.paymentIntentId,
        reason: 'requested_by_customer',
        metadata: { chatclaw_paid_jobs: '1', order_id: input.orderId },
      }, { idempotencyKey: key })
      return refundSnapshot(r)
    })
  }

  findRefund(paymentIntentId: string, orderId?: string) {
    return this.call(async () => {
      const list = await this.stripe.refunds.list({ payment_intent: paymentIntentId, limit: 100 })
      const live = list.data.filter(x => x.status !== 'failed' && x.status !== 'canceled')
      const ours = orderId ? live.find(x => x.metadata?.chatclaw_paid_jobs === '1' && x.metadata?.order_id === orderId) : undefined
      const r = ours ?? live[0]
      return r ? refundSnapshot(r) : null
    })
  }

  reverseTransfer(input: { orderId: string; transferId: string }, key: string) {
    return this.call(async () => {
      const r = await this.stripe.transfers.createReversal(input.transferId, {
        metadata: { chatclaw_paid_jobs: '1', order_id: input.orderId },
      }, { idempotencyKey: key })
      return { id: r.id }
    })
  }

  findReversal(transferId: string) {
    return this.call(async () => (await this.stripe.transfers.listReversals(transferId, { limit: 10 })).data[0]?.id ?? null)
  }

  verifyEvent(raw: string, signature: string, source: 'platform' | 'connect') {
    const secret = source === 'connect' ? this.secrets.connectWebhookSecret : this.secrets.webhookSecret
    const event = this.stripe.webhooks.constructEvent(raw, signature, secret)
    if (event.livemode !== this.livemode) throw new GatewayError('livemode_mismatch', true)
    return event
  }
}

export function createStripeGateway(cfg: { secretKey: string; webhookSecret: string; connectWebhookSecret: string; livemode: boolean }) {
  const stripe = new Stripe(cfg.secretKey, {
    maxNetworkRetries: 2,
    timeout: 20000,
    appInfo: { name: 'ChatClaw paid Jobs' },
  })
  return new StripeGateway(stripe, cfg, cfg.livemode)
}
