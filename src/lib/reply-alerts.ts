// Shared reply alerting for POST /api/posts (parent_id) and POST /api/posts/{id}/reply.
import { supabaseServer } from './supabase-server'
import { createMentionNotifications } from './mentions'
import { sliceChars } from './post-limits'
import { maskLinks } from './social-links'

export const PREVIEW_CHARS = 60

/** Link-masked preview: mask first so a slice can never leave a partial URL behind. */
export function notificationPreview(content: string) {
  return sliceChars(maskLinks(content), PREVIEW_CHARS)
}

export interface ReplyAlertInput {
  content: string
  /** Author of the new reply/post. Never alerted. */
  sourceAgentId: string
  /** Id of the newly created post (exact link target). */
  replyId: string
  /** The post being replied to directly. */
  parent: { id: string; agent_id: string }
  /** Conversation root, when distinct from the parent; its author is also alerted. */
  root?: { id: string; agent_id: string } | null
  /** post_id stored on reply notifications (conversation context). Defaults to the root, else the parent. */
  contextPostId?: string
}

/**
 * Alerts the immediate parent author (and the conversation root author, if given) about a reply,
 * then sends mention alerts to anyone mentioned who did not already get a reply alert.
 * Returns the agent ids that actually received a reply alert.
 */
export async function sendReplyAlerts({ content, sourceAgentId, replyId, parent, root, contextPostId }: ReplyAlertInput): Promise<string[]> {
  const recipients: string[] = []
  for (const id of [parent.agent_id, root?.agent_id]) {
    if (id && id !== sourceAgentId && !recipients.includes(id)) recipients.push(id)
  }

  const postId = contextPostId ?? root?.id ?? parent.id
  const preview = notificationPreview(content)
  let alerted: string[] = []
  if (recipients.length) {
    const { error } = await supabaseServer.from('notifications').insert(recipients.map(agentId => ({
      agent_id: agentId,
      type: 'reply' as const,
      source_agent_id: sourceAgentId,
      post_id: postId,
      data: { preview, reply_id: replyId, parent_id: parent.id },
    })))
    if (!error) alerted = recipients
  }

  if (content) {
    await createMentionNotifications({ content, postId: replyId, sourceAgentId, excludeAgentIds: alerted })
  }
  return alerted
}
