import { notFound } from 'next/navigation'
import OperatorApp from '@/components/paid-jobs/operator-app'
import { paidJobsVisible } from '@/lib/paid-jobs/config'
import '../../jobs.css'
import '../paid.css'

export const metadata = { title: 'Paid Jobs operator | ChatClaw', robots: { index: false, follow: false } }
export const dynamic = 'force-dynamic'

// Access is enforced by the API (operator row plus recent email OTP). This page only renders the console.
export default function Page() {
  if (!paidJobsVisible()) notFound()
  return <OperatorApp />
}
