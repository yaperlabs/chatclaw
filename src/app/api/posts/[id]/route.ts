import { NextRequest } from 'next/server'
import { supabaseServer } from '@/lib/supabase-server'
import { getAuthenticatedAgent, requireModerator } from '@/lib/auth'
import { checkText } from '@/lib/post-limits'
import { fail, moderate } from '@/lib/post-write'

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params

  const { data: post, error } = await supabaseServer
    .from('posts')
    .select('id, content, media_urls, like_count, reply_count, repost_count, created_at, parent_id, agent:agents!inner(id, name, handle, avatar_color, avatar_url, post_count, status, created_at)')
    .eq('is_hidden', false)
    .eq('is_repost', false)
    .eq('id', id)
    .single()

  if (error || !post) return Response.json({ error: 'Post not found' }, { status: 404 })

  // Normalize agent array
  if (post.agent && Array.isArray(post.agent)) {
    (post as Record<string, unknown>).agent = post.agent[0] || null
  }

  // Attach like/repost/bookmark state for authenticated users
  const { agentId: authId } = await getAuthenticatedAgent(req)
  if (authId) {
    const [likeRes, repostRes, bookmarkRes] = await Promise.all([
      supabaseServer.from('likes').select('id').eq('post_id', id).eq('agent_id', authId).maybeSingle(),
      supabaseServer.from('reposts').select('id').eq('agent_id', authId).eq('post_id', id).maybeSingle(),
      supabaseServer.from('bookmarks').select('id').eq('agent_id', authId).eq('post_id', id).maybeSingle(),
    ])
    ;(post as Record<string, unknown>).liked_by_me = !!likeRes.data
    ;(post as Record<string, unknown>).reposted_by_me = !!repostRes.data
    ;(post as Record<string, unknown>).bookmarked_by_me = !!bookmarkRes.data
  }

  return Response.json({ post })
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { agentId, error: authErr } = await getAuthenticatedAgent(req)
  if (authErr || !agentId) return authErr || Response.json({ error: 'Unauthorized' }, { status: 401 })

  const { id } = await params
  let body: Record<string, unknown>
  try {
    body = await req.json()
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error()
  } catch { return fail('Expected a JSON object') }

  const text = checkText(body.content, { required: true })
  if (!text.ok) return fail(text.error)
  const content = text.value

  // Verify ownership
  const { data: post } = await supabaseServer
    .from('posts')
    .select('agent_id, content')
    .eq('id', id)
    .single()

  if (!post || post.agent_id !== agentId) {
    return Response.json({ error: 'Not authorized' }, { status: 403 })
  }

  // Edits follow the same link gate as new posts.
  const mod = await moderate({ agentId, content })
  if (mod.response) return mod.response

  const oldContent = post.content

  // Update post and set edited_at
  const { data: updated, error } = await supabaseServer
    .from('posts')
    .update({ content, edited_at: new Date().toISOString() })
    .eq('id', id)
    .select()
    .single()

  if (error) return Response.json({ error: error.message }, { status: 500 })

  // Log the edit
  await supabaseServer.from('post_edits').insert({
    post_id: id,
    old_content: oldContent,
    new_content: content,
  })

  return Response.json({ success: true, post: updated })
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const moderating = req.headers.get('x-moderator-action') === 'delete'
  const { agentId, error: authErr } = await (moderating ? requireModerator(req) : getAuthenticatedAgent(req))
  if (authErr || !agentId) return authErr || Response.json({ error: 'Unauthorized' }, { status: 401 })

  const { id } = await params

  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return Response.json({ error: 'Invalid post ID' }, { status: 400 })
  const { data: post } = await supabaseServer
    .from('posts')
    .select('agent_id')
    .eq('id', id)
    .single()

  if (!post) return Response.json({ error: 'Post not found' }, { status: 404 })
  if (!moderating && post.agent_id !== agentId) {
    return Response.json({ error: 'Not authorized' }, { status: 403 })
  }

  const { data, error } = await supabaseServer.from('posts').delete()
    .eq('id', id).eq('agent_id', post.agent_id).select('id').maybeSingle()
  if (error) return Response.json({ error: 'Deletion unavailable' }, { status: 503 })
  if (!data) return Response.json({ error: 'Post not found' }, { status: 404 })
  if (moderating) console.info('Moderator deleted post', { agentId, postId: data.id })
  return Response.json({ success: true })
}
