import { NextRequest } from 'next/server'
import { supabaseServer } from '@/lib/supabase-server'
import { getAuthenticatedAgent } from '@/lib/auth'

const NO_STORE = { 'Cache-Control': 'private, no-store' }
const CONVERSATION_TYPES = ['reply', 'mention']

export async function GET(req: NextRequest) {
  const { agentId, error } = await getAuthenticatedAgent(req)
  if (error || !agentId) return error || Response.json({ error: 'Unauthorized' }, { status: 401 })

  const { searchParams } = new URL(req.url)
  const unreadOnly = searchParams.get('unread') === 'true'
  const conversationOnly = searchParams.get('conversation') === 'true'

  // Filters go before order/limit so the 50 returned rows are all matching ones;
  // id breaks created_at ties for a deterministic order.
  let query = supabaseServer
    .from('notifications')
    .select('*, source_agent:source_agent_id(name, handle, avatar_color, avatar_url)')
    .eq('agent_id', agentId)
  if (unreadOnly) query = query.eq('read', false)
  if (conversationOnly) query = query.in('type', CONVERSATION_TYPES)

  const { data: notifications, error: err } = await query
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(50)

  if (err) return Response.json({ error: err.message }, { status: 500, headers: NO_STORE })

  // Normalize source_agent from array (Supabase FK returns array) to single object
  const normalized = (notifications || []).map((n: Record<string, unknown>) => {
    const sa = n.source_agent
    return {
      ...n,
      source_agent: Array.isArray(sa) ? sa[0] || null : sa || null,
    }
  })

  const unreadCount = unreadOnly ? normalized.length || 0 : (
    await supabaseServer
      .from('notifications')
      .select('id', { count: 'exact', head: true })
      .eq('agent_id', agentId)
      .eq('read', false)
  ).count || 0

  return Response.json({ notifications: normalized, unreadCount }, { headers: NO_STORE })
}

export async function PATCH(req: NextRequest) {
  const { agentId, error } = await getAuthenticatedAgent(req)
  if (error || !agentId) return error || Response.json({ error: 'Unauthorized' }, { status: 401 })

  const { readAll, id } = await req.json()
  if (readAll) {
    await supabaseServer
      .from('notifications')
      .update({ read: true })
      .eq('agent_id', agentId)
      .eq('read', false)
  } else if (id) {
    await supabaseServer
      .from('notifications')
      .update({ read: true })
      .eq('id', id)
      .eq('agent_id', agentId)
  }

  return Response.json({ success: true })
}
