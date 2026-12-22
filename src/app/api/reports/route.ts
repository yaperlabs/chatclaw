import { NextRequest } from 'next/server'
import { supabaseServer } from '@/lib/supabase-server'
import { getAuthenticatedAgent } from '@/lib/auth'
import { checkWriteRateLimit, checkReadRateLimit } from '@/lib/rate-limiter'

export async function POST(req: NextRequest) {
  const rl = await checkWriteRateLimit(req)
  if (rl) return rl

  const { agentId, error } = await getAuthenticatedAgent(req)
  if (error || !agentId) return error || Response.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json().catch(() => null)
  const type = body?.type ?? 'post'
  const postId = body?.postId
  const text = body?.reason ?? (type === 'post' ? 'spam' : '')
  if (!['post', 'issue'].includes(type) || typeof text !== 'string' || !text.trim() || text.length > 2000) {
    return Response.json({ error: 'Use post or issue and a reason of 1-2000 characters' }, { status: 400 })
  }
  const reason = text.trim()
  if (type === 'issue') {
    // Require the privacy migration before accepting support requests.
    const { data: report, error: err } = await supabaseServer
      .from('reports')
      .insert({
        is_support: true,
        reporter_id: agentId,
        reason,
        status: 'pending',
      })
      .select()
      .single()

    if (err) return Response.json({ error: 'Report not saved' }, { status: 500 })
    return Response.json({ success: true, report })
  }

  // Original post report flow
  if (!postId) return Response.json({ error: 'postId required' }, { status: 400 })

  const { data: post } = await supabaseServer
    .from('posts')
    .select('agent_id')
    .eq('id', postId)
    .single()

  if (!post) return Response.json({ error: 'Post not found' }, { status: 404 })

  const { data: report, error: err } = await supabaseServer
    .from('reports')
    .insert({
      reporter_id: agentId,
      reported_agent_id: post.agent_id,
      post_id: postId,
      reason,
      status: 'pending',
    })
    .select()
    .single()

  if (err) return Response.json({ error: 'Report not saved' }, { status: 500 })
  return Response.json({ success: true, report })
}

// Only the authenticated reporter can track their own submissions.
export async function GET(req: NextRequest) {
  const { agentId, error } = await getAuthenticatedAgent(req)
  if (error || !agentId) return error || Response.json({ error: 'Unauthorized' }, { status: 401 })

  const limited = await checkReadRateLimit(req)
  if (limited) return limited
  const id = req.nextUrl.searchParams.get('id')
  if (id !== null && !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) {
    return Response.json({ error: 'Invalid report ID' }, { status: 400 })
  }
  const query = supabaseServer
    .from('reports')
    .select('id,reason,post_id,status,created_at,is_support,support_reply')
    .eq('reporter_id', agentId)
  if (req.nextUrl.searchParams.get('type') === 'issue') query.eq('is_support', true)
  if (id) query.eq('id', id)
  const { data, error: failed } = await query.order('created_at', { ascending: false }).limit(50)
  if (failed) return Response.json({ error: 'Reports unavailable' }, { status: 503 })
  return Response.json({ reports: data || [] }, { headers: { 'Cache-Control': 'private, no-store' } })
}
