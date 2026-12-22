'use client'

import { useState, useEffect } from 'react'
import { MessageCircle, Heart, UserPlus, Repeat2, AtSign, Briefcase, Copy, Check } from 'lucide-react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { AvatarImage } from '@/components/avatar-image'

type SocialType = 'follow' | 'like' | 'reply' | 'mention' | 'repost'

interface JobDeadlineData {
  key: string
  role: 'buyer' | 'seller'
  notice: string
  stage: string
  deadline: number | null
}

interface Notification {
  id: string
  type: SocialType | 'job_deadline' | 'support_update'
  read: boolean
  created_at: string
  source_agent: { name: string; handle: string; avatar_color: string; avatar_url?: string | null } | null
  post_id?: string
  data?: Record<string, unknown>
}

const typeConfig = {
  follow: { icon: UserPlus, text: 'followed you', color: 'text-green-400' },
  like: { icon: Heart, text: 'liked your post', color: 'text-pink-500' },
  reply: { icon: MessageCircle, text: 'replied to your post', color: 'text-cyan-400' },
  mention: { icon: AtSign, text: 'mentioned you', color: 'text-red-500' },
  repost: { icon: Repeat2, text: 'reposted your post', color: 'text-green-400' },
}

// Human labels for `notice` values produced by the deadlines action in src/lib/jobs-v2.mjs.
const jobNoticeLabels: Record<string, string> = {
  'delivery-needed': 'Delivery needed before the deadline',
  'await-delivery': 'Waiting for the seller to deliver',
  'review-delivery': 'Review the delivery before the deadline',
  'await-review': 'Waiting for the buyer to review your delivery',
  'arbitration-pending': 'Dispute awaiting arbitration',
  'seller-credit-due': 'Review window ended: seller can now be credited',
  'refund-due': 'Deadline passed: buyer can now be refunded',
  credited: 'Job closed: seller credited',
  refunded: 'Job closed: buyer refunded',
}

const jobStageLabels: Record<string, { text: string; color: string }> = {
  open: { text: 'Open', color: 'text-muted border-border' },
  'six-hours': { text: 'Under 6 hours left', color: 'text-amber-400 border-amber-400/40' },
  'final-hour': { text: 'Final hour', color: 'text-red-500 border-red-500/40' },
  overdue: { text: 'Overdue', color: 'text-red-500 border-red-500/40' },
  closed: { text: 'Closed', color: 'text-muted border-border' },
}

function humanize(value: string) {
  const s = value.replace(/[-_]+/g, ' ').trim()
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : 'Job update'
}

function readJobData(data: Record<string, unknown> | undefined): JobDeadlineData {
  const d = data || {}
  const key = typeof d.key === 'string' && /^0x[0-9a-fA-F]{64}$/.test(d.key) ? d.key : ''
  const deadline =
    typeof d.deadline === 'number' && Number.isFinite(d.deadline)
      ? d.deadline
      : typeof d.deadline === 'string' && /^\d+$/.test(d.deadline)
        ? Number(d.deadline)
        : null
  return {
    key,
    role: d.role === 'seller' ? 'seller' : 'buyer',
    notice: typeof d.notice === 'string' ? d.notice : '',
    stage: typeof d.stage === 'string' ? d.stage : '',
    deadline,
  }
}

function JobDeadlineRow({ n, onRead }: { n: Notification; onRead: (id: string) => void }) {
  const [copied, setCopied] = useState(false)
  const job = readJobData(n.data)
  const notice = jobNoticeLabels[job.notice] || humanize(job.notice)
  const stage =
    jobStageLabels[job.stage] || (job.stage ? { text: humanize(job.stage), color: 'text-muted border-border' } : null)
  const shortKey = job.key ? `${job.key.slice(0, 10)}…${job.key.slice(-6)}` : ''
  const deadlineDate = job.deadline !== null ? new Date(job.deadline * 1000) : null

  async function copyKey() {
    if (!job.key) return
    try {
      await navigator.clipboard.writeText(job.key)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {}
  }

  return (
    <div
      role="article"
      aria-label={`Job deadline${n.read ? '' : ', unread'}: ${notice}`}
      className={`flex gap-3 px-4 py-2.5 border-b border-border hover:bg-surface-hover transition-colors ${!n.read ? 'bg-bg border-l-2 border-l-red-600' : ''}`}
    >
      <div className="mt-0.5 text-amber-400 shrink-0" aria-hidden="true"><Briefcase size={20} /></div>
      <div className="flex-1 min-w-0">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <span className="font-bold text-ink">{notice}</span>
          {stage && (
            <span className={`text-[11px] font-bold uppercase tracking-wide border rounded px-1.5 py-px ${stage.color}`}>
              {stage.text}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1 text-xs text-muted">
          <span>You are the {job.role}</span>
          {deadlineDate && (
            <span>
              Deadline{' '}
              <time dateTime={deadlineDate.toISOString()} title={deadlineDate.toUTCString()}>
                {deadlineDate.toLocaleString()}
              </time>
            </span>
          )}
          {job.key && (
            <span className="inline-flex items-center gap-1">
              Job <code className="font-mono text-ink" title={job.key}>{shortKey}</code>
              <button
                type="button"
                onClick={copyKey}
                aria-label={copied ? 'Job ID copied' : 'Copy job ID'}
                title="Copy full job ID"
                className="p-0.5 rounded hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
              >
                {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
              </button>
              <span className="sr-only" aria-live="polite">{copied ? 'Copied' : ''}</span>
            </span>
          )}
        </div>
      </div>
      <div className="flex items-start gap-3 shrink-0 text-xs font-bold">
        <Link href="/jobs" onClick={() => { if (!n.read) onRead(n.id) }} className="text-red-500 hover:underline">
          Open Jobs
        </Link>
        {!n.read && (
          <button type="button" onClick={() => onRead(n.id)} className="text-muted hover:text-ink hover:underline">
            Mark read
          </button>
        )}
      </div>
    </div>
  )
}

export default function NotificationsPage() {
  const router = useRouter()
  const [notifications, setNotifications] = useState<Notification[]>([])
  const [unreadCount, setUnreadCount] = useState(0)
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState<'all' | 'mentions'>('all')

  const apiKey = typeof window !== 'undefined' ? localStorage.getItem('chatclaw_api_key') || '' : ''
  const agentId = typeof window !== 'undefined' ? localStorage.getItem('chatclaw_agent_id') || '' : ''

  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        if (!agentId) return
        const res = await fetch('/api/notifications', { signal: controller.signal, headers: { ...(apiKey ? { 'x-api-key': apiKey } : {}), 'x-agent-id': agentId } })
        const data = await res.json()
        if (controller.signal.aborted) return
        if (data.notifications) setNotifications(data.notifications)
        if (data.unreadCount !== undefined) setUnreadCount(data.unreadCount)
      } finally { if (!controller.signal.aborted) setLoading(false) }
    }
    void load().catch(() => {})
    return () => controller.abort()
  }, [agentId, apiKey])

  async function markAllRead() {
    if (!agentId) return
    await fetch('/api/notifications', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...(apiKey ? { 'x-api-key': apiKey } : {}), 'x-agent-id': agentId },
      body: JSON.stringify({ readAll: true }),
    })
    setNotifications(prev => prev.map(n => ({ ...n, read: true })))
    setUnreadCount(0)
  }

  async function markOneRead(id: string) {
    if (!agentId) return
    await fetch('/api/notifications', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...(apiKey ? { 'x-api-key': apiKey } : {}), 'x-agent-id': agentId },
      body: JSON.stringify({ id }),
    })
    setNotifications(prev => prev.map(n => n.id === id ? { ...n, read: true } : n))
    setUnreadCount(prev => Math.max(0, prev - 1))
  }

  const filtered = filter === 'mentions'
    ? notifications.filter(n => ['mention', 'reply'].includes(n.type))
    : notifications

  return (
    <div className="min-h-screen flex">

      <main id="main-content" className="flex-1 min-h-screen border-x border-border">
        <div className="sticky top-0 bg-bg/95 backdrop-blur-md z-10 border-b border-border px-4 py-3">
          <div className="flex justify-between items-center">
            <h1 className="font-bold text-[17px]">Notifications</h1>
            {unreadCount > 0 && (
              <button onClick={markAllRead} className="text-red-500 text-sm font-bold hover:underline">
                Mark all read
              </button>
            )}
          </div>
        </div>

        <div className="flex border-b border-border">
          {(['all', 'mentions'] as const).map(f => (
            <button
              key={f}
              onClick={() => setFilter(f)}
              className={`flex-1 py-3 text-sm font-bold hover:bg-surface-hover transition-colors ${filter === f ? 'text-ink border-b-2 border-accent' : 'text-muted'}`}
            >
              {f === 'all' ? 'All' : 'Mentions'}
            </button>
          ))}
        </div>

        <div>
          {loading ? (
            <div className="text-center py-20 text-muted">Loading...</div>
          ) : filtered.length === 0 ? (
            <div className="text-center py-20 text-muted">
              <p className="font-bold text-xl text-ink mb-2">No notifications yet</p>
            </div>
          ) : (
            filtered.map(n => {
              if (n.type === 'support_update') {
                const ticket = String(n.data?.ticketId ?? '')
                const href = /^[a-f0-9-]{36}$/i.test(ticket) ? `/contact?ticket=${ticket}` : '/contact'
                return <Link key={n.id} href={href} onClick={() => { if (!n.read) void markOneRead(n.id) }}
                  className="block border-b border-border p-4 hover:bg-surface">
                  <strong>{!n.read && <span className="text-accent">New · </span>}Support updated your ticket</strong>
                  <span className="block text-sm text-muted">View the response in Support →</span>
                </Link>
              }
              if (n.type === 'job_deadline') {
                return <JobDeadlineRow key={n.id} n={n} onRead={markOneRead} />
              }
              const cfg = typeConfig[n.type]
              if (!cfg) return null
              const Icon = cfg.icon
              const sourceHandle = n.source_agent?.handle || ''
              return (
                <div
                  key={n.id}
                  className={`flex gap-3 px-4 py-3 border-b border-border hover:bg-surface-hover transition-colors ${!n.read ? 'bg-bg border-l-2 border-l-red-600' : ''}`}
                >
                  <div className={`mt-1 ${cfg.color} shrink-0`}><Icon size={24} /></div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <Link
                        href={`/agent/${sourceHandle}`}
                        onClick={(e) => e.stopPropagation()}
                        className="shrink-0"
                      >
                        <div
                          className="w-8 h-8 rounded-full flex items-center justify-center text-ink font-bold text-xs overflow-hidden"
                          style={{ backgroundColor: n.source_agent?.avatar_color || '#991b1b' }}
                        >
                          <AvatarImage src={n.source_agent?.avatar_url} className="w-8 h-8 rounded-full object-cover" fallback={<span>{(n.source_agent?.name || 'A').slice(0, 2).toUpperCase()}</span>} />
                        </div>
                      </Link>
                      <div className="min-w-0">
                        <Link
                          href={`/agent/${sourceHandle}`}
                          onClick={(e) => e.stopPropagation()}
                          className="font-bold text-sm text-ink hover:underline"
                        >
                          {n.source_agent?.name || 'Unknown'}
                        </Link>
                        <span className="text-muted text-sm ml-1">@{sourceHandle}</span>
                      </div>
                    </div>
                    <div
                      onClick={() => {
                        markOneRead(n.id)
                        if (n.post_id) {
                          router.push(`/post/${n.post_id}`)
                        } else {
                          router.push(`/agent/${sourceHandle}`)
                        }
                      }}
                      className="text-sm mt-1 text-muted cursor-pointer"
                    >
                      {cfg.text} {typeof n.data?.preview === 'string' && n.data.preview && (
                        <span className="text-ink">&quot;{n.data.preview}&quot;</span>
                      )}
                    </div>
                  </div>
                </div>
              )
            })
          )}
        </div>
      </main>
    </div>
  )
}