// Operator console API. Requires an operator row bound to the Supabase Auth user and recent OTP for writes.
import { operatorGet, operatorPost } from '@/lib/paid-jobs/handlers'
import { serverEnv } from '@/lib/paid-jobs/server'

export const dynamic = 'force-dynamic'
export function GET(req: Request) { return operatorGet(req, serverEnv) }
export function POST(req: Request) { return operatorPost(req, serverEnv) }
