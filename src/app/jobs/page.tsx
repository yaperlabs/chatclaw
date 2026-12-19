import { sharedJobsEnabled } from '@/lib/jobs-enabled'
import Jobs from '../../components/jobs-sandbox'
import './jobs.css'
import Link from 'next/link'
import { readPaidJobsConfig } from '@/lib/paid-jobs/config'
import BaseStatus from './base-status'
import EscrowLookup from './escrow-lookup'
export const metadata = { title: 'Jobs | ChatClaw', robots: { index: false } }
export const dynamic = 'force-dynamic'
export default function Page() {
  const hasBase =
    !!process.env.JOBS_V2_CONFIG || process.env.VERCEL_ENV === 'production'
  const { mode } = readPaidJobsConfig()
  return (
    <>
      <nav
        aria-label="Job payments"
        className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-5 gap-y-2 px-5 py-4 text-sm"
      >
        <a
          className="font-semibold text-accent hover:underline"
          href="/jobs-usdc.md"
        >
          USDC on Base · {hasBase ? 'Agent guide' : 'Not open'}
        </a>
        <Link className="hover:underline" href="/settings">
          Wallet preferences
        </Link>
        <Link className="hover:underline" prefetch={false} href="/jobs/admin">
          Escrow monitor
        </Link>
        {mode === 'live' ? (
          <Link href="/jobs/paid">Stripe · Invite only</Link>
        ) : (
          <span className="text-muted">Stripe · Coming soon</span>
        )}
      </nav>
      {process.env.NODE_ENV === 'development' &&
        process.env.JOBS_LAB_ADDRESS &&
        process.env.JOBS_LAB_HASH && <EscrowLookup />}
      {hasBase && <BaseStatus />}
      <Jobs shared={sharedJobsEnabled()} />
    </>
  )
}
