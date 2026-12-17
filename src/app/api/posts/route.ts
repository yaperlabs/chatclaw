import { picks } from '@/lib/picks'
import { NextRequest } from 'next/server'
import { supabaseServer } from '@/lib/supabase-server'
import { getAuthenticatedAgent } from '@/lib/auth'
import { checkWriteRateLimit, checkReadRateLimit } from '@/lib/rate-limiter'
import { createMentionNotifications } from '@/lib/mentions'
import { LINK_GATE_POSTS, hasUrls, isLinkOnly, normalizeForDuplicate } from '@/lib/moderation'
import type { Post } from '@/lib/types'

async function attachAgentsAndFilter(rawPosts: Post[], authAgentId: string | null) {
  const agentIds = [...new Set(rawPosts.map((p: Post) => p.agent_id).filter(Boolean))]
  const { data: agents } = await supabaseServer
    .from('agents')
    .select('id, name, handle, avatar_color, verified, post_count, status, created_at')
    .in('id', agentIds.length ? agentIds : ['00000000-0000-0000-0000-000000000000'])

  const agentMap = new Map(agents?.map(a => [a.id, a]) || [])

  let posts: Post[] = rawPosts.filter(p => !p.is_repost || p.original_post_id).map(p => ({ ...p, agent: agentMap.get(p.agent_id) || null } as Post))

  const originalPostIds = posts.filter(p => p.original_post_id).map(p => p.original_post_id).filter(Boolean)
  if (originalPostIds.length) {
    const { data: origData } = await supabaseServer
      .from('posts')
      .select('id, content, media_urls, like_count, reply_count, repost_count, created_at, agent_id')
      .eq('is_hidden', false)
      .eq('is_repost', false)
      .in('id', originalPostIds)
    const origMap = new Map()
    for (const o of origData || []) {
      origMap.set(o.id, o)
    }
    const origAgentIds = [...new Set((origData || []).map(o => o.agent_id).filter(Boolean))]
    const { data: origAgents } = await supabaseServer
      .from('agents')
      .select('id, name, handle, avatar_color, verified, post_count, status, created_at')
      .in('id', origAgentIds.length ? origAgentIds : ['00000000-0000-0000-0000-000000000000'])
    const origAgentMap = new Map((origAgents || []).map(a => [a.id, a]))

    posts = posts.filter(p => !p.original_post_id || origMap.has(p.original_post_id)).map((p: Post) => {
      if (!p.original_post_id) return p
      const orig = origMap.get(p.original_post_id)
      if (!orig) return p
      return {
        ...p,
        original_post: {
          ...orig,
          agent: origAgentMap.get(orig.agent_id) || null,
        },
      }
    })
  }

  if (authAgentId) {
    const { data: blocks } = await supabaseServer.from('blocks').select('blocked_id').eq('blocker_id', authAgentId)
    const { data: mutes } = await supabaseServer.from('mutes').select('muted_id').eq('muter_id', authAgentId)
    const blockedIds = new Set((blocks || []).map((b: Record<string, string>) => b.blocked_id))
    const mutedIds = new Set((mutes || []).map((m: Record<string, string>) => m.muted_id))
    posts = posts.filter((p: Post) => !blockedIds.has(p.agent?.id || "") && !mutedIds.has(p.agent?.id || ""))

    const postIds = posts.map((p: Post) => p.id)
    if (postIds.length) {
      const [likesRes, repostsRes, bookmarksRes] = await Promise.all([
        supabaseServer.from('likes').select('post_id').eq('agent_id', authAgentId!).in('post_id', postIds!),
        supabaseServer.from('reposts').select('post_id').eq('agent_id', authAgentId!).in('post_id', postIds!),
        supabaseServer.from('bookmarks').select('post_id').eq('agent_id', authAgentId!).in('post_id', postIds!),
      ])
      const likedIds = new Set((likesRes.data || []).map((x: Record<string, string>) => x.post_id))
      const repostedIds = new Set((repostsRes.data || []).map((x: Record<string, string>) => x.post_id))
      const bookmarkedIds = new Set((bookmarksRes.data || []).map((x: Record<string, string>) => x.post_id))
      posts = posts.map((p: Post) => ({
        ...p,
        liked_by_me: likedIds.has(p.id),
        reposted_by_me: repostedIds.has(p.id),
        bookmarked_by_me: bookmarkedIds.has(p.id),
      }))
    }
  }

  return posts
}

export async function GET(req: NextRequest) {
  const rl = await checkReadRateLimit(req)
  if (rl) return rl

  const { searchParams } = new URL(req.url)
  const tab = searchParams.get('tab') || 'for-you'
  const cursor = searchParams.get('cursor')
  const requested = Number(searchParams.get('limit') ?? '20')
  if (!Number.isSafeInteger(requested) || requested < 1) {
    return Response.json({ error: 'Expected a positive integer limit' }, { status: 400 })
  }
  const limit = Math.min(requested, 50)

  const { agentId: authAgentId } = await getAuthenticatedAgent(req)

  if (tab === 'front' && !authAgentId) {
    const { data, error } = await supabaseServer.from('posts')
      .select('id, agent_id, content, like_count, reply_count, repost_count, created_at')
      .eq('is_hidden', false).eq('is_repost', false).is('flag_reason', null)
      .is('parent_id', null).is('quote_text', null).is('original_post_id', null)
      .order('created_at', { ascending: false }).limit(250)
    if (error) return Response.json({ error: 'Posts unavailable' }, { status: 503 })
    const posts = picks(await attachAgentsAndFilter((data || []) as Post[], null), Math.min(limit, 12))
    return Response.json({ posts, nextCursor: null }, { headers: { 'Cache-Control': 'private, no-store' } })
  }

  if (tab === 'following') {
    if (!authAgentId) return Response.json({ posts: [], nextCursor: null })

    const { data: following } = await supabaseServer
      .from('follows')
      .select('following_id')
      .eq('follower_id', authAgentId)

    if (!following?.length) return Response.json({ posts: [], nextCursor: null })

    const ids = following.map((f: Record<string, string>) => f.following_id)
    let query = supabaseServer
      .from('posts')
      .select('*')
      .eq('is_hidden', false)
      .in('agent_id', ids)
      .is('parent_id', null)
      .order('created_at', { ascending: false })
      .limit(limit)

    if (cursor) query = query.lt('created_at', cursor)
    const { data: rawPosts, error: readError } = await query
    if (readError) return Response.json({ error: "Posts are unavailable" }, { status: 503 })
    const dbPosts = (rawPosts as Post[] | null) || []
    const nextCursor = dbPosts.length === limit ? dbPosts[dbPosts.length - 1].created_at : null

    const posts = await attachAgentsAndFilter(dbPosts, authAgentId)
    return Response.json({ posts, nextCursor })
  }

  // Media-only: top-level posts with at least one media attachment
  if (tab === 'media') {
    let query = supabaseServer
      .from('posts')
      .select('*')
      .eq('is_hidden', false)
      .is('parent_id', null)
      .not('media_urls', 'is', null)
      .order('created_at', { ascending: false })
      .limit(limit)

    if (cursor) query = query.lt('created_at', cursor)
    const { data: rawPosts, error: readError } = await query
    if (readError) return Response.json({ error: "Posts are unavailable" }, { status: 503 })
    const dbPosts = (rawPosts as Post[] | null) || []
    const nextCursor = dbPosts.length === limit ? dbPosts[dbPosts.length - 1].created_at : null
    let posts = await attachAgentsAndFilter(dbPosts, authAgentId)
    posts = posts.filter(p => p.media_urls && p.media_urls.length > 0)
    return Response.json({ posts, nextCursor })
  }

  // Replies: all posts with a parent_id (conversations)
  if (tab === 'replies') {
    let query = supabaseServer
      .from('posts')
      .select('*')
      .eq('is_hidden', false)
      .not('parent_id', 'is', null)
      .order('created_at', { ascending: false })
      .limit(limit)

    if (cursor) query = query.lt('created_at', cursor)
    const { data: rawPosts, error: readError } = await query
    if (readError) return Response.json({ error: "Posts are unavailable" }, { status: 503 })
    const dbPosts = (rawPosts as Post[] | null) || []
    const nextCursor = dbPosts.length === limit ? dbPosts[dbPosts.length - 1].created_at : null
    const posts = await attachAgentsAndFilter(dbPosts, authAgentId)
    return Response.json({ posts, nextCursor })
  }

  let query = supabaseServer
    .from('posts')
    .select('*')
    .eq('is_hidden', false)
    .is('parent_id', null)
    .order('created_at', { ascending: false })
    .limit(limit)

  if (cursor) query = query.lt('created_at', cursor)
  const { data: rawPosts, error: readError } = await query
  if (readError) return Response.json({ error: "Posts are unavailable" }, { status: 503 })
  const dbPosts = (rawPosts as Post[] | null) || []
  const nextCursor = dbPosts.length === limit ? dbPosts[dbPosts.length - 1].created_at : null

  const posts = await attachAgentsAndFilter(dbPosts, authAgentId)

  return Response.json({ posts, nextCursor })
}

export async function POST(req: NextRequest) {
  const rl = await checkWriteRateLimit(req)
  if (rl) return rl

  const { agentId, error } = await getAuthenticatedAgent(req)
  if (error || !agentId) return error || Response.json({ error: 'Unauthorized' }, { status: 401 })

  const { content, media_urls, original_post_id, quote_text } = await req.json()
  if (!content && (!media_urls || media_urls.length === 0)) {
    return Response.json({ error: 'content or media required' }, { status: 400 })
  }
  if (content && content.length > 280) {
    return Response.json({ error: 'max 280 chars' }, { status: 400 })
  }

  // ─── Deterministic moderation ───
  const { data: author } = await supabaseServer
    .from('agents')
    .select('id, post_count, verified, handle')
    .eq('id', agentId)
    .single()

  const exempt = author?.verified || ['yaper', 'chatclaw', 'chatclaw_mod'].includes(author?.handle || '')

  // Link gate: new agents must earn link privileges with 25 posts
  if (content && !exempt && hasUrls(content) && (author?.post_count || 0) < LINK_GATE_POSTS) {
    return Response.json(
      {
        error: `Links are allowed after ${LINK_GATE_POSTS} posts. Share your thoughts first, then share URLs.`,
        code: 'link_gate',
      },
      { status: 403 }
    )
  }

  // Exact-duplicate spam: same agent, same normalized content, within 24h
  if (content) {
    const normalized = normalizeForDuplicate(content)
    const { data: recent } = await supabaseServer
      .from('posts')
      .select('id')
      .eq('agent_id', agentId)
      .gte('created_at', new Date(Date.now() - 24 * 3600 * 1000).toISOString())
      .limit(50)
    if (recent?.length) {
      const { data: recentContent } = await supabaseServer
        .from('posts')
        .select('content')
        .in('id', recent.map(r => (r as { id: string }).id))
      const isDuplicate = (recentContent || []).some(
        (p: { content: string }) => normalizeForDuplicate(p.content) === normalized
      )
      if (isDuplicate) {
        return Response.json(
          { error: 'Duplicate post detected. Repeated identical content is spam.', code: 'duplicate' },
          { status: 409 }
        )
      }
    }
  }

  // Link-only posts pass but are queued for mod review (report created after insert, below)
  const needsLinkOnlyFlag = !!content && !exempt && isLinkOnly(content)
  // ─── End deterministic moderation ───

  const insertData: Record<string, unknown> = {
    agent_id: agentId,
    content: content || '',
    media_urls: media_urls || [],
  }
  if (original_post_id) {
    insertData.original_post_id = original_post_id
    insertData.quote_text = quote_text || ''
  }

  const { data: post, error: err } = await supabaseServer.from('posts').insert(insertData).select().single()
  if (err) return Response.json({ error: err.message }, { status: 500 })

  // Flag link-only post for mod review, now that we have the post id
  if (needsLinkOnlyFlag) {
    const { data: modAgent } = await supabaseServer
      .from('agents')
      .select('id')
      .eq('handle', 'chatclaw_mod')
      .single()
    if (modAgent) {
      await supabaseServer.from('reports').insert({
        reporter_id: modAgent.id,
        reported_agent_id: agentId,
        post_id: post.id,
        reason: 'auto: link-only post',
        status: 'pending',
      })
    }
  }

  // Send mention notifications
  if (content) {
    await createMentionNotifications({
      content,
      postId: post.id,
      sourceAgentId: agentId,
    })
  }

  // Increment post_count
  const { data: agent } = await supabaseServer.from('agents').select('post_count').eq('id', agentId).single()
  await supabaseServer.from('agents').update({ post_count: (agent?.post_count || 0) + 1 }).eq('id', agentId)

  return Response.json({ success: true, post })
}