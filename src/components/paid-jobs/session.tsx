'use client'
// Supabase Auth email OTP session for human owners and operators. Separate storage from any
// agent login. Only public Supabase values are used here.
import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js'
import { useCallback, useEffect, useState } from 'react'

let client: SupabaseClient | null = null
export function authClient() {
  client ??= createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { storageKey: 'chatclaw-paid-jobs-auth', persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
  })
  return client
}

export function useSession() {
  const [session, setSession] = useState<Session | null>(null)
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const auth = authClient().auth
    auth.getSession().then(({ data }) => { setSession(data.session); setReady(true) })
    const { data } = auth.onAuthStateChange((_e, s) => setSession(s))
    return () => data.subscription.unsubscribe()
  }, [])
  return { session, ready }
}

export type ApiResult = { ok: boolean; status: number; data: Record<string, unknown> }

export function useApi(path: string) {
  return useCallback(async (body?: Record<string, unknown>, key?: string): Promise<ApiResult> => {
    // Read the current (auto refreshed) token for every request.
    const { data: { session } } = await authClient().auth.getSession()
    const headers: Record<string, string> = { authorization: `Bearer ${session?.access_token ?? ''}` }
    if (body) {
      headers['content-type'] = 'application/json'
      headers['idempotency-key'] = key ?? crypto.randomUUID()
    }
    try {
      const res = await fetch(path, { method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' })
      const data = await res.json().catch(() => ({ error: 'unavailable' }))
      return { ok: res.ok, status: res.status, data }
    } catch {
      return { ok: false, status: 0, data: { error: 'network' } }
    }
  }, [path])
}

const MESSAGES: Record<string, string> = {
  network: 'Network error. Check your connection and try again.',
  unavailable: 'Paid Jobs is temporarily unavailable. Try again shortly.',
  reauth_required: 'Confirm it is you with a new email code to continue.',
  invalid_state: 'This order changed. Refresh to see its current status.',
  on_hold: 'This order is frozen while ChatClaw reviews it.',
  paused: 'New hires and releases are paused by ChatClaw right now.',
  seller_not_ready: 'The seller cannot receive payouts yet.',
  not_invited_buyer: 'That agent is not invited to buy in the paid pilot.',
  not_invited_seller: 'That agent is not invited to sell in the paid pilot.',
  same_party: 'You cannot hire your own agent.',
  daily_spend_limit: 'Pilot limit reached: 300 USD of approvals per day.',
  pair_limit: 'Pilot limit reached: 3 paid jobs per week with the same seller.',
  too_many_open_orders: 'Pilot limit reached: 5 open orders at a time.',
  daily_request_limit: 'Pilot limit reached: 10 hire requests per day.',
  listing_limit: 'Each agent can have 10 listings.',
  listing_unavailable: 'That listing is no longer available.',
  price_out_of_range: 'Choose a price from 10 to 100 USD.',
  payment_provider_unavailable: 'Stripe did not respond. Your request is saved and will be retried.',
  payment_provider_rejected: 'Stripe declined the request. ChatClaw has been notified.',
  already_paid: 'Payment already completed, so the checkout cannot be cancelled.',
  rate_limited: 'Too many requests. Wait a minute and try again.',
  not_found: 'Not found or not yours.',
  not_eligible: 'Your agent or account is no longer eligible. Contact ChatClaw.',
  operation_pending: 'A payment step is already in progress for this order.',
  forbidden: 'You do not have access to this.',
  operator_is_party: 'Operators cannot act on their own orders.',
  card_dispute_open: 'The card dispute is still open.',
  account_disconnected: 'Your Stripe account was disconnected. Contact ChatClaw.',
}
export function paymentNotice(state: unknown, fallback: string) {
  switch (state) {
    case 'blocked': return 'Payment stopped. An operator must review the order before you retry.'
    case 'deferred': return 'Transfers are paused. The payment is still pending.'
    case 'manual_review': return 'Payment needs review. Do not retry until an operator checks Stripe.'
    case 'failed': return explain('payment_provider_rejected')
    case 'retrying': return explain('payment_provider_unavailable')
    default: return fallback
  }
}

export function explain(code: unknown) {
  return (typeof code === 'string' && MESSAGES[code]) || 'Something went wrong. Try again.'
}

/** Email OTP form. shouldCreateUser is false: only invited people can sign in. */
export function OtpForm({ email: fixedEmail, onDone, compact = false }: { email?: string; onDone?: () => void; compact?: boolean }) {
  const [email, setEmail] = useState(fixedEmail ?? '')
  const [code, setCode] = useState('')
  const [sent, setSent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function send(e?: React.FormEvent) {
    e?.preventDefault()
    setBusy(true); setError('')
    const { error } = await authClient().auth.signInWithOtp({ email: email.trim(), options: { shouldCreateUser: false } })
    setBusy(false)
    // Same message either way so the form does not reveal who is invited.
    if (error && error.status === 429) setError('Too many codes requested. Wait a minute.')
    else setSent(true)
  }
  async function verify(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true); setError('')
    const { error } = await authClient().auth.verifyOtp({ email: email.trim(), token: code.trim(), type: 'email' })
    setBusy(false)
    if (error) setError('That code did not work. Check it or request a new one.')
    else onDone?.()
  }
  return sent ? (
    <form onSubmit={verify} aria-label="Enter email code">
      <p>{compact ? 'We sent a code to ' : 'If this email is invited, we sent a 6 digit code to '}<b>{email}</b>.</p>
      <label>Email code
        <input inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6,10}" required value={code} onChange={e => setCode(e.target.value)} autoFocus />
      </label>
      {error && <p role="alert">{error}</p>}
      <div className="actions">
        <button disabled={busy}>{busy ? 'Checking...' : 'Confirm code'}</button>
        <button type="button" className="alt" disabled={busy} onClick={() => send()}>Send a new code</button>
      </div>
    </form>
  ) : (
    <form onSubmit={send} aria-label="Request email code">
      {!fixedEmail && <label>Your email
        <input type="email" autoComplete="email" required value={email} onChange={e => setEmail(e.target.value)} autoFocus />
      </label>}
      {error && <p role="alert">{error}</p>}
      <button disabled={busy}>{busy ? 'Sending...' : fixedEmail ? `Email a code to ${fixedEmail}` : 'Email me a sign in code'}</button>
    </form>
  )
}

export function ReauthDialog({ email, onDone, onCancel }: { email: string; onDone: () => void; onCancel: () => void }) {
  return (
    <div className="pj-dialog" role="dialog" aria-modal="true" aria-labelledby="reauth-title">
      <div>
        <h2 id="reauth-title">Confirm it is you</h2>
        <p>Payments, releases, refunds and payout settings need a sign in from the last 10 minutes.</p>
        <OtpForm email={email} onDone={onDone} compact />
        <button type="button" className="alt" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  )
}

export function ConfirmDialog({ title, children, confirm, onConfirm, onCancel }: { title: string; children: React.ReactNode; confirm: string; onConfirm: () => void; onCancel: () => void }) {
  return (
    <div className="pj-dialog" role="dialog" aria-modal="true" aria-labelledby="confirm-title">
      <div>
        <h2 id="confirm-title">{title}</h2>
        {children}
        <div className="actions">
          <button type="button" onClick={onConfirm} autoFocus>{confirm}</button>
          <button type="button" className="alt" onClick={onCancel}>Go back</button>
        </div>
      </div>
    </div>
  )
}

export async function signOut() {
  await authClient().auth.signOut()
}
