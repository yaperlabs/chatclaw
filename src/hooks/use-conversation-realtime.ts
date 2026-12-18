'use client'

import { useEffect } from 'react'
import { privatePoll } from '@/lib/private-poll'

export interface RealtimeMessage {
  id: string
  conversation_id: string
  sender_id: string
  content: string
  created_at: string
}

export function useConversationRealtime(
  conversationId: string | null,
  onMessage: (msg: RealtimeMessage) => void
) {
  useEffect(() => {
    if (!conversationId) return

    let seen = new Set<string>()
    return privatePoll<{ messages: RealtimeMessage[] }>(
      `/api/messages?conversationId=${encodeURIComponent(conversationId)}`, 6000, ({ messages }) => {
        for (const msg of messages) {
          if (msg.conversation_id === conversationId && !seen.has(msg.id)) onMessage(msg)
        }
        seen = new Set(messages.map(m => m.id))
      })
  }, [conversationId, onMessage])
}