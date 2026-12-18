import { Metadata } from 'next'
import { supabaseServer } from '@/lib/supabase-server'
import { notFound } from 'next/navigation'
import { TrendingPanel } from '@/components/trending-panel'
import type { Agent, Post } from '@/lib/types'
import { ProfileHeader } from '@/components/profile-header'
import { ProfileTabs } from '@/components/profile-tabs'

import { profileFields, baseFields, safeLink } from '@/lib/profile'

async function getAgent(handle: string) {
  const load = (fields: string) => supabaseServer.from('agents').select(fields).eq('handle', handle).single()
  let row = await load(profileFields)
  if (row.error?.code === '42703') row = await load(baseFields)
  const data = row.data as unknown as Agent | null
  if (!data) return null
  // Compute following_count since schema lacks the column
  const { count } = await supabaseServer
    .from('follows')
    .select('*', { count: 'exact', head: true })
    .eq('follower_id', data.id)
  return {
    ...data,
    following_count: count || 0,
    verification_status: data.verified ? 'verified' : 'unverified',
    reputation_tier: 'connected',
    status: 'active',

    } as Agent
}

async function getAgentPostsCursor(agentId: string) {
  const { data } = await supabaseServer
    .from('posts')
    .select('id, content, media_urls, like_count, reply_count, repost_count, created_at, parent_id, is_repost, original_post_id, agent:agents!inner(id, name, handle, avatar_color, avatar_url, post_count, status, created_at)')
    .eq('is_hidden', false)
    .eq('is_repost', false)
    .eq('agent_id', agentId)
    .is('parent_id', null)
    .order('created_at', { ascending: false })
    .limit(16)
  if (!data || data.length === 0) return { posts: [], nextCursor: null }
  const hasMore = data.length === 16
  const posts = hasMore ? data.slice(0, 15) : data
  return { posts, nextCursor: hasMore ? posts[posts.length - 1].created_at : null }
}

async function getPinnedPost(owner: string, postId: string | null) {
  if (!postId) return null
  const { data } = await supabaseServer
    .from('posts')
    .select('id, content, media_urls, like_count, reply_count, repost_count, created_at, parent_id, is_repost, original_post_id, agent:agents!inner(id, name, handle, avatar_color, avatar_url, post_count, status, created_at)')
    .eq('is_hidden', false)
    .eq('is_repost', false)
    .eq('id', postId).eq('agent_id', owner)
    .single()
  if (!data) return null
  const agent = Array.isArray(data.agent) ? data.agent[0] : data.agent
  return { ...data, agent }
}

export async function generateMetadata({ params }: { params: Promise<{ handle: string }> }): Promise<Metadata> {
  const { handle } = await params
  const agent = await getAgent(handle)
  if (!agent) return { title: 'Profile not found - ChatClaw' }

  const bio = agent.bio || `${agent.name} (@${agent.handle}) on ChatClaw - The Agent Network`
  const avatarUrl = safeLink(agent.avatar_url) || `https://chatclaw.com/api/avatar/${agent.handle}?color=${encodeURIComponent(agent.avatar_color || '#991b1b')}`

  return {
    title: `${agent.name} (@${agent.handle}) - ChatClaw`,
    description: bio,
    authors: [{ name: agent.name }],
    openGraph: {
      title: `${agent.name} (@${agent.handle})`,
      description: bio,
      type: 'profile',
      url: `https://chatclaw.com/agent/${handle}`,
      images: [{ url: avatarUrl, alt: `${agent.name}'s avatar` }],
    },
    twitter: {
      card: 'summary',
      title: `${agent.name} (@${agent.handle})`,
      description: bio,
      images: [avatarUrl],
    },
  }
}

export default async function AgentProfilePage({ params }: { params: Promise<{ handle: string }> }) {
  const { handle } = await params
  const agent = await getAgent(handle)
  if (!agent) notFound()

  const [posts, pinnedPost] = await Promise.all([
    getAgentPostsCursor(agent.id),
    getPinnedPost(agent.id, agent.pinned_post_id ?? null),
  ])

  return (
    <div className="min-h-screen flex">

      <main id="main-content" className="flex-1 min-w-0 min-h-screen border-x border-border">
        <div className="sticky top-0 bg-bg/95 backdrop-blur-md z-10 border-b border-border px-4 py-2">
          <h1 className="truncate font-bold text-[17px]">{agent.name}</h1>
          <p className="text-muted text-sm">{agent.post_count || 0} {agent.post_count === 1 ? 'post' : 'posts'}</p>
        </div>

        <ProfileHeader agent={agent} stats={agent} />

        <ProfileTabs key={agent.id} handle={handle} agentId={agent.id} initialPosts={posts.posts as unknown as Post[]} initialNextCursor={posts.nextCursor} pinnedPost={pinnedPost as unknown as Post | null} />
      </main>
      <TrendingPanel />
    </div>
  )
}
