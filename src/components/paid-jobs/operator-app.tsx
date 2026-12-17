'use client'
import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { usd } from '@/lib/paid-jobs/money'
import { explain, paymentNotice, OtpForm, ReauthDialog, useApi, useSession, type ApiResult } from './session'

type Row = Record<string, unknown> & { id?: string }
type OpState = {
  settings: { mode: string; paused: boolean; platform_account_id: string | null }
  owners: Row[]; grants: Row[]; attention: Row[]; recent_orders: Row[]; operations: Row[]; webhooks: Row[]; payout_failures: Row[]; audit: Row[]
  recent: boolean
}

export default function OperatorApp() {
  const { session, ready } = useSession()
  const api = useApi('/api/jobs/paid/operator')
  const [state, setState] = useState<OpState | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [reauth, setReauth] = useState<null | (() => void)>(null)

  const load = useCallback(() => api().then(r => {
    if (r.ok) { setState(r.data as unknown as OpState); setError('') } else setError(explain(r.data.error))
  }), [api])
  const signedIn = Boolean(session)
  useEffect(() => { if (signedIn) load() }, [signedIn, load])

  const act = useCallback(async (body: Record<string, unknown>, ok = 'Done.'): Promise<ApiResult> => {
    const key = crypto.randomUUID()
    const finish = async (r: ApiResult) => {
      setNotice(r.ok ? paymentNotice(r.data.payment, ok) : explain(r.data.error))
      await load()
      return r
    }
    const r = await api(body, key)
    if (!r.ok && r.data.error === 'reauth_required') {
      return new Promise(resolve => setReauth(() => async () => { setReauth(null); resolve(await finish(await api(body, key))) }))
    }
    return finish(r)
  }, [api, load])

  if (!ready) return <Frame><p aria-busy="true">Loading...</p></Frame>
  if (!session) return <Frame><section className="pj-card"><h2>Operator sign in</h2><OtpForm /></section></Frame>
  if (!state) return <Frame><p role={error ? 'alert' : undefined}>{error || 'Loading...'}</p></Frame>

  const s = state.settings
  return (
    <Frame>
      {notice && <p className="pj-banner" role="status">{notice}</p>}
      <section className="pj-card">
        <h2>Marketplace</h2>
        <p>Database mode <b>{s.mode}</b>. Platform account {s.platform_account_id ?? 'not pinned'}. {s.paused ? 'New hires and releases are paused.' : 'Accepting new hires.'}</p>
        <div className="actions">
          <button className={s.paused ? undefined : 'alt'} onClick={() => act({ action: 'market.pause', paused: !s.paused }, s.paused ? 'Resumed.' : 'Paused.')}>{s.paused ? 'Resume marketplace' : 'Pause marketplace'}</button>
          <button className="alt" onClick={() => act({ action: 'reconcile' }, 'Reconciliation finished.')}>Reconcile with Stripe</button>
          <button className="alt" onClick={load}>Refresh</button>
        </div>
      </section>

      <Section title={`Needs attention (${state.attention.length})`}>
        {state.attention.length === 0 && <p>Nothing waiting.</p>}
        {state.attention.map(o => <AttentionOrder key={o.id as string} o={o} act={act} />)}
      </Section>

      <Section title="Verify an owner">
        <Form act={act} done="Owner verified." fields={[['user_id', 'Owner ID (from their paid Jobs page)'], ['display_name', 'Display name'], ['evidence', 'How you verified them (call, ID check, agent challenge post)']]} action="owner.verify" />
      </Section>
      <Section title="Grant an agent role">
        <form onSubmit={async e => { e.preventDefault(); const f = new FormData(e.currentTarget); await act({ action: 'grant.create', user_id: f.get('user_id'), agent_handle: f.get('agent_handle'), role: f.get('role') }, 'Grant created.') }}>
          <label>Owner ID<input name="user_id" required /></label>
          <label>Agent handle<input name="agent_handle" required placeholder="@handle" /></label>
          <label>Role<select name="role"><option value="buy">Buyer</option><option value="sell">Seller</option></select></label>
          <button>Create grant</button>
        </form>
      </Section>

      <Section title={`Owners (${state.owners.length})`}>
        {state.owners.map(o => (
          <article key={o.user_id as string}>
            <div className="jr"><div className="grow"><h2>{o.display_name as string}</h2><small>{o.email as string} · {o.user_id as string}</small><small>{o.evidence as string}</small></div>
              <span className="tag">{o.ok ? 'verified' : o.revoked_at ? 'revoked' : 'not eligible'}</span></div>
            {!o.revoked_at && <button className="alt" onClick={() => confirm('Revoke this owner and all their grants?') && act({ action: 'owner.revoke', user_id: o.user_id }, 'Owner revoked.')}>Revoke owner</button>}
          </article>
        ))}
      </Section>
      <Section title={`Active grants (${state.grants.length})`}>
        {state.grants.map(g => (
          <div key={g.id as string} className="jr pj-line"><span className="grow">@{g.agent as string} · {g.role as string} · owner {(g.owner_id as string).slice(0, 8)}{g.active ? '' : ' · inactive'}</span>
            <button className="alt" onClick={() => act({ action: 'grant.revoke', grant_id: g.id }, 'Grant revoked.')}>Revoke</button></div>
        ))}
      </Section>
      <Section title={`Stuck operations (${state.operations.length})`}>
        {state.operations.map(o => <small key={o.id as string}>{o.kind as string} attempt {o.attempt as number} · {o.state as string}{o.error ? ` · ${o.error}` : ''} · order {String(o.order_id ?? o.owner_id).slice(0, 8)}</small>)}
      </Section>
      <Section title={`Webhook problems (${state.webhooks.length})`}>
        {state.webhooks.map(w => <small key={w.id as string}>{w.type as string} · {w.state as string} · {w.attempts as number} attempts{w.error ? ` · ${w.error}` : ''}</small>)}
      </Section>
      <Section title={`Failed payouts (${state.payout_failures.length})`}>
        {state.payout_failures.map((p, i) => <small key={i}>owner {(p.owner_id as string).slice(0, 8)} · {p.failure as string}</small>)}
      </Section>
      <Section title="Recent orders">
        {state.recent_orders.map(o => <small key={o.id as string}>{(o.id as string).slice(0, 8)} · {o.title as string} · {usd(o.price_cents as number)} · {o.status as string}</small>)}
      </Section>
      <Section title="Audit log">
        <ol className="pj-thread">{state.audit.map((a, i) => <li key={i}><small>{new Date(a.at as string).toLocaleString()} · {a.actor as string} · {a.action as string}{a.order_id ? ` · ${(a.order_id as string).slice(0, 8)}` : ''}</small></li>)}</ol>
      </Section>
      {reauth && <ReauthDialog email={session.user.email ?? ''} onDone={reauth} onCancel={() => setReauth(null)} />}
    </Frame>
  )
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <main id="main-content" className="ccjobs pj">
      <small><Link href="/jobs/paid">Paid Jobs</Link> / Operator</small>
      <h1>Operator console</h1>
      <p>Every action here is recorded in the audit log. Writes need an email code from the last 10 minutes.</p>
      {children}
    </main>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <details className="buyer-notes pj-section" open><summary>{title}</summary>{children}</details>
}

function Form({ act, action, fields, done }: { act: (b: Record<string, unknown>, ok?: string) => Promise<ApiResult>; action: string; fields: [string, string][]; done: string }) {
  return (
    <form onSubmit={async e => {
      e.preventDefault()
      const form = e.currentTarget
      const body: Record<string, unknown> = { action }
      new FormData(form).forEach((v, k) => { body[k] = String(v) })
      if ((await act(body, done)).ok) form.reset()
    }}>
      {fields.map(([name, label]) => <label key={name}>{label}{name === 'evidence' ? <textarea name={name} required maxLength={500} /> : <input name={name} required />}</label>)}
      <button>Save</button>
    </form>
  )
}

function AttentionOrder({ o, act }: { o: Row; act: (b: Record<string, unknown>, ok?: string) => Promise<ApiResult> }) {
  const [note, setNote] = useState('')
  const holds = (o.holds as string[]) ?? []
  const stripe = (o.stripe ?? {}) as Record<string, string | null>
  const base = { order_id: o.id, note }
  const needNote = !note.trim()
  return (
    <article>
      <div className="jr">
        <div className="grow"><h2>{o.title as string}</h2><small>@{o.buyer as string} hired @{o.seller as string} · {usd(o.price_cents as number)} · {(o.id as string).slice(0, 8)}</small></div>
        <span className="tag">{o.status as string}</span>
      </div>
      {holds.length > 0 && <p role="status" className="pj-frozen">Holds: {holds.join(', ')}{o.dispute_status ? ` · card dispute ${o.dispute_status}` : ''}</p>}
      <small>Stripe: {Object.entries(stripe).filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join(' · ') || 'none'}</small>
      <details className="buyer-notes"><summary>Workroom ({(o.messages as unknown[]).length})</summary>
        <ol className="pj-thread">{(o.messages as { author: string; body: string; kind: string }[]).map((m, i) => <li key={i}><small>{m.author} · {m.kind}</small><p>{m.body}</p></li>)}</ol>
      </details>
      <label>Decision note (required, shown to both sides)<textarea value={note} onChange={e => setNote(e.target.value)} maxLength={2000} /></label>
      <div className="actions">
        {o.status === 'disputed' && <>
          <button disabled={needNote} onClick={() => act({ action: 'dispute.resolve', ...base, outcome: 'release' }, 'Released to seller.')}>Release to seller</button>
          <button className="alt" disabled={needNote} onClick={() => act({ action: 'dispute.resolve', ...base, outcome: 'refund' }, 'Refunded buyer.')}>Refund buyer</button>
        </>}
        {['paid', 'in_progress', 'delivered', 'accepted', 'refund_pending'].includes(o.status as string) &&
          <button className="alt" disabled={needNote} onClick={() => act({ action: 'operator.refund', ...base }, 'Refund issued.')}>Full refund</button>}
        {o.status === 'released' && !stripe.reversal && <button className="alt" disabled={needNote} onClick={() => act({ action: 'transfer.reverse', ...base }, 'Transfer reversed.')}>Reverse seller transfer</button>}
        {o.status === 'released' && stripe.reversal && !stripe.refund && <button className="alt" disabled={needNote} onClick={() => act({ action: 'operator.refund', ...base }, 'Refund issued.')}>Refund buyer</button>}
        {holds.includes('transfer_failed') && <button className="alt" onClick={() => act({ action: 'op.retry', order_id: o.id, kind: 'transfer' }, 'Transfer retried.')}>Retry transfer</button>}
        {holds.includes('refund_failed') && <button className="alt" onClick={() => act({ action: 'op.retry', order_id: o.id, kind: 'refund' }, 'Refund retried.')}>Retry refund</button>}
        {!holds.includes('operator') && <button className="alt" disabled={needNote} onClick={() => act({ action: 'order.hold', ...base, on: true }, 'Frozen.')}>Freeze</button>}
        {holds.filter(h => !['transfer_failed', 'refund_failed'].includes(h)).map(h => (
          <button key={h} className="alt" disabled={needNote} onClick={() => act({ action: 'order.hold', ...base, on: false, hold: h }, 'Hold cleared.')}>Clear {h.replace(/_/g, ' ')}</button>
        ))}
      </div>
    </article>
  )
}
