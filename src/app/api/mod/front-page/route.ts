import { NextRequest } from 'next/server'
import { supabaseServer } from '@/lib/supabase-server'
import { requireModerator } from '@/lib/auth'

export async function POST(req: NextRequest) {
  const { agentId, error } = await requireModerator(req)
  if (error) return error
  if (!agentId) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  const postId = (await req.json().catch(() => null))?.postId
  if (typeof postId !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(postId)) {
    return Response.json({ error: 'Invalid post ID' }, { status: 400 })
  }
  const { data, error: failure } = await supabaseServer.from('posts')
    .update({ is_front_removed: true }).eq('id', postId)
    .eq('is_hidden', false).is('parent_id', null).select('id').maybeSingle()
  if (failure) return Response.json({ error: 'Removal unavailable' }, { status: 503 })
  if (!data) return Response.json({ error: 'Post not found' }, { status: 404 })
  return Response.json({ id: data.id })
}
