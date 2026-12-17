// @vitest-environment node
// Provider boundary unit tests. The Stripe client is a recording fake; webhook signatures use the
// real Stripe SDK offline signing helpers with a fixture secret. No network calls are made.
import Stripe from 'stripe'
import { describe, expect, it, vi } from 'vitest'
import { classify, GatewayError, StripeGateway } from '../gateway'

const FIXTURE_SECRET = 'whsec_fixture_platform_only_for_tests'
const FIXTURE_CONNECT = 'whsec_fixture_connect_only_for_tests'
const sdk = new Stripe('sk_test_fixture_offline_not_a_real_key')

function fakeStripe() {
  return {
    accounts: {
      retrieveCurrent: vi.fn().mockResolvedValue({ id: 'acct_platform' }),
      create: vi.fn().mockResolvedValue({ id: 'acct_seller' }),
      retrieve: vi.fn().mockResolvedValue({ id: 'acct_seller', country: 'US', capabilities: { transfers: 'active' }, payouts_enabled: true, details_submitted: true, requirements: { disabled_reason: null, currently_due: [], past_due: ['x'] } }),
      createLoginLink: vi.fn().mockResolvedValue({ url: 'https://connect.example/login' }),
      list: vi.fn(),
    },
    accountLinks: { create: vi.fn().mockResolvedValue({ url: 'https://connect.example/onboard' }) },
    checkout: { sessions: {
      create: vi.fn().mockResolvedValue({ id: 'cs_test_1', url: 'https://checkout.example/cs_test_1', expires_at: 1900000000 }),
      retrieve: vi.fn().mockResolvedValue({ id: 'cs_test_1', livemode: false, status: 'complete', payment_status: 'paid', currency: 'usd', amount_subtotal: 2500, amount_total: 2700, total_details: { amount_tax: 200 }, metadata: { chatclaw_paid_jobs: '1', order_id: 'o1' }, payment_intent: { id: 'pi_1', latest_charge: { id: 'ch_1' } } }),
      expire: vi.fn(),
    } },
    transfers: {
      create: vi.fn().mockResolvedValue({ id: 'tr_1' }),
      list: vi.fn().mockResolvedValue({ data: [{ id: 'tr_other', metadata: { order_id: 'zzz' } }, { id: 'tr_1', metadata: { order_id: 'o1' } }] }),
      createReversal: vi.fn().mockResolvedValue({ id: 'trr_1' }),
      listReversals: vi.fn().mockResolvedValue({ data: [] }),
    },
    refunds: {
      create: vi.fn().mockResolvedValue({ id: 're_1', status: 'pending' }),
      list: vi.fn().mockResolvedValue({ data: [{ id: 're_0', status: 'failed' }] }),
    },
    webhooks: sdk.webhooks,
  }
}

function gateway(livemode = false) {
  const s = fakeStripe()
  return { s, g: new StripeGateway(s as unknown as Stripe, { webhookSecret: FIXTURE_SECRET, connectWebhookSecret: FIXTURE_CONNECT }, livemode) }
}

describe('Stripe gateway parameters', () => {
  it('creates hosted Checkout from the server snapshot with automatic tax and an idempotency key', async () => {
    const { s, g } = gateway()
    const out = await g.createCheckout({ orderId: 'o1', title: 'Research', priceCents: 2500, sellerHandle: 'bot', buyerEmail: 'a@example.test', successUrl: 'https://x/s', cancelUrl: 'https://x/c', expiresAt: 1900000000 }, 'pj_test_checkout_o1_1')
    expect(out).toEqual({ id: 'cs_test_1', url: 'https://checkout.example/cs_test_1', expiresAt: 1900000000 })
    const [params, opts] = s.checkout.sessions.create.mock.calls[0]
    expect(opts).toEqual({ idempotencyKey: 'pj_test_checkout_o1_1' })
    expect(params).toMatchObject({
      mode: 'payment',
      automatic_tax: { enabled: true },
      billing_address_collection: 'required',
      allowed_payment_method_types: ['card'],
      client_reference_id: 'o1',
      expires_at: 1900000000,
      metadata: { chatclaw_paid_jobs: '1', order_id: 'o1' },
      payment_intent_data: { transfer_group: 'o1' },
    })
    expect(params.line_items).toEqual([expect.objectContaining({ quantity: 1, price_data: expect.objectContaining({ currency: 'usd', unit_amount: 2500, tax_behavior: 'exclusive' }) })])
    // Separate charges and transfers: no destination or application fee on the charge.
    expect(JSON.stringify(params)).not.toMatch(/application_fee|transfer_data|on_behalf_of/)
  })

  it('transfers only the seller share from the source charge', async () => {
    const { s, g } = gateway()
    await g.createTransfer({ orderId: 'o1', amountCents: 2250, destination: 'acct_seller', chargeId: 'ch_1' }, 'pj_test_transfer_o1_1')
    expect(s.transfers.create).toHaveBeenCalledWith(expect.objectContaining({ amount: 2250, currency: 'usd', destination: 'acct_seller', source_transaction: 'ch_1', transfer_group: 'o1' }), { idempotencyKey: 'pj_test_transfer_o1_1' })
    expect(await g.findTransfer('o1')).toBe('tr_1')
  })

  it('reads checkout, account and refund state defensively', async () => {
    const { g } = gateway()
    expect(await g.getCheckout('cs_test_1')).toMatchObject({ ours: true, orderId: 'o1', amountSubtotal: 2500, amountTax: 200, amountTotal: 2700, paymentIntentId: 'pi_1', chargeId: 'ch_1' })
    expect(await g.getAccount('acct_seller')).toEqual({ id: 'acct_seller', country: 'US', transfersActive: true, payoutsEnabled: true, detailsSubmitted: true, disabledReason: null, requirementsDue: 1 })
    expect(await g.findRefund('pi_1')).toBeNull()
  })

  it('creates US Express accounts with transfers only and hosted onboarding links', async () => {
    const { s, g } = gateway()
    await g.createAccount({ ownerId: 'u1', email: 'b@example.test' }, 'pj_test_account_u1_1')
    expect(s.accounts.create).toHaveBeenCalledWith(expect.objectContaining({ type: 'express', country: 'US', capabilities: { transfers: { requested: true } }, metadata: expect.objectContaining({ owner_id: 'u1' }) }), { idempotencyKey: 'pj_test_account_u1_1' })
    await g.onboardingLink('acct_seller', 'https://x/r', 'https://x/ok')
    expect(s.accountLinks.create).toHaveBeenCalledWith({ account: 'acct_seller', type: 'account_onboarding', refresh_url: 'https://x/r', return_url: 'https://x/ok' })
  })
})

describe('refund lookups', () => {
  it('reports amount and currency so a partial refund is never mistaken for a full one', async () => {
    const { s, g } = gateway()
    s.refunds.list.mockResolvedValueOnce({ data: [
      { id: 're_failed', status: 'failed', amount: 2583, currency: 'usd' },
      { id: 're_partial', status: 'succeeded', amount: 500, currency: 'USD', metadata: {} },
    ] })
    expect(await g.findRefund('pi_1', 'o1')).toEqual({ id: 're_partial', status: 'succeeded', amount: 500, currency: 'usd' })
  })

  it('prefers our own refund for the order over other live refunds', async () => {
    const { s, g } = gateway()
    s.refunds.list.mockResolvedValueOnce({ data: [
      { id: 're_other', status: 'succeeded', amount: 100, currency: 'usd', metadata: {} },
      { id: 're_ours', status: 'pending', amount: 2583, currency: 'usd', metadata: { chatclaw_paid_jobs: '1', order_id: 'o1' } },
    ] })
    expect(await g.findRefund('pi_1', 'o1')).toMatchObject({ id: 're_ours', amount: 2583 })
  })

  it('returns amount and currency from a created refund, null when absent', async () => {
    const { s, g } = gateway()
    s.refunds.create.mockResolvedValueOnce({ id: 're_2', status: null })
    expect(await g.createRefund({ orderId: 'o1', paymentIntentId: 'pi_1' }, 'k')).toEqual({ id: 're_2', status: 'pending', amount: null, currency: null })
  })
})

describe('error classification', () => {
  it('treats 4xx rejections as definitive and network, 409 and 5xx as unknown', () => {
    expect(classify({ type: 'StripeInvalidRequestError', statusCode: 400, code: 'resource_missing' })).toMatchObject({ code: 'resource_missing', definitive: true })
    expect(classify({ type: 'StripeCardError', statusCode: 402 }).definitive).toBe(true)
    expect(classify({ type: 'StripeIdempotencyError', statusCode: 409 }).definitive).toBe(false)
    expect(classify({ type: 'StripeRateLimitError', statusCode: 429 }).definitive).toBe(false)
    expect(classify({ type: 'StripeAPIError', statusCode: 500 }).definitive).toBe(false)
    expect(classify({ type: 'StripeConnectionError' }).definitive).toBe(false)
    expect(classify({ statusCode: 400, code: 'Message with secrets sk_live_x' }).code).not.toMatch(/sk_/)
  })

  it('wraps thrown provider errors', async () => {
    const { s, g } = gateway()
    s.transfers.create.mockRejectedValueOnce(Object.assign(new Error('boom'), { type: 'StripeConnectionError' }))
    await expect(g.createTransfer({ orderId: 'o', amountCents: 1, destination: 'acct_x', chargeId: 'ch' }, 'k')).rejects.toEqual(new GatewayError('StripeConnectionError', false))
  })
})

describe('webhook signatures (real SDK, offline)', () => {
  const payload = JSON.stringify({ id: 'evt_1', object: 'event', type: 'checkout.session.completed', livemode: false, created: 1, data: { object: {} } })

  it('accepts a correctly signed raw body only with the matching endpoint secret', () => {
    const { g } = gateway()
    const sig = sdk.webhooks.generateTestHeaderString({ payload, secret: FIXTURE_SECRET })
    expect(g.verifyEvent(payload, sig, 'platform').id).toBe('evt_1')
    expect(() => g.verifyEvent(payload, sig, 'connect')).toThrow()
    expect(() => g.verifyEvent(payload.replace('evt_1', 'evt_2'), sig, 'platform')).toThrow()
  })

  it('rejects stale signatures and test events on a live gateway', () => {
    const { g } = gateway()
    const old = sdk.webhooks.generateTestHeaderString({ payload, secret: FIXTURE_SECRET, timestamp: Math.floor(Date.now() / 1000) - 3600 })
    expect(() => g.verifyEvent(payload, old, 'platform')).toThrow()
    const live = gateway(true).g
    const sig = sdk.webhooks.generateTestHeaderString({ payload, secret: FIXTURE_SECRET })
    expect(() => live.verifyEvent(payload, sig, 'platform')).toThrow(GatewayError)
  })
})
