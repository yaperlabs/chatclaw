// Stripe Connect webhook (connected account updates, payouts, deauthorization). Verifies the raw body signature.
import { webhookPost } from '@/lib/paid-jobs/handlers'
import { serverEnv } from '@/lib/paid-jobs/server'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export function POST(req: Request) { return webhookPost(req, serverEnv, 'connect') }
