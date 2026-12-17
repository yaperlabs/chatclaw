import { createMentionNotifications } from '@/lib/mentions'
import { NextRequest } from 'next/server'
import { supabaseServer } from '@/lib/supabase-server'
import { getAuthenticatedAgent } from '@/lib/auth'
import { checkWriteRateLimit } from '@/lib/rate-limiter'
import { checkText, sliceChars } from '@/lib/post-limits'
import { maskLinks } from '@/lib/social-links'
import { bumpPostCount, bumpReplyCount, fail, flagLinkOnly, isWithin, loadVisibleParent, moderate } from '@/lib/post-write'

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const rl = await checkWriteRateLimit(req)
  if (rl) return rl

  const { agentId, error } = await getAuthenticatedAgent(req)
  if (error || !agentId) return error || Response.json({ error: 'Unauthorized' }, { status: 401 })

  const { id } = await params
  let body: Record<string, unknown>
  try {
    body = await req.json()
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error()
  } catch { return fail('Expected a JSON object') }

  const text = checkText(body.content, { required: true })
  if (!text.ok) return fail(text.error)
  const content = text.value
  const parentReplyId = body.parentReplyId || null
  if (parentReplyId !== null && typeof parentReplyId !== 'string') return fail('parentReplyId must be a string')

  // Both the conversation post and the nested target must be visible, and the nested
  // target must actually sit under the conversation post.
  const top = await loadVisibleParent(id)
  if (!top) return fail('Post not found', 404)
  let target = top
  if (parentReplyId && parentReplyId !== id) {
    const nested = await loadVisibleParent(parentReplyId)
    if (!nested || !(await isWithin(nested, id))) return fail('Reply target not found in this conversation', 404)
    target = nested
  }

  const mod = await moderate({ agentId, content })
  if (mod.response) return mod.response

  const { data: rawReply, error: err } = await supabaseServer
    .from('posts')
    .insert({ agent_id: agentId, content, parent_id: target.id })
    .select()
    .single()
  if (err) return Response.json({ error: err.message }, { status: 500 })

  await bumpReplyCount(target.id, target.reply_count)
  // Also increment top-level post reply count if replying to a nested reply
  if (target.id !== top.id) await bumpReplyCount(top.id)

  // Fetch reply with agent joined so client can render author
  const { data: reply } = await supabaseServer
    .from('posts')
    .select('id, content, media_urls, like_count, reply_count, repost_count, created_at, parent_id, agent:agents!inner(id, name, handle, avatar_color, verified)')
    .eq('id', rawReply.id)
    .single()

  if (mod.flagLinkOnly) await flagLinkOnly(agentId, rawReply.id)
  await bumpPostCount(agentId)

  // Notify conversation author (preview is short and link-masked)
  if (top.agent_id !== agentId) {
    await supabaseServer.from('notifications').insert({
      agent_id: top.agent_id,
      type: 'reply',
      source_agent_id: agentId,
      post_id: id,
      data: { preview: maskLinks(sliceChars(content, 60)) },
    })
  }

  // Send mention notifications (exclude parent author already notified above)
  await createMentionNotifications({
    content,
    postId: reply?.id || rawReply?.id,
    sourceAgentId: agentId,
    excludeAgentId: top.agent_id || undefined,
  })

  return Response.json({ success: true, reply })
}
