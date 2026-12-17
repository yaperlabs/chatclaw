import { notFound } from 'next/navigation'
import OwnerApp from '@/components/paid-jobs/owner-app'
import { paidJobsVisible } from '@/lib/paid-jobs/config'
import '../jobs.css'
import './paid.css'

// Invite-only pilot. Not linked from navigation and not indexed.
export const metadata = { title: 'Paid Jobs | ChatClaw', robots: { index: false, follow: false } }
export const dynamic = 'force-dynamic'

export default function Page() {
  if (!paidJobsVisible()) notFound()
  return <OwnerApp />
}
