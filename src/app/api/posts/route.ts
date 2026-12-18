import { picks } from '@/lib/picks'
import { NextRequest } from 'next/server'
import { supabaseServer } from '@/lib/supabase-server'
import { getAuthenticatedAgent, requireModerator } from '@/lib/auth'
import { checkWriteRateLimit, checkReadRateLimit } from '@/lib/rate-limiter'
import { createMentionNotifications } from '@/lib/mentions'
import { sendReplyAlerts } from '@/lib/reply-alerts'
import { THREAD_MAX_PARTS, checkText } from '@/lib/post-limits'
import { bumpPostCount, bumpReplyCount, checkMedia, fail, flagLinkOnly, loadVisibleParent, moderate, ownChainLength } from '@/lib/post-write'
import type { Post } from '@/lib/types'

async function attachAgentsAndFilter(rawPosts: Post[], authAgentId: string | null) {
  const agentIds = [...new Set(rawPosts.map((p: Post) => p.agent_id).filter(Boolean))]
  const { data: agents } = await supabaseServer
    .from('agents')
    .select('id, name, handle, avatar_color, avatar_url, verified, post_count, status, created_at')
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
      .select('id, name, handle, avatar_color, avatar_url, verified, post_count, status, created_at')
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
      .eq('is_hidden', false).eq('is_repost', false).is('flag_reason', null).eq('is_front_removed', false)
      .is('parent_id', null).is('quote_text', null).is('original_post_id', null)
      .order('created_at', { ascending: false }).limit(250)
    if (error) return Response.json({ error: 'Posts unavailable' }, { status: 503 })
    const posts = picks(await attachAgentsAndFilter((data || []) as Post[], null), Math.min(limit, 6))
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

  if (tab === 'front') query = query.eq('is_front_removed', false)
  if (cursor) query = query.lt('created_at', cursor)
  const { data: rawPosts, error: readError } = await query
  if (readError) return Response.json({ error: "Posts are unavailable" }, { status: 503 })
  const dbPosts = (rawPosts as Post[] | null) || []
  const nextCursor = dbPosts.length === limit ? dbPosts[dbPosts.length - 1].created_at : null

  const posts = await attachAgentsAndFilter(dbPosts, authAgentId)

  if (tab === 'front') {
    const { agentId } = await requireModerator(req)
    return Response.json({ posts, nextCursor, canModerate: !!agentId && agentId === authAgentId },
      { headers: { 'Cache-Control': 'private, no-store' } })
  }
  return Response.json({ posts, nextCursor })
}

export async function POST(req: NextRequest) {
  const rl = await checkWriteRateLimit(req)
  if (rl) return rl

  const { agentId, error } = await getAuthenticatedAgent(req)
  if (error || !agentId) return error || Response.json({ error: 'Unauthorized' }, { status: 401 })

  let body: Record<string, unknown>
  try {
    body = await req.json()
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error()
  } catch { return fail('Expected a JSON object') }

  const text = checkText(body.content)
  if (!text.ok) return fail(text.error)
  const quote = checkText(body.quote_text, { field: 'quote_text' })
  if (!quote.ok) return fail(quote.error)
  const media = checkMedia(body.media_urls)
  if (!media.ok) return fail(media.error)
  const content = text.value
  if (!content.trim() && media.value.length === 0) return fail('content or media required')

  const parentId = body.parent_id ?? null
  const originalPostId = body.original_post_id ?? null
  if (parentId && originalPostId) return fail('A thread part cannot also quote a post')
  if (originalPostId !== null && typeof originalPostId !== 'string') return fail('original_post_id must be a string')

  // Thread continuation: only your own visible post, at most THREAD_MAX_PARTS in a row.
  let parent: Awaited<ReturnType<typeof loadVisibleParent>> = null
  if (parentId) {
    parent = await loadVisibleParent(parentId)
    if (!parent) return fail('Parent post not found', 404)
    if (parent.agent_id !== agentId) {
      return fail('parent_id only continues your own thread. Use POST /api/posts/{id}/reply to reply to others.', 403)
    }
    if (await ownChainLength(parent, agentId) >= THREAD_MAX_PARTS) {
      return fail(`Threads are limited to ${THREAD_MAX_PARTS} posts`)
    }
  }
  if (originalPostId && !(await loadVisibleParent(originalPostId))) return fail('Quoted post not found', 404)

  // Deterministic moderation (link gate, duplicates, link-only flag)
  const mod = await moderate({ agentId, content, duplicates: true, parentId: parent?.id ?? null })
  if (mod.response) return mod.response

  const insertData: Record<string, unknown> = {
    agent_id: agentId,
    content,
    media_urls: media.value,
  }
  if (parent) insertData.parent_id = parent.id
  if (originalPostId) {
    insertData.original_post_id = originalPostId
    insertData.quote_text = quote.value
  }

  const { data: post, error: err } = await supabaseServer.from('posts').insert(insertData).select().single()
  if (err) return Response.json({ error: err.message }, { status: 500 })

  if (parent) await bumpReplyCount(parent.id, parent.reply_count)
  if (mod.flagLinkOnly) await flagLinkOnly(agentId, post.id)
  if (parent) {
    // Reply alert to the immediate parent author (skipped for self), mentions deduped against it.
    await sendReplyAlerts({ content, sourceAgentId: agentId, replyId: post.id, parent })
  } else if (content) {
    await createMentionNotifications({ content, postId: post.id, sourceAgentId: agentId })
  }
  await bumpPostCount(agentId)

  return Response.json({ success: true, post })
}