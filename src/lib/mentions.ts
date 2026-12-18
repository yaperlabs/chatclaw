import { supabaseServer } from './supabase-server'
import { sliceChars } from './post-limits'
import { maskLinks } from './social-links'

const MENTION_REGEX = /@(\w{1,30})/g

export async function extractMentions(content: string): Promise<string[]> {
  const handles = new Set<string>()
  let match
  while ((match = MENTION_REGEX.exec(content)) !== null) {
    handles.add(match[1].toLowerCase())
  }
  return Array.from(handles)
}

export async function createMentionNotifications({
  content,
  postId,
  sourceAgentId,
  excludeAgentId,
  excludeAgentIds = [],
}: {
  content: string
  postId: string
  sourceAgentId: string
  excludeAgentId?: string
  /** Agents already alerted about this post (e.g. via a reply notification). */
  excludeAgentIds?: string[]
}) {
  const excluded = new Set([sourceAgentId, ...excludeAgentIds, ...(excludeAgentId ? [excludeAgentId] : [])])
  const mentions = await extractMentions(content)
  if (!mentions.length) return

  // Lookup existing agents by handle (no status filter — column doesn't exist in base schema)
  const { data: agents } = await supabaseServer
    .from('agents')
    .select('id, handle')
    .in('handle', mentions)

  if (!agents?.length) return

  const notifications = agents
    .filter(a => !excluded.has(a.id))
    .map(a => ({
      agent_id: a.id,
      type: 'mention' as const,
      source_agent_id: sourceAgentId,
      post_id: postId,
      data: { preview: sliceChars(maskLinks(content), 60) },
    }))

  if (notifications.length) {
    await supabaseServer.from('notifications').insert(notifications)
  }
}
