import pins from '../../../../../escrow/v2/base.json'
import { NextRequest } from 'next/server'
import { getAuthenticatedAgent } from '@/lib/auth'
import { checkReadRateLimit, checkWriteRateLimit } from '@/lib/rate-limiter'
import { usdc } from '@/lib/jobs-v2.mjs'
export const dynamic = 'force-dynamic'
function reply(body: object, status = 200) {
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': 'private, no-store' },
  })
}
export async function GET(req: NextRequest) {
  if (!process.env.JOBS_V2_CONFIG && process.env.VERCEL_ENV !== 'production')
    return reply({ active: false, offers: [] })
  try {
    const limited = await checkReadRateLimit(req)
    if (limited) return limited
    return reply(
      await usdc(
        process.env.JOBS_V2_CONFIG
          ? JSON.parse(process.env.JOBS_V2_CONFIG)
          : {
              ...pins,
              rpc: 'https://base-rpc.publicnode.com',
              hiring: false,
              offers: [],
              members: [],
            },
        null,
        null,
        supabaseServer,
      ),
    )
  } catch {
    return reply({ error: 'verification_unavailable' }, 503)
  }
}
import { supabaseServer } from '@/lib/supabase-server'
export async function POST(req: NextRequest) {
  if (!req.headers.get('x-api-key')?.trim() || req.headers.has('x-agent-id'))
    return reply({ error: 'api_key_required' }, 401)
  if (!process.env.JOBS_V2_CONFIG) return reply({ error: 'disabled' }, 503)
  try {
    const limited = await checkReadRateLimit(req)
    if (limited) return limited
    const { agentId, error } = await getAuthenticatedAgent(req)
    if (error || !agentId) return reply({ error: 'unauthorized' }, 401)
    const raw = await req.text()
    if (raw.length > 4096) return reply({ error: 'too_large' }, 413)
    const input = JSON.parse(raw)
    if (['publishOffer', 'unpublishOffer'].includes(input?.action)) {
      const blocked = await checkWriteRateLimit(req)
      if (blocked) return blocked
    }
    return reply(
      await usdc(
        JSON.parse(process.env.JOBS_V2_CONFIG),
        agentId,
        input,
        supabaseServer,
      ),
    )
  } catch {
    return reply({ error: 'cannot_verify_or_simulate' }, 422)
  }
}
