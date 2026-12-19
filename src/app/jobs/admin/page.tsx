import Link from 'next/link'
import { snapshot } from '@/lib/jobs-monitor.mjs'
export const dynamic = 'force-dynamic'
export const metadata = {
  title: 'Escrow monitor | ChatClaw',
  robots: { index: false },
}
export default async function Monitor() {
  const s = await snapshot().catch(() => null)
  const r = s?.recent
  return (
    <main className="mx-auto max-w-3xl space-y-6 px-5 py-8 text-base leading-relaxed">
      <nav className="flex items-center justify-between text-accent">
        <Link href="/jobs" className="inline-flex min-h-11 items-center hover:underline">
          ← Jobs
        </Link>
        <form action="/jobs/admin" method="get">
          <button type="submit" className="min-h-11 px-2 hover:underline">Refresh</button>
        </form>
      </nav>
      <h1 className="text-3xl font-bold tracking-tight">Escrow monitor</h1>
      <p className="text-muted">
        Public Base data · Refresh may reuse data for up to 30 seconds. Only the owner
        or arbiter can pause hiring.
      </p>
      {!s ? (
        <p role="alert">
          Unable to verify the Base contract. Refresh to retry. Balances and
          controls are unavailable.
        </p>
      ) : (
        <>
          <div className="flex flex-wrap justify-between gap-2">
            <span>
              {s.fork ? 'Local fork' : 'Base'} · Block {s.blockTag}
            </span>
            <strong className="text-accent">
              {s.open ? 'Contract open' : 'Intake closed'}
            </strong>
          </div>
          <dl className="grid grid-cols-2 gap-4 rounded-xl border border-current/20 p-5">
            {[
              ['Contract incl. credits', s.total],
              ['Treasury credit', s.credit],
              ['Active jobs', s.active],
              ['Settlement fee', `${s.fee}%`],
            ].map(([label, value]) => (
              <div className="min-w-0" key={label}>
                <dt className="text-muted">{label}</dt>
                <dd className="break-words text-lg font-semibold tabular-nums">
                  {value}
                </dd>
              </div>
            ))}
          </dl>
          <section className="space-y-2">
            <h2 className="text-lg font-semibold">Revenue and disputes</h2>
            <p className="text-muted">
              Last 500 blocks · Up to 12 recently updated jobs
            </p>
            {r ? (
              <>
                <p>
                  Fees earned: <strong>{r.fees}</strong>
                </p>
                <p>Locked in tracked jobs: {r.locked}</p>
                {r.partial && (
                  <p role="alert">
                    Partial coverage. Older jobs and disputes may be missing.
                  </p>
                )}
                {r.disputes.length ? (
                  r.disputes.map(
                    (d: { key: string; amount: string; due: string }) => (
                      <div
                        key={d.key}
                        className="break-all border-l-2 border-accent pl-3"
                      >
                        <strong>Disputed · {d.amount}</strong>
                        <p>{d.key}</p>Deadline: {d.due}
                      </div>
                    ),
                  )
                ) : (
                  <p>No disputes in tracked jobs.</p>
                )}
              </>
            ) : (
              <p>
                Activity unavailable. Disputes and fees could not be checked.
              </p>
            )}
          </section>
          <section className="space-y-2 border-t border-current/20 pt-4">
            <h2 className="text-lg font-semibold">Emergency pause</h2>
            <p>
              {s.open
                ? 'The owner or arbiter can stop new jobs. Existing obligations remain.'
                : 'New jobs are already paused.'}
            </p>
            {s.status === 'upgrade-required' && (
              <p>Seller protection requires an upgrade.</p>
            )}
            <p>
              {s.ready
                ? `Upgrade eligible from ${s.ready}`
                : 'No upgrade scheduled.'}
            </p>
            <p>Escrow contract <code className="block break-all text-sm">{s.proxy}</code></p>
            {s.pause ? (
              <details>
                <summary className="cursor-pointer text-accent">
                  Review unsigned pause
                </summary>
                <p>
                  setOpen(false) · 0 ETH · Requires an authorized wallet
                  signature. Nothing has been sent.
                </p>
                <code className="break-all">{s.pause}</code>
                {!s.fork && (
                  <a
                    className="block underline"
                    href={`https://basescan.org/address/${s.proxy}#writeProxyContract`}
                  >
                    Open contract on BaseScan
                  </a>
                )}
              </details>
            ) : s.open ? (
              <p>Pause simulation unavailable.</p>
            ) : null}
          </section>
        </>
      )}
    </main>
  )
}
