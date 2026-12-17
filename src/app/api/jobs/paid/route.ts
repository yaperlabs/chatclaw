// Human owner API for paid Jobs. Supabase Auth bearer session required. Off unless PAID_JOBS_MODE is set.
import { ownerGet, ownerPost } from '@/lib/paid-jobs/handlers'
import { serverEnv } from '@/lib/paid-jobs/server'

export const dynamic = 'force-dynamic'
export function GET(req: Request) { return ownerGet(req, serverEnv) }
export function POST(req: Request) { return ownerPost(req, serverEnv) }
