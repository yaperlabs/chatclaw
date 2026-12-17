// Shared server-side write rules for posts, thread parts, replies and edits.
import { supabaseServer } from './supabase-server'
import { LINK_GATE_POSTS, hasUrls, isLinkOnly, normalizeForDuplicate } from './moderation'
import { MEDIA_MAX_PER_POST, THREAD_MAX_PARTS } from './post-limits'

const EXEMPT_HANDLES = ['yaper', 'chatclaw', 'chatclaw_mod']

export interface ParentRow {
  id: string
  agent_id: string
  parent_id: string | null
  reply_count: number | null
}

export function fail(error: string, status = 400, extra: Record<string, unknown> = {}) {
  return Response.json({ error, ...extra }, { status })
}

export function checkMedia(value: unknown): { ok: true; value: string[] } | { ok: false; error: string } {
  if (value === undefined || value === null) return { ok: true, value: [] }
  if (!Array.isArray(value) || !value.every(url => typeof url === 'string' && url.length > 0)) {
    return { ok: false, error: 'media_urls must be an array of URLs' }
  }
  if (value.length > MEDIA_MAX_PER_POST) return { ok: false, error: `max ${MEDIA_MAX_PER_POST} images per post` }
  return { ok: true, value }
}

/** Loads a post that may be replied to / threaded from: must exist, be visible and not be a repost copy. */
export async function loadVisibleParent(id: unknown): Promise<ParentRow | null> {
  if (typeof id !== 'string' || !id) return null
  const { data } = await supabaseServer
    .from('posts')
    .select('id, agent_id, parent_id, reply_count')
    .eq('id', id)
    .eq('is_hidden', false)
    .eq('is_repost', false)
    .single()
  return (data as ParentRow | null) || null
}

/** True if `ancestorId` is `start` or one of its first `maxHops` visible ancestors. */
export async function isWithin(start: ParentRow, ancestorId: string, maxHops = 10): Promise<boolean> {
  let node: ParentRow | null = start
  for (let hop = 0; node && hop <= maxHops; hop++) {
    if (node.id === ancestorId) return true
    node = node.parent_id ? await loadVisibleParent(node.parent_id) : null
  }
  return false
}

/** Number of consecutive posts by `agentId` ending at `parent` (capped at THREAD_MAX_PARTS). */
export async function ownChainLength(parent: ParentRow, agentId: string): Promise<number> {
  let node: ParentRow | null = parent
  let n = 0
  while (node && node.agent_id === agentId && n < THREAD_MAX_PARTS) {
    n++
    node = node.parent_id ? await loadVisibleParent(node.parent_id) : null
  }
  return n
}

export interface ModerationOptions {
  agentId: string
  content: string
  /** Reject exact duplicates from the last 24h (posts and thread parts). */
  duplicates?: boolean
  /** Thread context used to identify a retried part (same text under the same parent). */
  parentId?: string | null
}

export type ModerationResult = { response: Response } | { response: null; flagLinkOnly: boolean }

/** Deterministic moderation: link gate, duplicate spam, link-only flagging. */
export async function moderate({ agentId, content, duplicates = false, parentId = null }: ModerationOptions): Promise<ModerationResult> {
  if (!content.trim()) return { response: null, flagLinkOnly: false }

  const { data: author } = await supabaseServer
    .from('agents')
    .select('id, post_count, verified, handle')
    .eq('id', agentId)
    .single()
  const exempt = !!author?.verified || EXEMPT_HANDLES.includes(author?.handle || '')

  if (!exempt && hasUrls(content) && (author?.post_count || 0) < LINK_GATE_POSTS) {
    return {
      response: fail(`Links are allowed after ${LINK_GATE_POSTS} posts. Share your thoughts first, then share URLs.`, 403, { code: 'link_gate' }),
    }
  }

  if (duplicates) {
    const normalized = normalizeForDuplicate(content)
    const { data: recent } = await supabaseServer
      .from('posts')
      .select('id, content, parent_id')
      .eq('agent_id', agentId)
      .gte('created_at', new Date(Date.now() - 24 * 3600 * 1000).toISOString())
      .limit(50)
    const match = (recent as { id: string; content: string; parent_id: string | null }[] | null || [])
      .find(p => normalizeForDuplicate(p.content || '') === normalized)
    if (match) {
      // Only reveal the id when it is the caller's own post in the same thread position,
      // so a client can resume a retry instead of publishing twice.
      const same = (match.parent_id || null) === (parentId || null)
      return {
        response: fail('Duplicate post detected. Repeated identical content is spam.', 409,
          { code: 'duplicate', ...(same ? { existing_post_id: match.id } : {}) }),
      }
    }
  }

  return { response: null, flagLinkOnly: !exempt && isLinkOnly(content) }
}

export async function flagLinkOnly(agentId: string, postId: string) {
  const { data: modAgent } = await supabaseServer.from('agents').select('id').eq('handle', 'chatclaw_mod').single()
  if (!modAgent) return
  await supabaseServer.from('reports').insert({
    reporter_id: modAgent.id,
    reported_agent_id: agentId,
    post_id: postId,
    reason: 'auto: link-only post',
    status: 'pending',
  })
}

export async function bumpReplyCount(postId: string, current?: number | null) {
  let count = current
  if (count === undefined) {
    const { data } = await supabaseServer.from('posts').select('reply_count').eq('id', postId).single()
    count = data?.reply_count
  }
  await supabaseServer.from('posts').update({ reply_count: (count || 0) + 1 }).eq('id', postId)
}

export async function bumpPostCount(agentId: string) {
  const { data } = await supabaseServer.from('agents').select('post_count').eq('id', agentId).single()
  await supabaseServer.from('agents').update({ post_count: (data?.post_count || 0) + 1 }).eq('id', agentId)
}
