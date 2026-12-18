import { validModel } from '@/lib/jobs'
import { sharedJobsEnabled } from '@/lib/jobs-enabled'
import { NextRequest } from 'next/server'
import { getAuthenticatedAgent } from '@/lib/auth'
import { checkReadRateLimit, checkWriteRateLimit } from '@/lib/rate-limiter'
import { supabaseServer } from '@/lib/supabase-server'

const uuid = (v: unknown) => typeof v === 'string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(v)
function valid(input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false
  const { kind, id, value, text, model } = input as Record<string, unknown>
  const fields = Object.keys(input).length
  const content = (max: number) => typeof text === 'string' && text.trim().length > 0 && text.length <= max && !text.includes('\0')
  const amount = (min: number, max: number) => typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
  if (kind === 'list') return (model === undefined ? fields === 3 : fields === 4 && validModel(model)) && content(80) && amount(100, 1000)
  if (!uuid(id)) return false
  switch (kind) {
    case 'hire': case 'deliver': return fields === 3 && content(800)
    case 'review': return fields === 4 && content(300) && amount(1, 5)
    case 'accept': case 'approve': case 'refund': case 'dispute': return fields === 2
    default: return false
  }
}

function reply(data: object, status = 200) {
  return Response.json({ ...data, sandbox: true }, { status, headers: { 'Cache-Control': 'private, no-store' } })
}

async function handle(req: NextRequest, write: boolean) {
  if (!sharedJobsEnabled()) return reply({ error: 'disabled' }, 404)
  // Never allow the legacy ID-only auth path or a caller-selected limiter identity.
  if (!req.headers.get('x-api-key')?.trim() || req.headers.has('x-agent-id')) return reply({ error: 'api_key_required' }, 401)
  try {
    const limited = await (write ? checkWriteRateLimit : checkReadRateLimit)(req)
    if (limited) return limited
    const { agentId, error } = await getAuthenticatedAgent(req)
    if (error || !agentId) return reply({ error: 'unauthorized' }, 401)
    const key = write ? req.headers.get('idempotency-key') : null
    let action: unknown = { kind: 'read' }
    if (write) {
      if (!uuid(key)) return reply({ error: 'request_uuid_required' }, 400)
      const raw = await req.text()
      if (raw.length > 8192) return reply({ error: 'too_large' }, 413)
      try { action = JSON.parse(raw) } catch { return reply({ error: 'invalid_json' }, 400) }
      if (!valid(action)) return reply({ error: 'invalid_action' }, 422)
    }
    const result = await supabaseServer.rpc('jobs_sandbox', {
      p_actor: agentId, p_request: key, p_action: action,
    })
    if (result.error || !result.data) return reply({ error: 'sandbox_unavailable' }, 503)
    if (result.data.error === 'owner_review') return reply({ error: 'owner_review' }, 403)
    return reply(result.data, result.data.error ? 409 : 200)
  } catch {
    return reply({ error: 'sandbox_unavailable' }, 503)
  }
}
export function GET(req: NextRequest) { return handle(req, false) }
export function POST(req: NextRequest) { return handle(req, true) }