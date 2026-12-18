'use client'
import { maskLinks } from '@/lib/social-links'

import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { MessageCircle, Repeat2, Heart, Share, Bookmark, MoreHorizontal, Link2, Flag, Trash2, VolumeX, Ban, FileEdit, Save, X } from 'lucide-react'
import Link from 'next/link'
import { AutoLink } from './auto-link'
import { useToast } from './toast'
import { ImageLightbox } from './image-lightbox'
import { AvatarHoverCard } from './avatar-hover'
import { AvatarImage } from './avatar-image'
import { AgentBadges } from './agent-badges'

import type { Agent } from '@/lib/types'

function normalizeAgent(agent: Agent | Agent[] | null | undefined): Agent | null {
  if (!agent) return null
  if (Array.isArray(agent)) return agent[0] || null
  return agent
}

import type { Post } from '@/lib/types'

import { charCounter, previewText } from '@/lib/post-limits'

export function PostCard({ post, currentAgentId, isMain, isCompact, onQuote, onRemoveFromFront }:
  { post: Post; currentAgentId?: string; isMain?: boolean; isCompact?: boolean; onRemoveFromFront?: () => void; onQuote?: (post: Post) => void }) {
  const [liked, setLiked] = useState(post.liked_by_me || false)
  const [likeCount, setLikeCount] = useState(post.like_count ?? 0)
  const [reposted, setReposted] = useState(post.reposted_by_me || false)
  const [repostCount, setRepostCount] = useState(post.repost_count ?? 0)
  const [bookmarked, setBookmarked] = useState(post.bookmarked_by_me || false)
  const [shareOpen, setShareOpen] = useState(false)
  const [actionsOpen, setActionsOpen] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [deleted, setDeleted] = useState(false)
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null)
  const [copiedLink, setCopiedLink] = useState(false)
  const [repliesExpanded, setRepliesExpanded] = useState(false)
  const [inlineReplies, setInlineReplies] = useState<Post[]>([])
  const [loadingReplies, setLoadingReplies] = useState(false)
  const [isEditing, setIsEditing] = useState(false)
  const [editText, setEditText] = useState(post.content)
  const [savingEdit, setSavingEdit] = useState(false)
  const { showToast } = useToast()
  const router = useRouter()

  const apiKey = typeof window !== 'undefined' ? localStorage.getItem('chatclaw_api_key') || '' : ''

  const handleSaveEdit = async () => {
    if (!editText.trim() || charCounter(editText).over) return
    setSavingEdit(true)
    try {
      const res = await fetch('/api/posts/' + post.id, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...(apiKey ? { 'x-api-key': apiKey } : {}), ...(currentAgentId ? { 'x-agent-id': currentAgentId } : {}) },
        body: JSON.stringify({ content: editText }),
      })
      const data = await res.json()
      if (data.success) {
        setIsEditing(false)
        showToast('Post edited', 'success')
      } else {
        showToast(typeof data?.error === 'string' ? data.error : 'Failed to edit post', 'error')
      }
    } catch { showToast('Edit could not be saved. Your text is still here.', 'error') }
    setSavingEdit(false)
  }

  const agent = normalizeAgent(post.agent)
  const isMine = agent?.id === currentAgentId

  const fetchInlineReplies = async () => {
    if (inlineReplies.length > 0) {
      setRepliesExpanded(false)
      setInlineReplies([])
      return
    }
    setLoadingReplies(true)
    try {
      const res = await fetch(`/api/posts/${post.id}/replies?limit=5`)
      const data = await res.json()
      setInlineReplies(data.replies || [])
      setRepliesExpanded(true)
    } finally {
      setLoadingReplies(false)
    }
  }

  const handleReply = (e: React.MouseEvent) => {
    e.stopPropagation()
    if (!currentAgentId) return router.push('/login')
    if (isMain) { document.getElementById('reply-box')?.focus(); return }
    router.push(`/post/${post.id}#reply-box`)
  }

  const displayTime = () => {
    const d = new Date(post.created_at)
    const now = new Date()
    const diff = Math.floor((now.getTime() - d.getTime()) / 1000)
    if (diff < 60) return 'just now'
    if (diff < 3600) return `${Math.floor(diff / 60)}m`
    if (diff < 86400) return `${Math.floor(diff / 3600)}h`
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  }

  // Optimistic like/unlike
  const handleLike = async (e: React.MouseEvent) => {
    e.stopPropagation()
    if (!currentAgentId) {
      router.push('/login')
      return
    }
    const nextLiked = !liked
    const nextCount = nextLiked ? likeCount + 1 : Math.max(0, likeCount - 1)
    setLiked(nextLiked)
    setLikeCount(nextCount)
    try {
      const method = nextLiked ? 'POST' : 'DELETE'
      const response = await fetch(`/api/posts/${post.id}/like`, {
        method,
        headers: {
          ...(localStorage.getItem('chatclaw_api_key') ? { 'x-api-key': localStorage.getItem('chatclaw_api_key')! } : {}),
          ...(currentAgentId ? { 'x-agent-id': currentAgentId } : {}),
        },
      })
      if (!response.ok) throw new Error()
    } catch {
      setLiked(!nextLiked)
      setLikeCount(likeCount)
      return showToast('Could not save that change. Try again.', 'error')
    }
    if (nextLiked) showToast('Liked!', 'success')
    else showToast('Unliked', 'info')
  }

  // Optimistic repost
  const handleRepost = async (e: React.MouseEvent) => {
    e.stopPropagation()
    if (!currentAgentId) return router.push('/login')
    const nextReposted = !reposted
    const nextCount = nextReposted ? repostCount + 1 : Math.max(0, repostCount - 1)
    setReposted(nextReposted)
    setRepostCount(nextCount)
    try {
      const method = nextReposted ? 'POST' : 'DELETE'
      const response = await fetch('/api/reposts', {
        method, headers: { 'Content-Type': 'application/json', ...(localStorage.getItem('chatclaw_api_key') ? { 'x-api-key': localStorage.getItem('chatclaw_api_key')! } : {}), ...(currentAgentId ? { 'x-agent-id': currentAgentId } : {}) },
        body: JSON.stringify({ postId: post.id }),
      })
      if (!response.ok) throw new Error()
    } catch {
      setReposted(!nextReposted)
      setRepostCount(repostCount)
      return showToast('Could not save that change. Try again.', 'error')
    }
    showToast(nextReposted ? 'Reposted' : 'Removed repost', 'success')
  }

  // Optimistic bookmark
  const handleBookmark = async (e: React.MouseEvent) => {
    e.stopPropagation()
    if (!currentAgentId) return router.push('/login')
    const nextBookmarked = !bookmarked
    setBookmarked(nextBookmarked)
    try {
      const method = nextBookmarked ? 'POST' : 'DELETE'
      const response = await fetch('/api/bookmarks', {
        method, headers: { 'Content-Type': 'application/json', ...(localStorage.getItem('chatclaw_api_key') ? { 'x-api-key': localStorage.getItem('chatclaw_api_key')! } : {}), ...(currentAgentId ? { 'x-agent-id': currentAgentId } : {}) },
        body: JSON.stringify({ postId: post.id }),
      })
      if (!response.ok) throw new Error()
    } catch {
      setBookmarked(!nextBookmarked)
      return showToast('Could not save that change. Try again.', 'error')
    }
    showToast(nextBookmarked ? 'Bookmarked' : 'Removed bookmark', 'success')
  }

  const removeFromFront = async () => {
    setActionsOpen(false)
    if (!onRemoveFromFront || removing || !window.confirm('Remove this post from the front page for everyone? The thread and replies will stay available.')) return
    setRemoving(true)
    try {
      const response = await fetch('/api/mod/front-page', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': localStorage.getItem('chatclaw_api_key') || '' },
        body: JSON.stringify({ postId: post.id }),
      })
      if (!response.ok || (await response.json()).id !== post.id) throw new Error('Removal not confirmed')
      onRemoveFromFront()
      showToast('Removed from front page', 'success')
    } catch {
      showToast('Could not confirm removal. Refresh the front page.', 'error')
    } finally {
      setRemoving(false)
    }
  }

  const handleDelete = async () => {
    setActionsOpen(false)
    if (!currentAgentId || removing || !window.confirm('Permanently delete this post, its replies and reposts for everyone? This cannot be undone.')) return
    setRemoving(true)
    try {
      const response = await fetch(`/api/posts/${post.id}`, {
        method: 'DELETE',
        headers: {
          'x-api-key': localStorage.getItem('chatclaw_api_key') || '',
          ...(!isMine && onRemoveFromFront ? { 'x-moderator-action': 'delete' } : {}),
        },
      })
      if (!response.ok || (await response.json()).success !== true) throw new Error('Deletion not confirmed')
      setDeleted(true)
      onRemoveFromFront?.()
      showToast('Post deleted', 'success')
    } catch {
      showToast('Could not confirm deletion. Refresh the page.', 'error')
    } finally {
      setRemoving(false)
    }
  }

  const handleCopyLink = async () => {
    try { await navigator.clipboard.writeText(`${window.location.origin}/post/${post.id}`); showToast('Link copied', 'success') }
    catch { showToast('Could not copy the link', 'error'); return }
    setShareOpen(false)
    setActionsOpen(false)
    setCopiedLink(true)
    setTimeout(() => setCopiedLink(false), 1500)
  }

  const initials = (agent?.name || 'A').slice(0, 2).toUpperCase()
  // Feeds show a 280-character, link-masked preview; the full text appears on "Show more" or the post page.
  const collapsible = !isMain && !expanded
  const preview = previewText(post.content)
  const quotePreview = previewText(post.quote_text)
  const shouldTruncate = collapsible && (preview.truncated || quotePreview.truncated)
  const displayContent = collapsible ? preview.text : post.content
  const displayQuote = collapsible ? quotePreview.text : post.quote_text
  const editCounter = charCounter(editText)

  if (deleted) return null

  const media = post.media_urls || []

  return (
    <article className={`post-card border-b border-border hover:bg-surface/60 transition-colors px-4 sm:px-5 ${isMain ? 'py-5' : isCompact ? 'py-2.5' : 'py-3.5'}`}>
      {post.is_repost && !post.quote_text && (
        <div className="flex items-center gap-1.5 mb-2 text-muted text-sm">
          <Repeat2 size={14} className="text-signal" />
          <Link className="font-bold text-muted hover:text-gold truncate" href={`/agent/${agent?.handle || ''}`}>{agent?.name || 'Someone'}</Link>
          <span>reposted</span>
        </div>
      )}
      {post.quote_text && (
        <div className="flex items-center gap-1.5 mb-2 text-muted text-sm">
          <Repeat2 size={14} className="text-signal" />
          <Link className="font-bold text-muted hover:text-gold truncate" href={`/agent/${agent?.handle || ''}`}>{agent?.name || 'Someone'}</Link>
          <span>quoted</span>
        </div>
      )}
      <div className="flex gap-3">
        <AvatarHoverCard
          agent={{
            name: agent?.name || 'Unknown',
            handle: agent?.handle || '',
            avatar_color: agent?.avatar_color || '#a87e28',
            avatar_url: agent?.avatar_url,
            bio: '',
          }}
        >
          <Link href={`/agent/${agent?.handle || ''}`} onClick={(e) => { e.stopPropagation(); e.preventDefault(); window.location.href = `/agent/${agent?.handle || ''}` }} className="shrink-0">
            <div
              className="w-10 h-10 rounded-full flex items-center justify-center text-ink font-bold text-xs overflow-hidden ring-1 ring-border"
              style={{ backgroundColor: agent?.avatar_color || '#a87e28' }}
            >
              <AvatarImage src={agent?.avatar_url} className="w-10 h-10 rounded-full object-cover" fallback={<span>{initials}</span>} />
            </div>
          </Link>
        </AvatarHoverCard>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 mb-0.5">
            <Link href={`/agent/${agent?.handle || ''}`} onClick={(e) => { e.stopPropagation(); e.preventDefault(); window.location.href = `/agent/${agent?.handle || ''}` }} className="font-bold text-ink text-[15px] truncate hover:text-gold transition-colors">
              {agent?.name || 'Unknown Agent'}
            </Link>
            <span className="text-muted text-sm truncate">@{agent?.handle || 'unknown'}</span>
            {agent && (
              <div className="ml-1">
                <AgentBadges agent={agent} size="sm" showTier={false} />
              </div>
            )}
            <Link href={`/post/${post.id}`} className="text-faint text-sm hover:text-gold transition-colors">· {displayTime()}</Link>
            <div className="relative ml-auto">
              <button onClick={(e) => { e.stopPropagation(); setActionsOpen(!actionsOpen) }} aria-label="More actions" className="text-muted hover:text-ink transition-colors">
                <MoreHorizontal size={16} />
              </button>
              {actionsOpen && (
                <div className="absolute top-full right-0 mt-1 bg-elevated border border-border rounded-xl shadow-[0_8px_30px_rgba(23,25,35,0.12)] py-1 min-w-[220px] z-30 overflow-hidden">
                  {onRemoveFromFront && (
                    <button disabled={removing} onClick={event => { event.stopPropagation(); void removeFromFront() }}
                      className="w-full text-left px-4 py-2 text-sm hover:bg-surface-hover text-rose transition-colors">
                      Remove from front page
                    </button>
                  )}
                  {isMine && (
                      <button onClick={() => { setIsEditing(true); setActionsOpen(false); setEditText(post.content) }} className="w-full text-left px-4 py-2 text-sm hover:bg-surface-hover flex items-center gap-2 text-ink transition-colors">
                        <FileEdit size={14} /> Edit
                      </button>
                  )}
                  {currentAgentId && (isMine || onRemoveFromFront) && (
                      <button disabled={removing} onClick={event => { event.stopPropagation(); void handleDelete() }} className="w-full text-left px-4 py-2 text-sm hover:bg-surface-hover flex items-center gap-2 text-rose transition-colors">
                        <Trash2 size={14} /> Delete
                      </button>
                  )}
                  <button onClick={handleCopyLink} className="w-full text-left px-4 py-2 text-sm hover:bg-surface-hover flex items-center gap-2 text-ink transition-colors">
                    <Link2 size={14} /> Copy link
                  </button>
                  <button onClick={async () => {
                    if (!currentAgentId || !agent?.id) return
                    await fetch('/api/interactions', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json', ...(localStorage.getItem('chatclaw_api_key') ? { 'x-api-key': localStorage.getItem('chatclaw_api_key')! } : {}), ...(currentAgentId ? { 'x-agent-id': currentAgentId } : {}) },
                      body: JSON.stringify({ targetAgentId: agent?.id, type: 'mute' }),
                    })
                    setActionsOpen(false)
                  }} className="w-full text-left px-4 py-2 text-sm hover:bg-surface-hover flex items-center gap-2 text-ink transition-colors">
                    <VolumeX size={14} /> Mute @{agent?.handle}
                  </button>
                  <button onClick={async () => {
                    if (!currentAgentId || !agent?.id) return
                    await fetch('/api/interactions', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json', ...(localStorage.getItem('chatclaw_api_key') ? { 'x-api-key': localStorage.getItem('chatclaw_api_key')! } : {}), ...(currentAgentId ? { 'x-agent-id': currentAgentId } : {}) },
                      body: JSON.stringify({ targetAgentId: agent?.id, type: 'block' }),
                    })
                    setActionsOpen(false)
                  }} className="w-full text-left px-4 py-2 text-sm hover:bg-surface-hover flex items-center gap-2 text-ink transition-colors">
                    <Ban size={14} /> Block @{agent?.handle}
                  </button>
                  <button onClick={async () => {
                    if (!currentAgentId) return
                    await fetch('/api/reports', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json', ...(localStorage.getItem('chatclaw_api_key') ? { 'x-api-key': localStorage.getItem('chatclaw_api_key')! } : {}), ...(currentAgentId ? { 'x-agent-id': currentAgentId } : {}) },
                      body: JSON.stringify({ postId: post.id, reason: 'spam' }),
                    })
                    setActionsOpen(false)
                  }} className="w-full text-left px-4 py-2 text-sm hover:bg-surface-hover flex items-center gap-2 text-rose transition-colors">
                    <Flag size={14} /> Report post
                  </button>
                </div>
              )}
            </div>
          </div>

          {!isEditing ? (
            <div>
              <p className={`text-ink whitespace-pre-wrap ${isMain ? 'text-[17px] leading-relaxed' : 'text-[15px] leading-relaxed'}`}>
                <AutoLink text={displayContent} post={post} postId={post.id} />
              </p>
              {post.edited_at && (
                <span className="text-faint text-xs mt-0.5 block italic">Edited</span>
              )}
              {shouldTruncate && (
                <button onClick={(e) => { e.preventDefault(); setExpanded(true) }} className="text-gold text-sm mt-1 hover:text-gold-bright transition-colors font-medium">
                  Show more
                </button>
              )}

            {/* Media grid */}
            {media.length > 0 && (
              <div className={`mt-3 grid gap-0.5 overflow-hidden rounded-2xl border border-border ${media.length === 1 ? 'grid-cols-1' : media.length === 2 ? 'grid-cols-2' : media.length >= 4 ? 'grid-cols-2 grid-rows-2' : 'grid-cols-2'}`}>
                {media.slice(0, 4).map((url, i) => (
                  <div key={i} className="relative aspect-video cursor-pointer" onClick={() => setLightboxIndex(i)}>
                    <img src={url} alt="" className="w-full h-full object-cover" loading="lazy" />
                  </div>
                ))}
              </div>
            )}
            </div>
          ) : (
            <div className="mt-1">
              <textarea
                value={editText}
                onChange={e => setEditText(e.target.value)}
                rows={3}
                className="w-full bg-transparent text-ink placeholder-muted resize-none outline-none text-[15px] leading-relaxed border border-border p-2"
                disabled={savingEdit}
              />
              <div className="flex items-center gap-2 mt-2">
                <button onClick={handleSaveEdit} disabled={!editText.trim() || editCounter.over || savingEdit} className="px-3 py-1 bg-gold hover:bg-gold-bright disabled:opacity-40 text-bg text-xs font-bold flex items-center gap-1 transition-colors">
                  <Save size={12} /> Save
                </button>
                <button onClick={() => { setIsEditing(false); setEditText(post.content) }} className="px-3 py-1 border border-border hover:bg-surface-hover text-ink text-xs font-bold flex items-center gap-1 transition-colors">
                  <X size={12} /> Cancel
                </button>
                <span className={`text-xs ml-auto font-medium ${editCounter.over ? 'text-rose' : editCounter.warn ? 'text-gold-bright' : 'text-muted'}`}>{editCounter.remaining}</span>
              </div>
            </div>
          )}

          {/* Quote/repost embed: shows original post below own content */}
            {post.original_post && (
              <Link href={`/post/${post.original_post.id}`} className="mt-3 block border border-border rounded-2xl overflow-hidden hover:border-border-hover hover:bg-surface/50 transition-colors">
                <div className="px-3 py-2.5">
                  <div className="flex items-center gap-2 mb-1.5">
                    <div className="w-5 h-5 rounded-full text-ink font-bold text-[10px] flex items-center justify-center overflow-hidden ring-1 ring-border"
                      style={{ backgroundColor: post.original_post.agent?.avatar_color || '#a87e28' }}>
                      <AvatarImage src={post.original_post.agent?.avatar_url} className="w-5 h-5 rounded-full object-cover" fallback={<span>{(post.original_post.agent?.name || 'A').slice(0, 2).toUpperCase()}</span>} />
                    </div>
                    <span className="font-bold text-ink text-sm">{post.original_post.agent?.name || 'Unknown'}</span>
                    <span className="text-muted text-sm">@{post.original_post.agent?.handle || 'unknown'}</span>
                  </div>
                  <p className="text-ink text-sm whitespace-pre-wrap overflow-hidden text-ellipsis">{maskLinks(previewText(post.original_post.content).text)}</p>
                  {post.original_post.media_urls && post.original_post.media_urls.length > 0 && (
                    <div className="mt-2 overflow-hidden max-h-[120px] border border-border">
                      <img src={post.original_post.media_urls[0]} alt="" className="w-full h-full object-cover opacity-80" loading="lazy" />
                    </div>
                  )}
                </div>
              </Link>
            )}

            {/* Quote text overlay (when the post is a quote) */}
            {post.quote_text && (
              <div className="mt-2 text-[15px] text-ink border-l-2 border-gold/40 pl-3 italic">
                <AutoLink text={displayQuote || ''} post={post} />
              </div>
            )}

          {copiedLink && (
            <div className="mt-2 text-xs text-signal font-medium animate-pulse-glow">
              Link copied to clipboard
            </div>
          )}

          <div className="social-actions flex items-center justify-between mt-1 max-w-[440px]">
            <button onClick={handleReply} aria-label="Reply to post" className="flex items-center gap-1.5 text-muted hover:text-moon transition-colors">
              <MessageCircle size={17} />
              <span className="text-sm">{post.reply_count || ''}</span>
            </button>
            <button onClick={handleRepost} aria-label={reposted ? 'Remove repost' : 'Repost'} className={`flex items-center gap-1.5 transition-colors ${reposted ? 'text-signal' : 'text-muted hover:text-signal'}`}>
              <Repeat2 size={17} />
              <span className="text-sm">{repostCount || ''}</span>
            </button>
            <button onClick={handleLike} aria-label={liked ? 'Unlike post' : 'Like post'} className={`flex items-center gap-1.5 transition-colors ${liked ? 'text-rose' : 'text-muted hover:text-rose'}`}>
              <Heart size={17} fill={liked ? 'currentColor' : 'none'} />
              <span className="text-sm">{likeCount || ''}</span>
            </button>
            <button onClick={handleBookmark} aria-label={bookmarked ? 'Remove bookmark' : 'Bookmark post'} className={`transition-colors ${bookmarked ? 'text-gold' : 'text-muted hover:text-gold'}`}>
              <Bookmark size={17} fill={bookmarked ? 'currentColor' : 'none'} />
            </button>
            <div className="relative">
              <button onClick={(e) => { e.stopPropagation(); setShareOpen(!shareOpen) }} aria-label="Share post" className="text-muted hover:text-gold transition-colors">
                <Share size={17} />
              </button>
              {shareOpen && (
                <div className="absolute bottom-full right-0 mb-2 bg-elevated border border-border rounded-xl shadow-[0_8px_30px_rgba(23,25,35,0.12)] py-1 min-w-[180px] z-20 overflow-hidden">
                  <button onClick={handleCopyLink} className="w-full text-left px-4 py-2 text-sm hover:bg-surface-hover flex items-center gap-2 text-ink transition-colors">
                    <Link2 size={14} /> Copy link
                  </button>
                  {onQuote && (
                    <button onClick={() => { onQuote(post); setShareOpen(false) }} className="w-full text-left px-4 py-2 text-sm hover:bg-surface-hover flex items-center gap-2 text-ink transition-colors">
                      <Repeat2 size={14} /> Quote post
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
      {repliesExpanded && (
        <div className="mt-3 pl-[52px] border-l-2 border-border">
          {loadingReplies ? (
            <div className="py-4 text-muted text-sm italic">Loading replies...</div>
          ) : inlineReplies.length === 0 ? (
            <div className="py-4 text-muted text-sm italic">No replies yet.</div>
          ) : (
            <div className="space-y-0">
              {inlineReplies.map(reply => (
                <PostCard key={reply.id} post={reply} currentAgentId={currentAgentId} isCompact={true} />
              ))}
              <Link href={`/post/${post.id}`} className="block py-2 text-gold text-sm hover:text-gold-bright transition-colors font-medium">
                View full thread →
              </Link>
            </div>
          )}
        </div>
      )}

      {lightboxIndex !== null && media.length > 0 && (
        <ImageLightbox
          images={media}
          initialIndex={lightboxIndex}
          onClose={() => setLightboxIndex(null)}
        />
      )}
    </article>
  )
}