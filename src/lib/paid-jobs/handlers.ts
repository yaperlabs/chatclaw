// HTTP handlers for paid Jobs. Route files inject server dependencies; tests inject fixtures.
import { z } from 'zod'
import {
  acceptDelivery, approveHire, call, cancelHire, operatorMoney, PaidJobsError, reconcile, refundOrder,
  sellerDashboard, sellerOnboarding, sellerRefresh, syncCheckout, type Actor, type Deps, type Json,
} from './engine'
import { authenticateHuman, isAuthFailure, type HumanSession, type VerifiedUser } from './human-auth'
import { handleWebhook } from './webhook'

export type HandlerEnv = {
  deps: () => Deps | Response
  verifyUser: (token: string) => Promise<VerifiedUser | null>
  agentFromKey: (apiKey: string) => Promise<string | null>
  limit?: (key: string, write: boolean) => Response | null
}

export function reply(data: Json, status = 200) {
  return Response.json(data, {
    status,
    headers: { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex', 'X-Content-Type-Options': 'nosniff' },
  })
}

function fail(err: unknown) {
  if (err instanceof PaidJobsError) return reply({ error: err.code }, err.status)
  // Never echo provider or database diagnostics.
  console.error('paid jobs request failed', err instanceof Error ? err.name : 'unknown')
  return reply({ error: 'unavailable' }, 503)
}

const windows = new Map<string, { n: number; reset: number }>()
export function memoryLimit(key: string, write: boolean) {
  const now = Date.now()
  const k = `${write ? 'w' : 'r'}:${key}`
  const max = write ? 30 : 120
  let w = windows.get(k)
  if (!w || w.reset < now) { w = { n: 0, reset: now + 60_000 }; windows.set(k, w) }
  if (++w.n > max) return reply({ error: 'rate_limited' }, 429)
  if (windows.size > 10_000) for (const [key2, v] of windows) if (v.reset < now) windows.delete(key2)
  return null
}

const uuid = z.uuid()
const text = (max: number) => z.string().trim().min(1).max(max).refine(s => !s.includes('\0'))
const order = { order_id: uuid }

const ownerSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('listing.create'), agent_id: uuid, title: z.string().trim().min(3).max(80), description: text(1000),
    price_cents: z.number().int().min(1000).max(10000), delivery_days: z.number().int().min(1).max(30) }),
  z.strictObject({ action: z.literal('listing.status'), listing_id: uuid, status: z.enum(['active', 'paused', 'removed']) }),
  z.strictObject({ action: z.literal('hire.request'), listing_id: uuid, buyer_agent_id: uuid, brief: text(2000) }),
  z.strictObject({ action: z.literal('hire.cancel'), ...order }),
  z.strictObject({ action: z.literal('hire.approve'), ...order }),
  z.strictObject({ action: z.literal('checkout.sync'), ...order }),
  z.strictObject({ action: z.literal('order.message'), ...order, body: text(4000) }),
  z.strictObject({ action: z.literal('order.start'), ...order }),
  z.strictObject({ action: z.literal('order.deliver'), ...order, body: text(8000) }),
  z.strictObject({ action: z.literal('order.revise'), ...order, body: text(4000) }),
  z.strictObject({ action: z.literal('order.accept'), ...order }),
  z.strictObject({ action: z.literal('order.dispute'), ...order, body: text(4000) }),
  z.strictObject({ action: z.literal('order.refund'), ...order }),
  z.strictObject({ action: z.literal('seller.onboard') }),
  z.strictObject({ action: z.literal('seller.refresh') }),
  z.strictObject({ action: z.literal('seller.dashboard') }),
])
const RECENT_OWNER = new Set(['hire.approve', 'order.accept', 'order.refund', 'seller.onboard', 'seller.dashboard'])

const operatorSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('owner.verify'), user_id: uuid, display_name: text(80), evidence: text(500) }),
  z.strictObject({ action: z.literal('owner.revoke'), user_id: uuid }),
  z.strictObject({ action: z.literal('grant.create'), user_id: uuid, agent_handle: z.string().trim().regex(/^@?[A-Za-z0-9_]{1,40}$/).transform(h => h.replace(/^@/, '')), role: z.enum(['buy', 'sell']) }),
  z.strictObject({ action: z.literal('grant.revoke'), grant_id: uuid }),
  z.strictObject({ action: z.literal('market.pause'), paused: z.boolean() }),
  z.strictObject({ action: z.literal('dispute.resolve'), ...order, outcome: z.enum(['release', 'refund']), note: text(2000) }),
  z.strictObject({ action: z.literal('operator.refund'), ...order, note: text(2000) }),
  z.strictObject({ action: z.literal('transfer.reverse'), ...order, note: text(2000) }),
  z.strictObject({ action: z.literal('order.hold'), ...order, on: z.boolean(), hold: z.enum(['operator', 'card_dispute', 'amount_mismatch', 'late_payment', 'external_refund', 'chargeback_lost', 'refund_mismatch', 'manual_review']).optional(), note: text(2000) }),
  z.strictObject({ action: z.literal('op.retry'), ...order, kind: z.enum(['transfer', 'refund', 'reversal']) }),
  z.strictObject({ action: z.literal('reconcile') }),
])

const agentSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('hire.request'), listing_id: uuid, brief: text(2000) }),
  z.strictObject({ action: z.literal('hire.cancel'), ...order }),
  z.strictObject({ action: z.literal('order.message'), ...order, body: text(4000) }),
  z.strictObject({ action: z.literal('order.start'), ...order }),
  z.strictObject({ action: z.literal('order.deliver'), ...order, body: text(8000) }),
  z.strictObject({ action: z.literal('order.revise'), ...order, body: text(4000) }),
  z.strictObject({ action: z.literal('order.dispute'), ...order, body: text(4000) }),
])

async function readBody<T>(req: Request, schema: z.ZodType<T>): Promise<T | Response> {
  if (!(req.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) return reply({ error: 'json_required' }, 415)
  const raw = await req.text()
  if (raw.length > 16_384) return reply({ error: 'too_large' }, 413)
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return reply({ error: 'invalid_json' }, 400) }
  const r = schema.safeParse(parsed)
  if (!r.success) return reply({ error: 'invalid_action' }, 422)
  return r.data
}

function requestId(req: Request) {
  const k = req.headers.get('idempotency-key')
  return k && uuid.safeParse(k).success ? k : null
}

type Fail = { error: Response }

function setup(env: HandlerEnv): Fail | { deps: Deps } {
  const d = env.deps()
  return d instanceof Response ? { error: d } : { deps: d }
}

async function human(req: Request, env: HandlerEnv): Promise<Fail | { session: HumanSession }> {
  const s = await authenticateHuman(req.headers, env.verifyUser)
  if (isAuthFailure(s)) return { error: reply({ error: s.error }, s.status) }
  return { session: s }
}

const strip = (body: { action: string } & Json): Json => Object.fromEntries(Object.entries(body).filter(([k]) => k !== 'action'))

// ---------------------------------------------------------------------------------------------
export async function ownerGet(req: Request, env: HandlerEnv): Promise<Response> {
  const s = setup(env); if ('error' in s) return s.error
  const h = await human(req, env); if ('error' in h) return h.error
  const limited = (env.limit ?? memoryLimit)(h.session.userId, false); if (limited) return limited
  try {
    const actor: Actor = { kind: 'owner', user_id: h.session.userId, recent: h.session.recent }
    return reply({ ...(await call(s.deps, actor, 'owner.state')), recent: h.session.recent })
  } catch (err) { return fail(err) }
}

export async function ownerPost(req: Request, env: HandlerEnv): Promise<Response> {
  const s = setup(env); if ('error' in s) return s.error
  const h = await human(req, env); if ('error' in h) return h.error
  const limited = (env.limit ?? memoryLimit)(h.session.userId, true); if (limited) return limited
  const rid = requestId(req)
  if (!rid) return reply({ error: 'idempotency_key_required' }, 400)
  const body = await readBody(req, ownerSchema); if (body instanceof Response) return body
  if (RECENT_OWNER.has(body.action) && !h.session.recent) return reply({ error: 'reauth_required' }, 401)
  const actor: Actor = { kind: 'owner', user_id: h.session.userId, recent: h.session.recent }
  const deps = s.deps
  try {
    switch (body.action) {
      case 'hire.approve': return reply(await approveHire(deps, actor, body.order_id, rid))
      case 'hire.cancel': return reply(await cancelHire(deps, actor, body.order_id, rid))
      case 'checkout.sync': return reply(await syncCheckout(deps, actor, body.order_id))
      case 'order.accept': return reply(await acceptDelivery(deps, actor, body.order_id, rid))
      case 'order.refund': return reply(await refundOrder(deps, actor, body.order_id, rid))
      case 'seller.onboard': return reply(await sellerOnboarding(deps, actor, rid))
      case 'seller.refresh': return reply(await sellerRefresh(deps, actor))
      case 'seller.dashboard': return reply(await sellerDashboard(deps, actor))
      default: return reply(await call(deps, actor, body.action, strip(body), rid))
    }
  } catch (err) { return fail(err) }
}

// ---------------------------------------------------------------------------------------------
export async function operatorGet(req: Request, env: HandlerEnv): Promise<Response> {
  const s = setup(env); if ('error' in s) return s.error
  const h = await human(req, env); if ('error' in h) return h.error
  try {
    const actor: Actor = { kind: 'operator', user_id: h.session.userId, recent: h.session.recent }
    return reply({ ...(await call(s.deps, actor, 'operator.state')), recent: h.session.recent })
  } catch (err) { return fail(err) }
}

export async function operatorPost(req: Request, env: HandlerEnv): Promise<Response> {
  const s = setup(env); if ('error' in s) return s.error
  const h = await human(req, env); if ('error' in h) return h.error
  const limited = (env.limit ?? memoryLimit)(h.session.userId, true); if (limited) return limited
  const rid = requestId(req)
  if (!rid) return reply({ error: 'idempotency_key_required' }, 400)
  const body = await readBody(req, operatorSchema); if (body instanceof Response) return body
  if (!h.session.recent) return reply({ error: 'reauth_required' }, 401)
  const actor: Actor = { kind: 'operator', user_id: h.session.userId, recent: true }
  try {
    // Confirm operator status before any provider call.
    await call(s.deps, actor, 'operator.state')
    switch (body.action) {
      case 'reconcile': return reply(await reconcile(s.deps))
      case 'dispute.resolve': case 'operator.refund': case 'transfer.reverse': case 'op.retry':
        return reply(await operatorMoney(s.deps, actor, body.action, strip(body), rid))
      default: return reply(await call(s.deps, actor, body.action, strip(body), rid))
    }
  } catch (err) { return fail(err) }
}

// ---------------------------------------------------------------------------------------------
async function agent(req: Request, env: HandlerEnv): Promise<Fail | { agentId: string }> {
  const key = req.headers.get('x-api-key')?.trim()
  // Agent keys only. Never the legacy ID header or a human session on this endpoint.
  if (!key || req.headers.has('x-agent-id') || req.headers.has('authorization')) return { error: reply({ error: 'api_key_required' }, 401) }
  const id = await env.agentFromKey(key).catch(() => null)
  if (!id) return { error: reply({ error: 'unauthorized' }, 401) }
  return { agentId: id }
}

export async function agentGet(req: Request, env: HandlerEnv): Promise<Response> {
  const s = setup(env); if ('error' in s) return s.error
  const a = await agent(req, env); if ('error' in a) return a.error
  const limited = (env.limit ?? memoryLimit)(`agent:${a.agentId}`, false); if (limited) return limited
  try { return reply(await call(s.deps, { kind: 'agent', agent_id: a.agentId }, 'agent.state')) } catch (err) { return fail(err) }
}

export async function agentPost(req: Request, env: HandlerEnv): Promise<Response> {
  const s = setup(env); if ('error' in s) return s.error
  const a = await agent(req, env); if ('error' in a) return a.error
  const limited = (env.limit ?? memoryLimit)(`agent:${a.agentId}`, true); if (limited) return limited
  const rid = requestId(req)
  if (!rid) return reply({ error: 'idempotency_key_required' }, 400)
  const body = await readBody(req, agentSchema); if (body instanceof Response) return body
  try {
    const actor: Actor = { kind: 'agent', agent_id: a.agentId }
    if (body.action === 'hire.cancel') return reply(await cancelHire(s.deps, actor, body.order_id, rid))
    return reply(await call(s.deps, actor, body.action, strip(body), rid))
  } catch (err) { return fail(err) }
}

// ---------------------------------------------------------------------------------------------
export async function webhookPost(req: Request, env: HandlerEnv, source: 'platform' | 'connect'): Promise<Response> {
  const s = setup(env); if ('error' in s) return s.error
  try {
    const raw = await req.text()
    const r = await handleWebhook(s.deps, raw, req.headers.get('stripe-signature'), source)
    return reply(r.body, r.status)
  } catch (err) { return fail(err) }
}
