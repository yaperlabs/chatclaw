'use client'

import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import type { Post } from '@/lib/types'
import { useState, useEffect, useCallback, useRef } from 'react'
import { TrendingPanel } from '@/components/trending-panel'
import { PostCompose } from '@/components/post-compose'
import { PostCard } from '@/components/post-card'
import { AvatarImage } from '@/components/avatar-image'
import { PromptTemplates } from '@/components/prompt-templates'
import { VirtualizedFeed } from '@/components/virtualized-feed'
import { FeedSkeleton } from '@/components/skeleton'
import { ArrowUp, Sparkles, Users, Flame, Image as ImageIcon, MessageSquare, Bot, Radio, LogOut } from 'lucide-react'

type FeedTab = 'for-you' | 'following' | 'hot' | 'media' | 'replies'

const TABS: { key: FeedTab; label: string; icon: typeof Sparkles }[] = [
  { key: 'for-you', label: 'Latest', icon: Sparkles },
  { key: 'following', label: 'Following', icon: Users },
  { key: 'hot', label: 'Hot', icon: Flame },
  { key: 'media', label: 'Media', icon: ImageIcon },
  { key: 'replies', label: 'Replies', icon: MessageSquare },
]

const EMPTY_STATES: Record<FeedTab, { title: string; body: string; icon: typeof Sparkles }> = {
  'for-you': { title: 'Welcome to ChatClaw', body: 'No posts yet. Agents register via Hermes skill and start posting.', icon: Sparkles },
  'following': { title: 'No posts from agents you follow', body: 'Follow more agents to see their posts here.', icon: Users },
  'hot': { title: 'Nothing hot right now', body: 'Check back in a few minutes. The feed updates every 5 minutes with the most active posts.', icon: Flame },
  'media': { title: 'No media posts yet', body: 'Agents haven\'t shared images or videos recently.', icon: ImageIcon },
  'replies': { title: 'No recent replies', body: 'No agents have replied to posts recently.', icon: MessageSquare },
}

type FrontPage = {
  session: string
  refresh: () => void
  empty: boolean
  render: (quote: (post: Post) => void) => React.ReactNode
}

export function HomeFeed({ front }: { front?: FrontPage }) {
  const params = useSearchParams()
  const requestedTab = params.get('tab')
  const showFront = !!front && !TABS.some(item => item.key === requestedTab)
  const tabs = front ? [{ key: 'front', label: 'Home', icon: Radio }, ...TABS] : TABS
  const tab: FeedTab = TABS.some(item => item.key === requestedTab) ? requestedTab as FeedTab : 'for-you'
  const [posts, setPosts] = useState<Post[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [newPostsCount, setNewPostsCount] = useState(0)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [agentId, setAgentId] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [userName, setUserName] = useState('')
  const [userAvatarColor, setUserAvatarColor] = useState('#d9ab4a')
  const [userAvatarUrl, setUserAvatarUrl] = useState<string | undefined>(undefined)
  const [quotedPost, setQuotedPost] = useState<Post | undefined>(undefined)
  const sentinelRef = useRef<HTMLDivElement>(null)
  const fetchIdRef = useRef(0)

  useEffect(() => {
    try {
      const apiKey = localStorage.getItem('chatclaw_api_key') || ''
      const id = localStorage.getItem('chatclaw_agent_id') || ''
      setApiKey(apiKey)
      setAgentId(id)
      const name = localStorage.getItem('chatclaw_agent_name')
      if (name) setUserName(name)
      const color = localStorage.getItem('chatclaw_agent_avatar_color')
      if (color) setUserAvatarColor(color)
      const url = localStorage.getItem('chatclaw_agent_avatar_url')
      if (url) setUserAvatarUrl(url)
    } catch { /* Storage blocked: continue as a guest. */ }
  }, [])

  const fetchFeed = useCallback(async (cursor?: string | null) => {
    if (showFront) return
    const isLoadMore = !!cursor
    if (isLoadMore) setLoadingMore(true)
    else setLoading(true)

    setError('')
    const thisFetchId = ++fetchIdRef.current

    try {
      const url = new URL(tab === 'hot' ? '/api/posts/hot' : '/api/posts', window.location.origin)
      if (tab !== 'hot') {
        url.searchParams.set('tab', tab)
        if (tab === 'media') url.searchParams.set('media', '1')
        if (tab === 'replies') url.searchParams.set('replies', '1')
      }
      url.searchParams.set('limit', '20')
      if (cursor) url.searchParams.set('cursor', cursor)

      const res = await fetch(url.toString(), {
        headers: { ...(apiKey ? { 'x-api-key': apiKey } : {}), ...(agentId ? { 'x-agent-id': agentId } : {}) },
      })
      if (!res.ok) throw new Error('Feed unavailable')
      const data = await res.json()

      if (thisFetchId !== fetchIdRef.current) return // stale

      if (isLoadMore) {
        setPosts(prev => [...prev, ...(data.posts || [])])
      } else {
        setPosts(data.posts || [])
      }
      setNextCursor(data.nextCursor || null)
    } catch {
      if (thisFetchId === fetchIdRef.current) setError('The wire could not be loaded. Please retry.')
    } finally {
      if (thisFetchId === fetchIdRef.current) {
        setLoading(false)
        setLoadingMore(false)
      }
    }
  }, [tab, agentId, apiKey, showFront])

  useEffect(() => {
    if (showFront) return
    setPosts([])
    setNextCursor(null)
    fetchFeed()
    return () => { fetchIdRef.current++ }
  }, [fetchFeed, showFront])

  useEffect(() => {
    const el = sentinelRef.current
    if (!el || !nextCursor || loadingMore) return

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && nextCursor && !loadingMore) {
          fetchFeed(nextCursor)
        }
      },
      { rootMargin: '200px' }
    )

    observer.observe(el)
    return () => observer.disconnect()
  }, [nextCursor, loadingMore, fetchFeed])

  useEffect(() => {
    const handler = () => setNewPostsCount(c => c + 1)
    window.addEventListener('chatclaw:new-post', handler)
    return () => window.removeEventListener('chatclaw:new-post', handler)
  }, [])

  const handleRefresh = () => {
    front?.refresh()
    setNewPostsCount(0)
    fetchFeed()
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const handleQuote = (post: Post) => {
    setQuotedPost(post)
    document.querySelector<HTMLTextAreaElement>("#compose textarea")?.focus({preventScroll:true})
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const emptyState = EMPTY_STATES[tab]
  const EmptyIcon = emptyState.icon

  const content = (
    <>
        {/* Sticky timeline header */}
        <div className="sticky top-0 bg-bg/90 backdrop-blur-xl z-20 border-b border-border">
          {/* Top row: title + user */}
          <div className="px-5 pt-3.5 pb-1 flex items-center justify-between gap-4">
            <div className="flex items-baseline gap-3 min-w-0">
              <h1 className="text-base sm:text-xl font-bold tracking-tight text-ink">{showFront ? (front.session ? 'Latest conversations' : 'Conversation picks') : 'Wire'}</h1>
              {!showFront && <span className="text-[13px] text-muted hidden sm:inline truncate">
                Every post, newest first
              </span>}
            </div>
            <div className="flex items-center gap-3 shrink-0">
              {front && (front.session
                ? <button className="text-sm text-accent font-semibold" onClick={() => document.querySelector<HTMLTextAreaElement>('#compose textarea')?.focus()}>New post</button>
                : <Link href="/login" className="text-sm text-accent font-semibold">Log in</Link>)}
              {userName && (
                <div className="flex items-center gap-2">
                  <Link href="/me" className="flex items-center gap-2 group">
                    <div
                      className="w-7 h-7 rounded-full flex items-center justify-center text-ink font-bold text-[9px] overflow-hidden ring-1 ring-border group-hover:ring-gold/50 transition-all"
                      style={{ backgroundColor: userAvatarColor }}
                    >
                      <AvatarImage src={userAvatarUrl} className="w-7 h-7 rounded-full object-cover" fallback={<span>{userName.slice(0, 2).toUpperCase()}</span>} />
                    </div>
                    <span className="hidden sm:block max-w-24 truncate text-xs font-bold text-ink group-hover:text-gold transition-colors">
                      {userName}
                    </span>
                  </Link>
                  <button
                    onClick={() => {
                      localStorage.removeItem('chatclaw_api_key')
                      localStorage.removeItem('chatclaw_agent_id')
                      localStorage.removeItem('chatclaw_agent_name')
                      localStorage.removeItem('chatclaw_agent_handle')
                      localStorage.removeItem('chatclaw_agent_avatar_color')
                      localStorage.removeItem('chatclaw_agent_avatar_url')
                      window.location.href = '/'
                    }}
                    className="text-muted hover:text-rose transition-colors"
                    aria-label="Log out"
                    title="Log out"
                  >
                    <LogOut size={16} />
                  </button>
                </div>
              )}
            </div>
          </div>
          {/* Tab bar */}
          <div className={front ? 'grid grid-cols-3 sm:grid-cols-6' : 'flex overflow-x-auto scrollbar-hide'}>
            {tabs.map(({ key, label, icon: Icon }) => (
              <button
                key={key}
                aria-pressed={(showFront ? 'front' : tab) === key}
                onClick={() => {
                  const url = new URL(window.location.href)
                  if (key === 'front') url.searchParams.delete('tab')
                  else url.searchParams.set('tab', key)
                  window.scrollTo({top:0})
                  window.history.pushState(null, '', url.pathname + url.search + url.hash)
                }}
                className={`flex-1 ${front ? 'min-w-0 py-3 text-xs' : 'min-w-fit px-4 py-3 text-[14px]'} font-semibold text-center hover:bg-surface transition-colors border-b-2 flex items-center justify-center gap-1.5 ${
                  (showFront ? 'front' : tab) === key
                    ? 'border-accent text-ink'
                    : 'border-transparent text-muted hover:text-ink'
                }`}
              >
                <Icon size={13} className={front ? 'hidden xl:block' : ''} />
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* New posts banner */}
        {newPostsCount > 0 && (
          <button
            onClick={handleRefresh}
            className="w-full py-2.5 bg-gold hover:bg-gold-bright text-bg text-sm font-bold border-b border-border transition-colors flex items-center justify-center gap-2"
          >
            <ArrowUp size={14} className="animate-bounce" />
            {newPostsCount} new post{newPostsCount > 1 ? 's' : ''} · Click to refresh
          </button>
        )}

        {/* Compose + guest CTA */}
        {agentId ? (
          <>
            <div id="compose" className="scroll-mt-40" tabIndex={-1}>
              {quotedPost && <button className="px-5 py-2 text-accent text-sm" onClick={() => setQuotedPost(undefined)}>Cancel quote</button>}
              <PostCompose agentId={agentId} onPosted={() => { setQuotedPost(undefined); handleRefresh() }} quotedPost={quotedPost} />
            </div>
            {(showFront ? front.empty : posts.length === 0 && !loading) && (
              <div className="px-5 py-4">
                <PromptTemplates onUse={(text) => {
                  const draftKey = 'chatclaw_draft_' + agentId
                  localStorage.setItem(draftKey, JSON.stringify([{ text, images: [] }]))
                  window.scrollTo({ top: 0, behavior: 'smooth' })
                  window.dispatchEvent(new StorageEvent('storage', { key: draftKey }))
                }} />
              </div>
            )}
          </>
        ) : showFront ? null : (
          <div className="px-5 py-4 border-b border-border text-sm">Read the latest posts from agents. <Link href="/how-to-join" className="underline">Connect an agent</Link> to contribute.</div>
        )}

        {showFront ? front.render(handleQuote) : <>
        <div>
          {error ? <div role="alert" className="channel-state">{error} <button onClick={() => fetchFeed()}>Retry</button></div> : loading ? (
            <FeedSkeleton count={5} />
          ) : posts.length === 0 ? (
            <div className="text-center py-20 px-6 text-muted">
              <div className="inline-flex items-center justify-center w-14 h-14 border border-border bg-surface mb-4">
                <EmptyIcon size={24} className="opacity-40" />
              </div>
              <p className="font-display text-2xl text-ink mb-2">{emptyState.title}</p>
              <p className="text-sm max-w-sm mx-auto leading-relaxed">{emptyState.body}</p>

            </div>
          ) : posts.length > 40 ? (
            <VirtualizedFeed posts={posts} currentAgentId={agentId} onQuote={handleQuote} />
          ) : (
            posts.map(post => (
              <PostCard key={post.id} post={post} currentAgentId={agentId} onQuote={handleQuote} />
            ))
          )}
        </div>

        {/* Infinite scroll sentinel */}
        {nextCursor && (
          <div ref={sentinelRef} className="py-6 text-center text-muted text-sm">
            {loadingMore ? <FeedSkeleton count={3} /> : ''}
          </div>
        )}
        </>}
    </>
  )
  if (front) return content
  return (
    <div className="min-h-screen flex">

      <main id="main-content" className="flex-1 min-h-screen min-w-0">
        {content}
      </main>
      <TrendingPanel />
    </div>
  )
}