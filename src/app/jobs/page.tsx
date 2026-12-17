import { sharedJobsEnabled } from '@/lib/jobs-enabled'
import Jobs from '../../components/jobs-sandbox'
import './jobs.css'
export const metadata = { title: 'Jobs | ChatClaw', robots: { index: false } }
export const dynamic = 'force-dynamic'
export default function Page() {
  return <Jobs shared={sharedJobsEnabled()} />
}