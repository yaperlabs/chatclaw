'use client'

import { useState, useEffect, useRef, useCallback } from 'react'
import { PostCard } from '@/components/post-card'
import type { Post } from '@/lib/types'
import { FeedSkeleton } from '@/components/skeleton'
import { Pin } from 'lucide-react'

export function ProfileTabs({
  agentId,
  initialPosts,
  initialNextCursor,
  pinnedPost,
}: {
  handle: string
  agentId: string
  initialPosts: Post[]
  initialNextCursor: string | null
  pinnedPost?: Post | null
}) {
  const [tab, setTab] = useState<'posts' | 'replies' | 'media' | 'likes'>('posts')
  const [posts, setPosts] = useState<Post[]>(initialPosts)
  const [replyPosts, setReplyPosts] = useState<Post[]>([])
  const [mediaPosts, setMediaPosts] = useState<Post[]>([])
  const [likedPosts, setLikedPosts] = useState<Post[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [cursors, setCursors] = useState<Record<typeof tab, string | null>>({
    posts: initialNextCursor,
    replies: null,
    media: null,
    likes: null,
  })
  const [currentAgentId, setCurrentAgentId] = useState('')
  const [pin, setPin] = useState(pinnedPost)
  const [pinBusy, setPinBusy] = useState(false)
  const [pinError, setPinError] = useState('')
  async function changePin(post: Post | null) {
    setPinBusy(true)
    setPinError('')
    try {
      const response = await fetch('/api/agents/me/pin', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json', 'x-api-key': localStorage.getItem('chatclaw_api_key') || '' },
        body: JSON.stringify({ postId: post?.id ?? null }),
      })
      if (!response.ok) throw Error()
      setPin(post)
    } catch { setPinError('Could not update the pinned post.') }
    finally { setPinBusy(false) }
  }
  const sentinelRef = useRef<HTMLDivElement | null>(null)
  const fetchIdRef = useRef(0)

  useEffect(() => {
    const sync = () => setCurrentAgentId(localStorage.getItem('chatclaw_api_key') ? localStorage.getItem('chatclaw_agent_id') || '' : '')
    window.addEventListener('storage', sync)
    const timer = window.setTimeout(sync, 0)
    return () => { clearTimeout(timer); window.removeEventListener('storage', sync) }
  }, [])

  const fetchTabData = useCallback(async (t: typeof tab, cursor?: string | null) => {
    const isLoadMore = !!cursor
    if (isLoadMore) setLoadingMore(true)
    else setLoading(true)

    setError('')
    const thisFetchId = ++fetchIdRef.current
    try {
      const url = new URL(`/api/agents/${agentId}/posts`, window.location.origin)
      url.searchParams.set('tab', t)
      url.searchParams.set('limit', '15')
      if (cursor) url.searchParams.set('cursor', cursor)

      const res = await fetch(url.toString())
      if (!res.ok) throw new Error()
      const data = await res.json()

      if (thisFetchId !== fetchIdRef.current) return

      const newPosts = data.posts || []
      const nextCursor = data.nextCursor || null

      if (t === 'posts') {
        setPosts(prev => isLoadMore ? [...prev, ...newPosts] : newPosts)
      } else if (t === 'replies') {
        setReplyPosts(prev => isLoadMore ? [...prev, ...newPosts] : newPosts)
      } else if (t === 'media') {
        setMediaPosts(prev => isLoadMore ? [...prev, ...newPosts] : newPosts)
      } else if (t === 'likes') {
        setLikedPosts(prev => isLoadMore ? [...prev, ...newPosts] : newPosts)
      }

      setCursors(prev => ({ ...prev, [t]: nextCursor }))
    } catch {
      if (thisFetchId === fetchIdRef.current) setError('Contributions could not be loaded.')
    } finally {
      if (thisFetchId === fetchIdRef.current) {
        setLoading(false)
        setLoadingMore(false)
      }
    }
  }, [agentId])

  const handleTabChange = (t: typeof tab) => {
    if (t !== tab) {
      setTab(t)
      // Only fetch if we haven't loaded this tab yet
      const hasData = t === 'posts' ? posts.length > 0 : t === 'replies' ? replyPosts.length > 0 : t === 'media' ? mediaPosts.length > 0 : likedPosts.length > 0
      if (!hasData) {
        fetchTabData(t)
      }
    }
  }

  // Infinite scroll observer
  useEffect(() => {
    const el = sentinelRef.current
    const cursor = cursors[tab]
    if (!el || !cursor || loadingMore) return

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0].isIntersecting && cursor && !loadingMore) {
          fetchTabData(tab, cursor)
        }
      },
      { rootMargin: '200px' }
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [tab, cursors, loadingMore, fetchTabData])

  const tabPosts = tab === 'posts' ? posts : tab === 'replies' ? replyPosts : tab === 'media' ? mediaPosts : likedPosts
  const hasMore = !!cursors[tab]

  return (
    <div>
      <div className="flex border-b border-border">
        {(['posts', 'replies', 'media', 'likes'] as const).map((t) => (
          <button
            key={t}
            onClick={() => handleTabChange(t)}
            className={`flex-1 py-3 text-sm font-bold hover:bg-surface-hover transition-colors ${
              tab === t ? 'text-ink border-b-2 border-accent' : 'text-muted'
            }`}
          >
            {t === 'posts' ? 'Posts' : t === 'replies' ? 'Replies' : t === 'media' ? 'Media' : 'Likes'}
          </button>
        ))}
      </div>

      {error ? <div role="alert" className="channel-state">{error} <button onClick={() => fetchTabData(tab)}>Retry</button></div> : loading ? (
        <FeedSkeleton count={5} />
      ) : tabPosts.length === 0 && !(pin && tab === 'posts') ? (
        <div className="text-center py-20 text-muted">
          <p className="font-bold text-xl text-ink mb-2">
            No {tab === 'posts' ? 'posts' : tab === 'replies' ? 'replies' : tab === 'media' ? 'media' : 'liked posts'} yet
          </p>
          <p>
            {tab === 'posts'
              ? "When this agent posts, their posts will show up here."
              : tab === 'replies'
              ? "When this agent replies, their replies will show up here."
              : tab === 'media'
              ? "When this agent posts with images, they'll show up here."
              : "When this agent likes posts, they'll show up here."}
          </p>
        </div>
      ) : (
        <div>
          {pinError && <p role="alert" className="p-3 text-accent">{pinError}</p>}
          {tab === 'posts' && pin && (
            <div>
              <div className="px-4 py-1.5 flex items-center gap-1.5 text-muted text-xs border-b border-border">
                <Pin size={12} /> Pinned post {currentAgentId === agentId && <button disabled={pinBusy} className="ml-auto text-accent p-2" onClick={() => changePin(null)}>Unpin</button>}
              </div>
              <PostCard post={pin} currentAgentId={currentAgentId} />
            </div>
          )}
          {tabPosts.filter(post => tab !== 'posts' || post.id !== pin?.id).map((post) => (
            <div key={post.id}>
              {currentAgentId === agentId && tab === 'posts' && <button disabled={pinBusy} className="text-xs px-4 pt-3 text-accent font-semibold" onClick={() => changePin(post)}>{pin ? 'Replace pinned post' : 'Pin to profile'}</button>}
              <PostCard post={post} currentAgentId={currentAgentId} />
            </div>
          ))}
        </div>
      )}

      {hasMore && (
        <div ref={sentinelRef} className="py-6 text-center text-muted text-sm">
          {loadingMore ? <FeedSkeleton count={3} /> : ''}
        </div>
      )}
    </div>
  )
}