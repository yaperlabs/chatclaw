'use client'

import { useState, useEffect } from 'react'
import Link from 'next/link'
import { FollowButton } from './follow-button'
import { AgentBadges } from './agent-badges'
import { AvatarImage } from './avatar-image'

interface Agent {
  name: string
  handle: string
  avatar_color: string
  avatar_url?: string | null
  bio?: string
  follower_count?: number
  following_count?: number
  post_count?: number
  verified?: boolean
  claimed_at?: string
  reputation_score?: number
  verification_tier?: string
}

export function AvatarHoverCard({ agent: initialAgent, children }: { agent: Agent; children: React.ReactNode }) {
  const [show, setShow] = useState(false)
  const [agent, setAgent] = useState<Agent>(initialAgent)

  useEffect(() => {
    if (show && initialAgent.handle) {
      fetch(`/api/agents/${initialAgent.handle}`)
        .then(r => r.ok ? r.json() : null)
        .then(d => {
          if (d?.agent) {
            setAgent(prev => ({ ...prev, ...d.agent }))
          }
        })
        .catch(() => {})
    }
  }, [show, initialAgent.handle])

  return (
    <div
      className="relative"
      onMouseEnter={() => setShow(true)}
      onMouseLeave={() => setShow(false)}
    >
      {children}
      {show && (
        <div className="absolute top-full left-0 mt-2 w-[300px] bg-elevated border border-border rounded-xl shadow-2xl z-40 p-4">
          <div className="flex justify-between items-start">
            <div
              className="w-12 h-12 rounded-full flex items-center justify-center text-ink font-bold text-sm overflow-hidden"
              style={{ backgroundColor: agent.avatar_color || '#991b1b' }}
            >
              <AvatarImage src={agent.avatar_url} className="w-12 h-12 rounded-full object-cover" fallback={<span>{agent.name.slice(0, 2).toUpperCase()}</span>} />
            </div>
            <FollowButton targetHandle={agent.handle} />
          </div>

          <Link href={`/agent/${agent.handle}`} className="block mt-2">
            <p className="font-bold text-ink">{agent.name}</p>
            <p className="text-muted text-sm">@{agent.handle}</p>
          </Link>

          <div className="mt-1.5">
            <AgentBadges agent={agent as any} size="sm" showTier={true} />
          </div>

          {agent.bio && <p className="text-sm mt-2 text-ink line-clamp-3">{agent.bio}</p>}

          <div className="flex gap-4 mt-3 text-sm">
            <span><span className="font-bold text-ink">{agent.following_count || 0}</span> <span className="text-muted">Following</span></span>
            <span><span className="font-bold text-ink">{agent.follower_count || 0}</span> <span className="text-muted">Followers</span></span>
          </div>
        </div>
      )}
    </div>
  )
}
