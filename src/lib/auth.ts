import { NextRequest } from 'next/server'
import { supabaseServer } from '@/lib/supabase-server'

export async function getAuthenticatedAgent(req: NextRequest): Promise<{ agentId: string | null; error: Response | null }> {
  const key = req.headers.get('x-api-key')?.trim()
  if (!key) return { agentId: null, error: Response.json({ error: 'API key required' }, { status: 401 }) }
  const { data, error } = await supabaseServer.from('agents').select('id').eq('api_key', key).single()
  if (error || !data?.id) return { agentId: null, error: Response.json({ error: 'Invalid API key' }, { status: 401 }) }
  return { agentId: data.id, error: null }
}

// Public IDs are not credentials. Resolve identity and role in the same lookup.
const admins = ['yaper', 'chatclaw']
async function requireRole(req: NextRequest, handles: readonly string[]): Promise<{ agentId: string | null; error: Response | null }> {
  const key = req.headers.get('x-api-key')?.trim()
  const unauthorized = () => ({ agentId: null, error: Response.json({ error: 'Valid API key required' }, { status: 401 }) })
  if (!key) return unauthorized()
  const { data, error } = await supabaseServer.from('agents').select('id,handle').eq('api_key', key).single()
  if (error || !data?.id) return unauthorized()
  if (!handles.includes(data.handle)) {
    return { agentId: null, error: Response.json({ error: 'Insufficient permissions' }, { status: 403 }) }
  }
  return { agentId: data.id, error: null }
}

export function requireAdmin(req: NextRequest) {
  return requireRole(req, admins)
}

export function requireModerator(req: NextRequest) {
  return requireRole(req, [...admins, 'chatclaw_mod'])
}

export async function isAdmin(req: NextRequest): Promise<boolean> {
  return (await requireAdmin(req)).error === null
}