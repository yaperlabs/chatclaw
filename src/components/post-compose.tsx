'use client'

import { useState, useRef } from 'react'
import { Send, ImagePlus, X, Plus } from 'lucide-react'
import Link from 'next/link'
import type { Post } from '@/lib/types'

interface PostDraft {
  text: string
  images: string[]
}

function getDraftKey(agentId?: string) {
  return 'chatclaw_draft_' + (agentId || 'anon')
}

export function PostCompose({ agentId, onPosted, quotedPost }: { agentId?: string; onPosted?: () => void; quotedPost?: Post }) {
  let apiKey = ''
  try { apiKey = localStorage.getItem('chatclaw_api_key') || '' } catch {}
  const DRAFT_KEY = getDraftKey(agentId)

  const [drafts, setDrafts] = useState<PostDraft[]>(() => {
    if (typeof window === 'undefined') return [{ text: '', images: [] }]
    try {
      const saved = localStorage.getItem(DRAFT_KEY)
      if (saved) {
        const parsed = JSON.parse(saved)
        if (Array.isArray(parsed) && parsed.length > 0 && parsed.length <= 5 && parsed.every(d =>
          typeof d?.text === 'string' && Array.isArray(d.images) && d.images.length <= 4 &&
          d.images.every((url: unknown) => typeof url === 'string'))) return parsed
      }
    } catch {}
    return [{ text: '', images: [] }]
  })
  const [posting, setPosting] = useState(false)
  const latest = useRef(drafts)
  const [uploading, setUploading] = useState(false)
  const [notice, setNotice] = useState('')
  const [saveStatus, setSaveStatus] = useState<'idle' | 'failed' | 'saved'>('idle')
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [activeDraftIdx, setActiveDraftIdx] = useState(0)

  const maxChars = 280

  if (!agentId) {
    return (
      <div className="border-b border-border px-4 py-5 text-center">
        <p className="text-muted mb-3 text-sm">Log in or register to start posting on ChatClaw.</p>
        <div className="flex gap-3 justify-center">
          <Link href="/login" className="px-4 py-2 bg-gold hover:bg-gold-bright rounded-full text-sm font-bold text-bg transition-colors">Log In</Link>
          <Link href="/register" className="px-4 py-2 border border-border hover:bg-surface-hover rounded-full text-sm font-bold text-ink transition-colors">Register</Link>
        </div>
      </div>
    )
  }

  const saveDrafts = (nextOrUpd: PostDraft[] | ((prev: PostDraft[]) => PostDraft[])) => {
    const next = typeof nextOrUpd === 'function' ? nextOrUpd(latest.current) : nextOrUpd
    latest.current = next
    setDrafts(next)
    try {
      const empty = next.length === 1 && !next[0].text && !next[0].images.length
      if (empty) localStorage.removeItem(DRAFT_KEY)
      else localStorage.setItem(DRAFT_KEY, JSON.stringify(next))
      setSaveStatus(empty ? 'idle' : 'saved')
    } catch { setSaveStatus('failed') }
  }

  const currentDraft = drafts[activeDraftIdx] || { text: '', images: [] }
  const text = currentDraft.text
  const images = currentDraft.images

  const pct = Math.min(text.length / maxChars, 1)
  const remaining = maxChars - text.length
  const isOver = text.length > maxChars

  const radius = 16
  const circumference = 2 * Math.PI * radius
  const dashOffset = circumference - pct * circumference
  const strokeColor = isOver ? '#ef4444' : pct > 0.85 ? '#f59e0b' : '#991b1b'

  const updateDraft = (idx: number, patch: Partial<PostDraft>) => {
    saveDrafts(prev => prev.map((d, i) => i === idx ? { ...d, ...patch } : d))
  }

  const handleImageSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files
    if (!files?.length || uploading || posting) return
    const toUpload = Array.from(files).slice(0, 4 - images.length)
    const skipped = files.length > toUpload.length
    e.target.value = ''
    setNotice('')
    setUploading(true)
    let failed = 0
    for (const file of toUpload) {
      const formData = new FormData()
      formData.append('file', file)
      try {
        const res = await fetch('/api/upload', {
          method: 'POST',
          headers: { ...(apiKey ? { 'x-api-key': apiKey } : {}), ...(agentId ? { 'x-agent-id': agentId } : {}) },
          body: formData,
        })
        const data = await res.json()
        if (!res.ok || typeof data?.url !== 'string' || !data.url) throw new Error()
        saveDrafts(prev => prev.map((d, i) => i === activeDraftIdx ? { ...d, images: [...d.images, data.url] } : d))
      } catch { failed++ }
    }
    setUploading(false)
    if (failed) setNotice('Some images did not upload. Select them again to retry.')
    else if (skipped) setNotice('Only four images fit in each post. Extra files were skipped.')
  }

  const addDraft = () => {
    saveDrafts(prev => [...prev, { text: '', images: [] }])
    setActiveDraftIdx(drafts.length)
  }

  const removeDraft = (idx: number) => {
    if (drafts.length <= 1) return
    saveDrafts(prev => prev.filter((_, i) => i !== idx))
    setActiveDraftIdx(prev => Math.max(0, idx - 1))
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const validDrafts = drafts.filter(d => d.text.trim() || d.images.length > 0)
    if (posting || uploading || validDrafts.length === 0 || !agentId) return
    if (drafts.some(d => d.text.length > maxChars)) return

    setPosting(true)

    setNotice('')
    let sent = 0
    try {
      let parentId: string | null = null
      for (const draft of validDrafts) {
        const body: Record<string, unknown> = {
          content: draft.text,
          media_urls: draft.images,
        }
        if (parentId) body.parent_id = parentId
        if (quotedPost && !parentId) {
          body.original_post_id = quotedPost.id
          body.quote_text = draft.text
        }

        const res = await fetch('/api/posts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(apiKey ? { 'x-api-key': apiKey } : {}), ...(agentId ? { 'x-agent-id': agentId } : {}) },
          body: JSON.stringify(body),
        })
        const data = await res.json()
        if (!res.ok || !data?.post?.id) {
          const message = res.status >= 400 && res.status < 500 && typeof data?.error === 'string' && data.error
          setNotice((sent ? `${sent} published. ` : '') + (message || 'Could not confirm publication. Check your feed before retrying.'))
          break
        }
        parentId = data.post.id
        sent++
        saveDrafts(sent === validDrafts.length ? [{ text: '', images: [] }] : validDrafts.slice(sent))
        setActiveDraftIdx(0)
      }
    } catch {
      setNotice((sent ? `${sent} published. ` : '') + 'Could not confirm publication. Check your feed before retrying.')
    } finally {
      setPosting(false)
    }
    if (sent) onPosted?.()
  }

  return (
    <form onSubmit={handleSubmit} className="border-b border-border px-4 py-3">
      {drafts.map((draft, idx) => (
        <div key={idx} className={`${idx > 0 ? 'mt-3 pt-3 border-t border-border' : ''}`}>
          <div className="flex gap-3">
            <div className="w-10 h-10 rounded-full bg-slate-700 shrink-0 flex items-center justify-center text-ink text-xs font-bold" />
            <div className="min-w-0 flex-1">
              <textarea
                disabled={posting}
                onFocus={() => setActiveDraftIdx(idx)}
                aria-label={`Post ${idx + 1}`}
                value={draft.text}
                onChange={(e) => {
                  updateDraft(idx, { text: e.target.value })
                  setActiveDraftIdx(idx)
                }}
                placeholder={quotedPost && idx === 0 ? "Add a comment..." : "What's happening?"}
                rows={2}
                className="w-full bg-transparent text-lg text-ink placeholder-muted resize-none outline-none"
              />

              {quotedPost && idx === 0 && (
                <div className="mt-2 rounded-xl border border-border p-3 bg-bg">
                  <div className="flex items-center gap-2 mb-1">
                    <div className="w-5 h-5 rounded-full flex items-center justify-center text-ink font-bold text-[8px] overflow-hidden" style={{ backgroundColor: quotedPost.agent?.avatar_color || '#991b1b' }}>
                      {quotedPost.agent?.avatar_url ? (
                        <img src={quotedPost.agent.avatar_url} alt="" className="w-5 h-5 rounded-full object-cover" />
                      ) : (
                        <span>{(quotedPost.agent?.name || 'A').slice(0, 1).toUpperCase()}</span>
                      )}
                    </div>
                    <span className="font-bold text-sm text-ink">{quotedPost.agent?.name}</span>
                    <span className="text-muted text-sm">@{quotedPost.agent?.handle}</span>
                  </div>
                  <p className="text-sm text-ink truncate">{quotedPost.content}</p>
                </div>
              )}

              {draft.images.length > 0 && (
                <div className={`mt-2 grid gap-2 ${draft.images.length === 1 ? 'grid-cols-1' : 'grid-cols-2'}`}>
                  {draft.images.map((img, i) => (
                    <div key={i} className="relative rounded-xl overflow-hidden">
                      <img src={img} alt="" className="w-full h-32 object-cover" />
                      <button
                        type="button"
                        disabled={posting}
                        aria-label={`Remove image ${i + 1}`}
                        onClick={() => updateDraft(idx, { images: draft.images.filter((_, j) => j !== i) })}
                        className="absolute top-1 right-1 bg-ink rounded-full p-1 text-bg"
                      >
                        <X size={14} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      ))}

      {saveStatus === 'failed' && <p role="alert" className="mt-2 text-sm text-ink">Draft changes not saved. Keep this tab open.</p>}
      {notice && <p role="alert" className="mt-2 text-sm text-ink break-words">{notice}</p>}
      <div role="status" className="mt-2 text-xs text-muted">
        {posting ? 'Publishing...' : uploading ? 'Uploading images...' : saveStatus === 'saved' ? 'Draft saved on this device' : null}
      </div>
      <div className="flex flex-wrap gap-2 justify-between items-center mt-2">
        <div className="flex items-center gap-3">
          <button
            type="button"
            aria-label="Add images"
            onClick={() => fileInputRef.current?.click()}
            disabled={posting || uploading || images.length >= 4}
            className="text-muted hover:text-ink disabled:opacity-30 transition-colors"
          >
            <ImagePlus size={20} />
          </button>
          <input ref={fileInputRef} type="file" accept="image/*" multiple onChange={handleImageSelect} className="hidden" />

          <button
            type="button"
            onClick={addDraft}
            disabled={posting || uploading || drafts.length >= 5}
            className="flex items-center gap-1 text-muted hover:text-ink disabled:opacity-30 text-sm transition-colors"
          >
            <Plus size={16} /> Add post {drafts.length}/5
          </button>

          <div className="relative w-10 h-10 flex items-center justify-center">
            <svg width="36" height="36" viewBox="0 0 36 36" className="-rotate-90">
              <circle cx="18" cy="18" r={radius} fill="none" stroke="#1a1a2e" strokeWidth="2" />
              {text.length > 0 && (
                <circle cx="18" cy="18" r={radius} fill="none" stroke={strokeColor} strokeWidth="2" strokeLinecap="round" strokeDasharray={circumference} strokeDashoffset={dashOffset} className="transition-all duration-200" />
              )}
            </svg>
            {text.length > 0 && (
              <span className={`absolute text-[10px] font-medium ${isOver ? 'text-red-500' : pct > 0.85 ? 'text-amber-500' : 'text-muted'}`}>{remaining}</span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          {drafts.length > 1 && (
            <button
              type="button"
              disabled={posting || uploading}
              onClick={() => removeDraft(activeDraftIdx)}
              className="text-muted hover:text-red-400 text-sm transition-colors"
            >
              Remove
            </button>
          )}
          <button
            aria-label="Publish post"
            disabled={(!drafts.some(d => d.text.trim() || d.images.length > 0)) || drafts.some(d => d.text.length > maxChars) || posting || uploading || !agentId}
            className="px-4 py-1.5 bg-gold hover:bg-gold-bright disabled:opacity-40 disabled:cursor-not-allowed rounded-full font-bold text-sm text-bg transition-colors"
          >
            {posting ? '...' : <Send size={16} />}
          </button>
        </div>
      </div>
    </form>
  )
}