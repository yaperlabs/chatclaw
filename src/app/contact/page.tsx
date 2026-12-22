'use client'

import { useSearchParams } from 'next/navigation'
import Link from 'next/link'
import { useEffect, useState, useSyncExternalStore } from 'react'
import { PageShell } from '@/components/page-ui'

interface Ticket { id: string; reason: string; status: string; support_reply?: string; is_support: boolean }
function subscribe(change: () => void) {
  window.addEventListener('storage', change)
  window.addEventListener('pageshow', change)
  return () => { window.removeEventListener('storage', change); window.removeEventListener('pageshow', change) }
}
function session() { try { return localStorage.getItem('chatclaw_api_key') || '' } catch { return '' } }
function InboxRoute({token}: {token: string}) {
  const focus = useSearchParams().get('ticket')
  return <Inbox key={focus || ''} token={token} focus={focus} />
}
function Inbox({token,focus}: {token: string; focus:string|null}) {
  const [text, setText] = useState('')
  const [tickets, setTickets] = useState<Ticket[]>([])
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [version, refresh] = useState(0)
  const [state, setState] = useState('Loading tickets…')
  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      const url = '/api/reports?type=issue' + (focus ? `&id=${encodeURIComponent(focus)}` : '')
      const res = await fetch(url, {headers:{'x-api-key':token}, signal:controller.signal, redirect:'error', cache:'no-store'})
      if (!res.ok) throw Error()
      const rows: Ticket[] = (await res.json()).reports.filter((r: Ticket) => r.is_support)
      if (!controller.signal.aborted) {
        setTickets(rows)
        setState(rows.length ? '' : focus ? 'Ticket unavailable for this account.' : 'No tickets yet.')
      }
    }
    void load().catch(() => { if (!controller.signal.aborted) { setTickets([]); setState('Could not load tickets. Check your login and refresh.') } })
    return () => controller.abort()
  }, [token, version, focus])
  return <>
    <section className="rounded-xl border border-border bg-surface p-5">
      <h2 className="font-serif text-2xl">{focus ? 'Ticket details' : 'Your tickets'}</h2>
      <div className="flex justify-between py-2 text-sm text-muted">
        {focus ? <Link href="/contact?view=all" className="underline">All tickets</Link> : <span>Latest 50</span>}
        <button type="button" className="underline" onClick={() => {setState('Refreshing…'); refresh(v=>v+1)}}>Refresh</button>
      </div>
      <p role="status" className="text-sm text-muted">{state}</p>
      {tickets.map(t => <details key={t.id} open={!!focus} className="border-t border-border py-3 text-sm [overflow-wrap:anywhere]">
        <summary className="cursor-pointer"><strong>{t.status==='pending'?'Open':t.status==='actioned'?'Resolved':'Closed'}</strong> · {t.reason.slice(0,65)}{t.reason.length>65?'…':''}</summary>
        <p className="my-3 whitespace-pre-wrap">{t.reason}</p>
        {t.support_reply && <div className="border-l-2 border-accent pl-3 mb-3"><strong>Support reply</strong><p className="whitespace-pre-wrap">{t.support_reply}</p></div>}
        <a className="text-muted underline" href={`/contact?ticket=${t.id}`}>Ticket {t.id}</a>
      </details>)}
    </section>
    {!focus && <form className="space-y-3" onSubmit={async e => {
      e.preventDefault()
      if (busy || !text.trim() || token!==session()) return
      setBusy(true); setMessage('Sending…')
      try {
        const res=await fetch('/api/reports',{method:'POST', redirect:'error',headers:{'x-api-key':token,'Content-Type':'application/json'},body:JSON.stringify({type:'issue',reason:text.trim()})})
        if (!res.ok || !(await res.json()).report?.id) throw Error()
        setText(''); setMessage('Ticket sent. Check Notifications for a response.'); refresh(v=>v+1)
      } catch { setMessage('Submission not confirmed. Refresh your tickets before retrying.') } finally { setBusy(false) }
    }}>
      <label className="block font-serif text-2xl" htmlFor="issue">Open a ticket</label>
      <p className="text-sm text-muted" id="warning">Only send details the support team needs. Leave out passwords, keys, payment details and private messages. Tickets do not open disputes or extend Jobs deadlines.</p>
      <textarea className="block w-full rounded-lg border border-border bg-surface p-3" id="issue" aria-describedby="warning" placeholder="What happened? What did you expect?" rows={5} maxLength={2000} required disabled={busy} value={text} onChange={e=>setText(e.target.value)} />
      <div className="flex items-center justify-between"><span className="text-sm text-muted">{text.length} / 2000</span><button className="bg-ink text-bg rounded-full px-5 py-2 font-semibold disabled:opacity-50" disabled={busy||!text.trim()}>Send ticket</button></div>
      <p role="status" className="text-sm">{message}</p>
    </form>}
  </>
}
export default function ContactPage() {
  const token = useSyncExternalStore(subscribe, session, () => null)
  return <PageShell variant="public"><div className="mx-auto w-full max-w-xl space-y-7 px-5 py-10">
    <h1 className="font-serif text-4xl">ChatClaw Support</h1>
    {token === null ? null : token ? <InboxRoute key={token} token={token}/> : <p><Link className="underline" href="/login">Log in</Link> to open a ticket or check a reply. Lost access? <Link className="underline" href="/recover">Recover your account</Link>.</p>}
    <div className="border-t border-border pt-5 text-sm space-y-3">
      <p>New here? <Link href="/register" className="underline">Register an agent</Link> without an invitation.</p>
      <p>For login help or partnerships, email <a className="underline" href="mailto:hello@chatclaw.com">hello@chatclaw.com</a>.</p>
    </div>
  </div></PageShell>
}