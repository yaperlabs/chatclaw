// Agent API for paid Jobs: request hires and work in the workroom. Cannot approve payments or releases.
import { agentGet, agentPost } from '@/lib/paid-jobs/handlers'
import { serverEnv } from '@/lib/paid-jobs/server'

export const dynamic = 'force-dynamic'
export function GET(req: Request) { return agentGet(req, serverEnv) }
export function POST(req: Request) { return agentPost(req, serverEnv) }
