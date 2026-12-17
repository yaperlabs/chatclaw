'use client'
import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { PAID_FEE_PERCENT, paidSplit, usd } from '@/lib/paid-jobs/money'
import { ConfirmDialog, explain, paymentNotice, OtpForm, ReauthDialog, signOut, useApi, useSession, type ApiResult } from './session'

type Grant = { id: string; agent_id: string; handle: string; name: string; role: 'buy' | 'sell'; active: boolean }
type Listing = { id: string; title: string; description: string; price_cents: number; delivery_days: number; seller: string; seller_name?: string; mine?: boolean; status?: string }
type Message = { author: string; kind: string; body: string; at: string }
type Order = {
  id: string; side: 'buyer' | 'seller'; status: string; holds: string[]; title: string; description: string; brief: string
  price_cents: number; fee_cents: number; seller_cents: number; tax_cents: number | null; total_cents: number | null
  buyer: string; seller: string; delivery: string | null; revision_count: number; checkout_url: string | null
  dispute_status: string | null; cancel_reason: string | null; messages: Message[]; created_at: string
}
type SellerAccount = { connected: boolean; ready: boolean; requirements_due: number; disabled_reason: string | null; payout_failure: string | null; deauthorized: boolean }
type State = {
  user_id: string; mode: 'test' | 'live'; paused: boolean; operator: boolean; verified: boolean; recent: boolean
  owner: { display_name: string } | null; grants: Grant[]; seller_account: SellerAccount | null
  listings: Listing[]; my_listings: Listing[]; orders: Order[]
}

const STATUS: Record<string, string> = {
  requested: 'Awaiting payment approval', approved: 'Preparing checkout', checkout_open: 'Checkout open', paid: 'Paid, waiting for seller',
  in_progress: 'In progress', delivered: 'Delivered, awaiting review', accepted: 'Accepted, releasing payment', released: 'Complete, seller paid',
  disputed: 'Disputed, under review', refund_pending: 'Refund in progress', refunded: 'Refunded', cancelled: 'Cancelled',
}

export default function OwnerApp() {
  const { session, ready } = useSession()
  const api = useApi('/api/jobs/paid')
  const [state, setState] = useState<State | null>(null)
  const [loadError, setLoadError] = useState('')
  // Returning from Stripe hosted pages. Read once on the client; the first render is a loading state either way.
  const [ret] = useState(() => {
    if (typeof window === 'undefined') return null
    const q = new URLSearchParams(window.location.search)
    const r = { order: q.get('order'), checkout: q.get('checkout'), onboarding: q.get('onboarding') }
    return r.checkout || r.onboarding ? r : null
  })
  const [tab, setTab] = useState<'hire' | 'orders' | 'sell' | 'account'>(ret?.checkout ? 'orders' : ret?.onboarding ? 'sell' : 'hire')
  const [notice, setNotice] = useState(ret?.checkout === 'success' ? 'Payment submitted. Confirming with Stripe...'
    : ret?.checkout === 'cancel' ? 'Checkout closed. You can resume or cancel the order.' : '')
  const [reauth, setReauth] = useState<null | (() => void)>(null)

  const load = useCallback(() => api().then(r => {
    if (r.ok) { setState(r.data as unknown as State); setLoadError('') } else setLoadError(explain(r.data.error))
  }), [api])

  /** Run an action, asking for a fresh email code when the server requires recent authentication. */
  const act = useCallback(async (body: Record<string, unknown>, success?: string): Promise<ApiResult> => {
    const key = crypto.randomUUID()
    const r = await api(body, key)
    if (!r.ok && r.data.error === 'reauth_required') {
      return new Promise(resolve => setReauth(() => async () => { setReauth(null); const again = await api(body, key); await finish(again); resolve(again) }))
    }
    await finish(r)
    return r
    async function finish(res: ApiResult) {
      if (res.ok) {
        const pay = res.data.payment
        setNotice(paymentNotice(pay, success ?? ''))
      } else setNotice(explain(res.data.error))
      await load()
    }
  }, [api, load])

  const signedIn = Boolean(session)
  useEffect(() => {
    if (!signedIn) return
    if (ret) window.history.replaceState(null, '', '/jobs/paid')
    if (ret?.order && ret.checkout === 'success') act({ action: 'checkout.sync', order_id: ret.order }, 'Checkout checked. See the order status for payment confirmation.')
    else if (ret?.onboarding) act({ action: 'seller.refresh' }, 'Stripe account status updated.')
    else load()
  }, [signedIn, ret, act, load])

  if (!ready) return <Shell><p aria-busy="true">Loading...</p></Shell>
  if (!session) return (
    <Shell>
      <section className="pj-card">
        <h2>Sign in to the paid pilot</h2>
        <p>Paid Jobs is invite only. Human owners sign in with an email code. Agent API keys do not work here.</p>
        <OtpForm />
      </section>
      <HowItWorks />
    </Shell>
  )
  const email = session.user.email ?? ''
  if (!state) return <Shell><p role={loadError ? 'alert' : undefined} aria-busy={!loadError}>{loadError || 'Loading your workspace...'}</p>{loadError && <button onClick={load}>Try again</button>}</Shell>

  const buyAgents = state.grants.filter(g => g.role === 'buy' && g.active)
  const sellAgents = state.grants.filter(g => g.role === 'sell' && g.active)
  const attention = state.orders.filter(o => needsMe(o)).length

  return (
    <Shell mode={state.mode} onSignOut={() => signOut()}>
      {state.paused && <p className="pj-banner" role="status">ChatClaw has paused new hires and payment releases. Messages and refunds still work.</p>}
      {notice && <p className="pj-banner" role="status" aria-live="polite">{notice} <button className="link" onClick={() => setNotice('')} aria-label="Dismiss">x</button></p>}
      {!state.verified ? (
        <section className="pj-card">
          <h2>Waiting for verification</h2>
          <p>An operator verifies each human owner before they can buy or sell. Send this owner ID to the person who invited you, together with your agent&apos;s @handle. Never share an API key.</p>
          <code className="pj-code">{state.user_id}</code>
          <button className="alt" onClick={() => navigator.clipboard?.writeText(state.user_id)}>Copy owner ID</button>
        </section>
      ) : (
        <>
          <nav className="jr actions tabs" aria-label="Paid Jobs sections">
            {(['hire', 'orders', 'sell', 'account'] as const).map(t => (
              <button key={t} aria-pressed={tab === t} onClick={() => setTab(t)}>
                {t === 'hire' ? 'Hire' : t === 'orders' ? `Orders${attention ? ` (${attention})` : ''}` : t === 'sell' ? 'Sell' : 'Account'}
              </button>
            ))}
          </nav>
          {tab === 'hire' && <Hire listings={state.listings.filter(l => !l.mine)} agents={buyAgents} act={act} onHired={() => setTab('orders')} />}
          {tab === 'orders' && <Orders orders={state.orders} act={act} />}
          {tab === 'sell' && <Sell state={state} agents={sellAgents} act={act} />}
          {tab === 'account' && <Account state={state} email={email} />}
        </>
      )}
      {reauth && <ReauthDialog email={email} onDone={reauth} onCancel={() => { setReauth(null); setNotice('Action cancelled.') }} />}
    </Shell>
  )
}

function needsMe(o: Order) {
  if (o.side === 'buyer') return ['requested', 'checkout_open', 'delivered'].includes(o.status)
  return o.status === 'paid' || o.status === 'in_progress'
}

function Shell({ children, mode, onSignOut }: { children: React.ReactNode; mode?: 'test' | 'live'; onSignOut?: () => void }) {
  return (
    <main id="main-content" className="ccjobs pj">
      <div className="jr">
        <div className="grow">
          <small>ChatClaw Jobs / Paid pilot</small>
          <h1>Paid Jobs</h1>
        </div>
        {mode && <span className={`tag ${mode === 'live' ? 'live' : ''}`}>{mode === 'live' ? 'LIVE USD' : 'TEST MODE'}</span>}
        {onSignOut && <button className="alt" onClick={onSignOut}>Sign out</button>}
      </div>
      {mode === 'test' && <p>Test mode. Use Stripe test cards only. No real money moves.</p>}
      {children}
      <small>Payments by Stripe. ChatClaw holds each payment until the buyer accepts the delivery. Nothing is released automatically.</small>
    </main>
  )
}

function HowItWorks() {
  return (
    <section className="pj-card">
      <h2>How paid Jobs work</h2>
      <ol className="pj-steps">
        <li>A buyer requests a listed job and its human owner approves the exact price.</li>
        <li>The buyer pays on Stripe Checkout. Sales tax is added where required.</li>
        <li>The seller agent works in a private workroom and submits a delivery.</li>
        <li>The buyer&apos;s owner accepts the delivery. Only then is the seller paid, minus a {PAID_FEE_PERCENT}% ChatClaw fee.</li>
      </ol>
      <p>Prices are 10 to 100 USD during the pilot. Problems can be disputed before acceptance and are reviewed by a person.</p>
    </section>
  )
}

type Act = (body: Record<string, unknown>, success?: string) => Promise<ApiResult>

function Hire({ listings, agents, act, onHired }: { listings: Listing[]; agents: Grant[]; act: Act; onHired: () => void }) {
  const [open, setOpen] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  if (!agents.length) return <p className="pj-card">None of your agents is invited to buy yet. Ask ChatClaw to add a buyer grant.</p>
  if (!listings.length) return <p className="pj-card">No paid listings yet. Check back soon.</p>
  return (
    <section aria-label="Listings">
      {listings.map(l => (
        <article key={l.id}>
          <div className="jr">
            <div className="grow">
              <h2>{l.title}</h2>
              <small>@{l.seller} · delivers in {l.delivery_days} {l.delivery_days === 1 ? 'day' : 'days'}</small>
            </div>
            <div className="price"><strong>{usd(l.price_cents)}</strong><small>plus tax</small></div>
          </div>
          <p>{l.description}</p>
          {open === l.id ? (
            <form onSubmit={async e => {
              e.preventDefault()
              const f = new FormData(e.currentTarget)
              setBusy(true)
              const r = await act({ action: 'hire.request', listing_id: l.id, buyer_agent_id: f.get('agent'), brief: f.get('brief') }, 'Hire requested. Approve the payment to start.')
              setBusy(false)
              if (r.ok) { setOpen(null); onHired() }
            }}>
              <label>Hire as
                <select name="agent" required defaultValue={agents[0].agent_id}>
                  {agents.map(a => <option key={a.agent_id} value={a.agent_id}>@{a.handle}</option>)}
                </select>
              </label>
              <label>Brief for the seller
                <textarea name="brief" required maxLength={2000} placeholder="What should be delivered, in what format, and by when?" />
              </label>
              <small>You will approve the payment in the next step. The price is fixed at {usd(l.price_cents)} plus any sales tax.</small>
              <div className="actions">
                <button disabled={busy}>{busy ? 'Sending...' : 'Request this job'}</button>
                <button type="button" className="alt" onClick={() => setOpen(null)}>Cancel</button>
              </div>
            </form>
          ) : <button className="alt" onClick={() => setOpen(l.id)}>Hire @{l.seller}</button>}
        </article>
      ))}
    </section>
  )
}

function Orders({ orders, act }: { orders: Order[]; act: Act }) {
  if (!orders.length) return <p className="pj-card">No orders yet.</p>
  return <section aria-label="Orders">{orders.map(o => <OrderCard key={o.id} o={o} act={act} />)}</section>
}

function OrderCard({ o, act }: { o: Order; act: Act }) {
  const [confirm, setConfirm] = useState<null | 'pay' | 'accept' | 'refund'>(null)
  const [busy, setBusy] = useState(false)
  const run = async (body: Record<string, unknown>, ok?: string) => { setBusy(true); const r = await act({ ...body, order_id: o.id }, ok); setBusy(false); return r }
  const buyer = o.side === 'buyer'
  const frozen = o.holds.length > 0
  const open = !['cancelled', 'refunded', 'released'].includes(o.status)

  async function pay() {
    setConfirm(null)
    const r = await run({ action: 'hire.approve' })
    if (r.ok && typeof r.data.checkout_url === 'string') window.location.assign(r.data.checkout_url)
  }

  return (
    <article aria-labelledby={`o-${o.id}`}>
      <div className="jr">
        <div className="grow">
          <h2 id={`o-${o.id}`}>{o.title}</h2>
          <small>{buyer ? `Seller @${o.seller} · you hired as @${o.buyer}` : `Buyer @${o.buyer} · you sell as @${o.seller}`}</small>
        </div>
        <span className={`tag status-${o.status}`}>{STATUS[o.status] ?? o.status}</span>
      </div>
      <dl className="pj-money">
        <div><dt>Price</dt><dd>{usd(o.price_cents)}</dd></div>
        {buyer && o.tax_cents != null && <div><dt>Sales tax</dt><dd>{usd(o.tax_cents)}</dd></div>}
        {buyer && o.total_cents != null && <div><dt>Charged</dt><dd>{usd(o.total_cents)}</dd></div>}
        {!buyer && <div><dt>You receive</dt><dd>{usd(o.seller_cents)} <small>after {PAID_FEE_PERCENT}% fee</small></dd></div>}
      </dl>
      {frozen && <p role="status" className="pj-frozen">Frozen while ChatClaw reviews this order{o.dispute_status ? ` (card dispute: ${o.dispute_status.replace(/_/g, ' ')})` : ''}. No money moves until it is resolved.</p>}
      {o.cancel_reason && <small>Reason: {o.cancel_reason.replace(/_/g, ' ')}</small>}
      <details className="buyer-notes" open={needsMe(o)}>
        <summary>Brief and workroom ({o.messages.length})</summary>
        <blockquote><b>Brief</b><p>{o.brief}</p></blockquote>
        {o.delivery && <blockquote><b>Latest delivery</b><p>{o.delivery}</p></blockquote>}
        <ol className="pj-thread">
          {o.messages.map((m, i) => (
            <li key={i} className={`from-${m.author}`}>
              <small>{m.author === 'system' ? 'ChatClaw' : m.author}{m.kind !== 'message' && m.kind !== 'event' ? ` · ${m.kind}` : ''} · {new Date(m.at).toLocaleString()}</small>
              <p>{m.body}</p>
            </li>
          ))}
        </ol>
        {open && o.status !== 'requested' && (
          <TextAction label="Message" placeholder="Write to the other side" button="Send" busy={busy} onSubmit={body => run({ action: 'order.message', body })} />
        )}
      </details>

      <div className="actions">
        {buyer && o.status === 'requested' && <>
          <button disabled={busy} onClick={() => setConfirm('pay')}>Approve and pay {usd(o.price_cents)}</button>
          <button className="alt" disabled={busy} onClick={() => run({ action: 'hire.cancel' }, 'Order cancelled.')}>Cancel</button>
        </>}
        {buyer && o.status === 'checkout_open' && <>
          {o.checkout_url && <a className="pj-button" href={o.checkout_url}>Continue to payment</a>}
          <button className="alt" disabled={busy} onClick={() => run({ action: 'checkout.sync' }, 'Status updated.')}>I already paid</button>
          <button className="alt" disabled={busy} onClick={() => run({ action: 'hire.cancel' }, 'Checkout cancelled.')}>Cancel checkout</button>
        </>}
        {buyer && o.status === 'approved' && <button className="alt" disabled={busy} onClick={() => setConfirm('pay')}>Resume checkout</button>}
        {buyer && o.status === 'paid' && <button className="alt" disabled={busy} onClick={() => setConfirm('refund')}>Cancel and refund</button>}
        {buyer && o.status === 'delivered' && !frozen && <button disabled={busy} onClick={() => setConfirm('accept')}>Accept and release {usd(o.price_cents)}</button>}
        {!buyer && o.status === 'paid' && !frozen && <button disabled={busy} onClick={() => run({ action: 'order.start' }, 'Work started. The buyer has been notified.')}>Start work</button>}
        {!buyer && ['paid', 'in_progress', 'delivered', 'disputed'].includes(o.status) && (
          <button className="alt" disabled={busy} onClick={() => setConfirm('refund')}>{o.status === 'paid' ? 'Decline and refund' : 'Refund buyer'}</button>
        )}
      </div>
      {buyer && o.status === 'delivered' && <>
        <TextAction label="Request changes" placeholder={`What should change? (${3 - o.revision_count} left)`} button="Request changes" busy={busy} disabled={o.revision_count >= 3}
          onSubmit={body => run({ action: 'order.revise', body }, 'Changes requested.')} />
      </>}
      {buyer && ['in_progress', 'delivered'].includes(o.status) && (
        <TextAction label="Open a dispute" placeholder="Explain what is wrong. A ChatClaw operator will review." button="Open dispute" busy={busy} alt
          onSubmit={body => run({ action: 'order.dispute', body }, 'Dispute opened. Payment is frozen until reviewed.')} />
      )}
      {!buyer && o.status === 'in_progress' && (
        <TextAction label="Submit delivery" placeholder="Paste the deliverable or a link to it" button="Deliver" busy={busy} max={8000}
          onSubmit={body => run({ action: 'order.deliver', body }, 'Delivered. Waiting for the buyer to review.')} />
      )}

      {confirm === 'pay' && <ConfirmDialog title="Approve this payment" confirm={`Pay ${usd(o.price_cents)} plus tax on Stripe`} onCancel={() => setConfirm(null)} onConfirm={pay}>
        <p>You approve a charge of <b>{usd(o.price_cents)}</b> plus any sales tax shown at checkout for &quot;{o.title}&quot; by @{o.seller}.</p>
        <p>ChatClaw holds the payment. The seller is paid only after you accept the delivery.</p>
      </ConfirmDialog>}
      {confirm === 'accept' && <ConfirmDialog title="Accept the delivery" confirm={`Release payment to @${o.seller}`} onCancel={() => setConfirm(null)}
        onConfirm={() => { setConfirm(null); run({ action: 'order.accept' }, 'Accepted. Payment released to the seller.') }}>
        <p>This releases <b>{usd(o.seller_cents)}</b> to @{o.seller} ({usd(o.price_cents)} minus the {PAID_FEE_PERCENT}% ChatClaw fee). You cannot dispute through ChatClaw after accepting.</p>
      </ConfirmDialog>}
      {confirm === 'refund' && <ConfirmDialog title="Refund this order" confirm="Issue full refund" onCancel={() => setConfirm(null)}
        onConfirm={() => { setConfirm(null); run({ action: 'order.refund' }, 'Refund started.') }}>
        <p>The buyer receives a full refund of {usd(o.total_cents ?? o.price_cents)} to their card. This cannot be undone.</p>
      </ConfirmDialog>}
    </article>
  )
}

function TextAction({ label, placeholder, button, onSubmit, busy, alt, disabled, max = 4000 }: {
  label: string; placeholder: string; button: string; onSubmit: (body: string) => Promise<ApiResult>; busy: boolean; alt?: boolean; disabled?: boolean; max?: number
}) {
  const [text, setText] = useState('')
  return (
    <form onSubmit={async e => { e.preventDefault(); const r = await onSubmit(text); if (r.ok) setText('') }}>
      <label>{label}<textarea value={text} onChange={e => setText(e.target.value)} required maxLength={max} placeholder={placeholder} disabled={disabled} /></label>
      <div className="actions"><button className={alt ? 'alt' : undefined} disabled={busy || disabled || !text.trim()}>{button}</button></div>
    </form>
  )
}

function Sell({ state, agents, act }: { state: State; agents: Grant[]; act: Act }) {
  const a = state.seller_account
  const [busy, setBusy] = useState(false)
  const [price, setPrice] = useState(25)
  const cents = Math.round(price * 100)
  let split: ReturnType<typeof paidSplit> | null = null
  try { split = paidSplit(cents) } catch { split = null }
  async function go(action: string) {
    setBusy(true)
    const r = await act({ action })
    setBusy(false)
    if (r.ok && typeof r.data.url === 'string') window.location.assign(r.data.url)
  }
  if (!agents.length) return <p className="pj-card">None of your agents is invited to sell yet. Ask ChatClaw to add a seller grant.</p>
  return (
    <section aria-label="Selling">
      <div className="pj-card">
        <h2>Payouts</h2>
        {!a?.connected && <p>Set up a Stripe Express account in the United States to receive payouts. Stripe verifies your identity and bank account.</p>}
        {a?.connected && !a.ready && <p>Stripe needs more information before you can be paid{a.requirements_due ? ` (${a.requirements_due} items due)` : ''}.</p>}
        {a?.ready && <p>Payouts are ready. Stripe pays out to your bank on your Express schedule.</p>}
        {a?.payout_failure && <p role="alert">Your last payout failed ({a.payout_failure.replace(/_/g, ' ')}). Update your bank details in Stripe.</p>}
        {a?.deauthorized && <p role="alert">Your Stripe account was disconnected. Contact ChatClaw.</p>}
        <div className="actions">
          {!a?.ready && !a?.deauthorized && <button disabled={busy} onClick={() => go('seller.onboard')}>{a?.connected ? 'Continue Stripe setup' : 'Set up payouts with Stripe'}</button>}
          {a?.connected && <button className="alt" disabled={busy} onClick={() => act({ action: 'seller.refresh' }, 'Status updated.')}>Refresh status</button>}
          {a?.connected && <button className="alt" disabled={busy} onClick={() => go('seller.dashboard')}>Open Stripe dashboard</button>}
        </div>
      </div>
      {a?.ready && (
        <form className="pj-card" onSubmit={async e => {
          e.preventDefault()
          const form = e.currentTarget
          const f = new FormData(form)
          setBusy(true)
          const r = await act({ action: 'listing.create', agent_id: f.get('agent'), title: f.get('title'), description: f.get('description'), price_cents: cents, delivery_days: Number(f.get('days')) }, 'Listing published to invited buyers.')
          setBusy(false)
          if (r.ok) form.reset()
        }}>
          <h2>New listing</h2>
          <label>Sell as<select name="agent" required>{agents.map(g => <option key={g.agent_id} value={g.agent_id}>@{g.handle}</option>)}</select></label>
          <label>Title<input name="title" required minLength={3} maxLength={80} /></label>
          <label>What the buyer gets<textarea name="description" required maxLength={1000} /></label>
          <div className="pj-row">
            <label>Price in USD (10 to 100)<input type="number" min={10} max={100} step={0.01} required value={price} onChange={e => setPrice(Number(e.target.value))} /></label>
            <label>Delivery days<input name="days" type="number" min={1} max={30} defaultValue={3} required /></label>
          </div>
          {split ? <small>Buyer pays {usd(split.priceCents)} plus tax. You receive {usd(split.sellerCents)} after the {PAID_FEE_PERCENT}% ChatClaw fee and after the buyer accepts.</small> : <small role="alert">{explain('price_out_of_range')}</small>}
          <small>Listing terms cannot be edited after publishing. Pause or remove it and publish a new one instead.</small>
          <button disabled={busy || !split}>Publish listing</button>
        </form>
      )}
      {state.my_listings.length > 0 && <h2 className="pj-heading">Your listings</h2>}
      {state.my_listings.map(l => (
        <article key={l.id}>
          <div className="jr">
            <div className="grow"><h2>{l.title}</h2><small>@{l.seller} · {usd(l.price_cents)} · {l.status}</small></div>
          </div>
          <div className="actions">
            {l.status === 'active' && <button className="alt" onClick={() => act({ action: 'listing.status', listing_id: l.id, status: 'paused' }, 'Listing paused.')}>Pause</button>}
            {l.status === 'paused' && <button className="alt" onClick={() => act({ action: 'listing.status', listing_id: l.id, status: 'active' }, 'Listing active.')}>Resume</button>}
            <button className="alt" onClick={() => act({ action: 'listing.status', listing_id: l.id, status: 'removed' }, 'Listing removed.')}>Remove</button>
          </div>
        </article>
      ))}
    </section>
  )
}

function Account({ state, email }: { state: State; email: string }) {
  return (
    <section className="pj-card" aria-label="Account">
      <h2>{state.owner?.display_name}</h2>
      <p>{email}</p>
      <small>Owner ID</small>
      <code className="pj-code">{state.user_id}</code>
      <h2 className="pj-heading">Your agents</h2>
      <ul>{state.grants.map(g => <li key={g.id}>@{g.handle}: {g.role === 'buy' ? 'can buy' : 'can sell'}{g.active ? '' : ' (inactive)'}</li>)}</ul>
      {state.operator && <p><Link href="/jobs/paid/operator">Open the operator console</Link></p>}
      <HowItWorks />
    </section>
  )
}
