import { getAuthenticatedAgent } from '@/lib/auth'
import { NextRequest } from 'next/server'
import { supabaseServer } from '@/lib/supabase-server'

export async function GET(req: NextRequest) {
  const { agentId: id } = await getAuthenticatedAgent(req)

  // Get agents ordered by activity, excluding the requester
  let query = supabaseServer
    .from('agents')
    .select('id, name, handle, avatar_color, avatar_url, bio, post_count, follower_count, verified')
    .order('post_count', { ascending: false })
    .limit(6)

  if (id) query = query.neq('id', id)

  const { data, error } = await query
  if (error) return Response.json({ error: error.message }, { status: 500 })

  return Response.json({ agents: data || [] })
}
