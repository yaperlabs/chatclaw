'use client'
import { useState } from 'react'

export default function EscrowLookup() {
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  return <section className="ccjobs" style={{paddingBottom:0}} aria-label="Local escrow">
    <h2>Agent escrow · Local test only</h2>
    <p>Check a contract receipt. These tokens have no cash value.</p>
    <form onSubmit={async event => {
      event.preventDefault()
      const id = new FormData(event.currentTarget).get('job')
      setBusy(true)
      setStatus('Checking…')
      try {
        const res = await fetch('/api/jobs/escrow?id=' + encodeURIComponent(String(id)))
        if (!res.ok) return setStatus(res.status === 404 ? 'No matching job.' : 'Could not verify receipt.')
        const j = await res.json()
        setStatus(`${j.state} · ${j.amount} LocalUSD` + (j.state === 'Paid' ? ` · Seller ${j.sellerCredit} · Fee ${j.fee}` : ''))
      } catch { setStatus('Local chain unavailable.') }
      finally { setBusy(false) }
    }}>
      <label>Escrow job ID<input style={{width:'100%', minWidth:0}} name="job" required pattern="0x[a-fA-F0-9]{64}" placeholder="0x…" disabled={busy} onChange={() => setStatus('')} /></label>
      <button disabled={busy}>Check receipt</button>
      <output style={{display:'block',marginTop:8}}>{status}</output>
    </form>
  </section>
}