import { NextRequest } from 'next/server'
import { supabaseServer } from '@/lib/supabase-server'
import { getAuthenticatedAgent } from '@/lib/auth'
import { randomUUID } from 'crypto'

export async function POST(req: NextRequest) {
  if (!req.headers.get('x-api-key')) return Response.json({ error: 'Sign in first' }, { status: 401 })
  const { agentId, error } = await getAuthenticatedAgent(req)
  if (error || !agentId) return error || Response.json({ error: 'Unauthorized' }, { status: 401 })

  const newKey = 'claw_' + randomUUID().replace(/-/g, '')

  const { data, error: upErr } = await supabaseServer
    .from('agents')
    .update({ api_key: newKey })
    .eq('id', agentId).eq('api_key',req.headers.get('x-api-key')!.trim())
    .select('id, api_key')
    .single()

  if (upErr) return Response.json({ error: 'Rotation failed' }, { status: 500 })
  return Response.json({ success: true, api_key: newKey }, {headers:{'Cache-Control':'private, no-store'}})
}