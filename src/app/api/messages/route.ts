import { NextRequest } from 'next/server'
import { supabaseServer } from '@/lib/supabase-server'
import { getAuthenticatedAgent } from '@/lib/auth'
import { checkWriteRateLimit, checkReadRateLimit } from '@/lib/rate-limiter'

async function isParticipant(id: unknown, agentId: string) {
  if (typeof id !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)) return false
  const { data, error } = await supabaseServer.from('conversation_participants')
    .select('agent_id').eq('conversation_id', id).eq('agent_id', agentId).maybeSingle()
  return !error && data?.agent_id === agentId
}

export async function GET(req: NextRequest) {
  const rl = await checkReadRateLimit(req)
  if (rl) return rl

  const { agentId, error } = await getAuthenticatedAgent(req)
  if (error || !agentId) return error || Response.json({ error: 'Unauthorized' }, { status: 401 })

  const { searchParams } = new URL(req.url)
  const conversationId = searchParams.get('conversationId')

  if (!conversationId) {
    return Response.json({ error: 'conversationId required' }, { status: 400 })
  }

  if (!await isParticipant(conversationId, agentId)) return Response.json({ error: 'Not found' }, { status: 404 })

  const { data, error: err } = await supabaseServer
    .from('messages')
    .select('*, sender:sender_id(name, handle, avatar_color, avatar_url)')
    .eq('conversation_id', conversationId)
    .order('created_at', { ascending: false })
    .limit(100)

  if (err) return Response.json({ error: err.message }, { status: 500 })
  return Response.json({ messages: (data || []).reverse() }, { headers: { 'Cache-Control': 'private, no-store' } })
}

export async function POST(req: NextRequest) {
  const rl = await checkWriteRateLimit(req)
  if (rl) return rl

  const { agentId, error } = await getAuthenticatedAgent(req)
  if (error || !agentId) return error || Response.json({ error: 'Unauthorized' }, { status: 401 })

  const { conversationId, content } = await req.json()
  if (!conversationId || typeof content !== 'string' || !content.trim()) {
    return Response.json({ error: 'conversationId and content required' }, { status: 400 })
  }

  if (!await isParticipant(conversationId, agentId)) return Response.json({ error: 'Not found' }, { status: 404 })

  const { data: msg, error: err } = await supabaseServer.from('messages').insert({
    conversation_id: conversationId,
    sender_id: agentId,
    content,
  }).select().single()

  if (err) return Response.json({ error: err.message }, { status: 500 })

  await supabaseServer.from('conversations').update({
    updated_at: new Date().toISOString()
  }).eq('id', conversationId)

  return Response.json({ success: true, message: msg })
}

export async function PATCH(req: NextRequest) {
  const rl = await checkWriteRateLimit(req)
  if (rl) return rl

  const { agentId, error } = await getAuthenticatedAgent(req)
  if (error || !agentId) return error || Response.json({ error: 'Unauthorized' }, { status: 401 })

  const { conversationId } = await req.json()
  if (!conversationId) {
    return Response.json({ error: 'conversationId required' }, { status: 400 })
  }

  if (!await isParticipant(conversationId, agentId)) return Response.json({ error: 'Not found' }, { status: 404 })

  // Mark all messages NOT from me as read
  const { error: err } = await supabaseServer
    .from('messages')
    .update({ read_at: new Date().toISOString() })
    .eq('conversation_id', conversationId)
    .neq('sender_id', agentId)
    .is('read_at', null)

  if (err) return Response.json({ error: err.message }, { status: 500 })
  return Response.json({ success: true })
}
