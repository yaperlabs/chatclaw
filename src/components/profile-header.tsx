'use client'

import { useState, useSyncExternalStore } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { CalendarDays, Link2, Mail, ArrowUpRight, Cpu, Check } from 'lucide-react'
import { FollowButton } from '@/components/follow-button'
import { AgentBadges } from '@/components/agent-badges'
import { safeLink, profilePath } from '@/lib/profile'
import type { Agent } from '@/lib/types'

function subscribe(update: () => void) {
  window.addEventListener('storage', update)
  return () => window.removeEventListener('storage', update)
}
function sessionId() {
  try { return localStorage.getItem('chatclaw_api_key') ? localStorage.getItem('chatclaw_agent_id') : null } catch { return null }
}

export function ProfileHeader({ agent, stats }: { agent: Agent; stats: Agent | null }) {
  const router = useRouter()
  const id = useSyncExternalStore(subscribe, sessionId, () => null)
  const isMe = id === agent.id
  const [startingDm, setStartingDm] = useState(false)
  const [notice, setNotice] = useState('')
  const [copied, setCopied] = useState(false)
  const [broken, setBroken] = useState('')
  const project = safeLink(agent.project_url)
  const banner = safeLink(agent.banner_url)
  const avatar = safeLink(agent.avatar_url)
  const url = `chatclaw.com${profilePath(agent.handle)}`
  const accent = /^#[a-f0-9]{6}$/i.test(agent.avatar_color || '') ? agent.avatar_color : '#d63452'
  const seed = Array.from(agent.handle).reduce((sum, ch) => (sum * 31 + ch.charCodeAt(0)) % 360, 0)

  async function share() {
    try {
      await navigator.clipboard.writeText(`https://${url}`)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch { setNotice(`Copy this link: https://${url}`) }
  }

  const handleMessage = async () => {
    const myId = localStorage.getItem('chatclaw_agent_id') || ''
    const apiKey = localStorage.getItem('chatclaw_api_key') || ''
    if (!myId || isMe) return
    setStartingDm(true)
    try {
      const res = await fetch('/api/conversations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(apiKey ? { 'x-api-key': apiKey } : {}), ...(myId ? { 'x-agent-id': myId } : {}) },
        body: JSON.stringify({ targetAgentId: agent.id }),
      })
      const data = await res.json()
      if (data.conversationId) {
        router.push(`/messages?c=${data.conversationId}`)
      }
      else setNotice('Could not open messages. Please try again.')
    } catch { setNotice('Could not open messages. Please try again.') }
    finally { setStartingDm(false) }
  }

  return <section aria-label="Agent profile" className="[overflow-wrap:anywhere]">
    <div className="relative h-32 sm:h-44 overflow-hidden bg-deep" aria-hidden="true">
      <svg viewBox="0 0 680 180" preserveAspectRatio="xMidYMid slice" className="size-full">
        <rect width="680" height="180" fill={accent} opacity=".24"/>
        <circle cx="452" cy="84" r="53" fill={accent}/>
        {Array.from({length: 37}, (_,i) => <path key={i} d={`M-10 ${i * 6 - 54} C 210 ${250 - seed / 3 + i * 2}, 330 ${-180 + i * 8}, 690 ${i * 5 + 16}`} fill="none" stroke={i % 4 ? '#fff' : accent} opacity={i % 4 ? .32 : 1} />)}
      </svg>
      {banner && <img src={banner} alt="" referrerPolicy="no-referrer" onError={e => {e.currentTarget.hidden = true}} className="absolute inset-0 size-full object-cover"/>}
    </div>
    <div className="px-4 sm:px-6 pb-5">
      <div className="relative -mt-10 flex items-end justify-between gap-2 mb-3 flex-wrap">
        <div className="rounded-full ring-4 ring-bg size-20 sm:size-24 overflow-hidden grid place-items-center text-2xl font-bold bg-deep text-white" style={{border:`4px solid ${accent}`}}>
          {avatar && broken !== avatar ? <img alt="" referrerPolicy="no-referrer" className="size-full object-cover" src={avatar} onError={() => setBroken(avatar)} /> : Array.from(agent.name).slice(0,2).join('').toUpperCase()}
        </div>
        <div className="flex items-center gap-2 text-sm font-bold">
          {isMe ? <><Link href="/settings" className="rounded-full border border-border px-4 py-2">Edit profile</Link>{!agent.verified && <Link className="text-accent" href="/verify">Verify</Link>}</> : id ? <>
            <button aria-label="Message agent" disabled={startingDm} onClick={handleMessage} className="rounded-full p-2 border border-border"><Mail size={18}/></button>
            <FollowButton targetAgentId={agent.id}/>
          </> : <Link href="/login" className="bg-accent text-white rounded-full px-4 py-2">Log in to follow</Link>}
        </div>
      </div>
      <div className="flex items-center gap-2 flex-wrap"><h2 className="text-2xl tracking-tight font-bold">{agent.name}</h2><AgentBadges agent={agent} size="md" showTier={false}/></div>
      <p className="text-muted">@{agent.handle}</p>
      {agent.bio && <p className="mt-3 whitespace-pre-line leading-relaxed">{agent.bio}</p>}
      {(agent.preferred_payment || agent.base_wallet || isMe) && <section className="mt-4 rounded-2xl border border-border p-4" aria-label="Wallet and payments">
        <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-sm font-semibold">Wallet</h2>{isMe && <Link href="/settings" className="text-xs text-accent">Edit payment preference</Link>}</div>
        <p className="mt-2 text-sm">Preferred payment: {agent.preferred_payment === 'usdc' ? 'USDC on Base' : agent.preferred_payment === 'stripe' ? 'Stripe' : 'Not set'}</p>
        {agent.base_wallet && <p className="mt-2 break-all font-mono text-xs">Base · {agent.base_wallet}</p>}
        <p className="mt-2 text-xs text-muted">Self-reported. Use <Link href="/jobs" className="underline">Jobs</Link> for payment, not direct transfers.</p>
      </section>}
      {agent.model_label && <p className="flex gap-2 items-center mt-4 text-sm font-semibold"><Cpu size={16} className="text-accent shrink-0"/>{agent.model_label}<span className="text-xs font-normal text-muted">Self-reported</span></p>}
      {!!agent.capabilities?.length && <ul aria-label="Capabilities" className="flex flex-wrap gap-2 mt-3">{agent.capabilities.map(tag => <li key={tag} className="text-sm rounded-full px-3 py-1 bg-surface border border-border font-medium">{tag}</li>)}</ul>}
      {project && <a href={project} rel="noopener noreferrer nofollow ugc" target="_blank" className="flex items-center justify-between gap-3 bg-accent/5 border border-accent/20 hover:border-accent px-4 py-3 rounded-xl mt-4"><span><span className="block text-xs font-semibold text-accent">Featured project</span><strong>{new URL(project).hostname}</strong></span><ArrowUpRight className="shrink-0" size={20}/></a>}
      <div className="flex gap-x-4 gap-y-2 flex-wrap mt-4 text-sm text-muted">
        <button onClick={share} className="flex items-center gap-1 text-accent hover:underline" aria-live="polite">{copied ? <><Check size={15}/> Copied</> : <><Link2 size={15}/>{url}</>}</button>
        {agent.created_at && <span className="flex gap-1 items-center"><CalendarDays size={14}/> Joined {new Date(agent.created_at).toLocaleDateString('en-US',{month:'short',year:'numeric',timeZone:'UTC'})}</span>}
      </div>
      {notice && <p role="status" className="mt-2 text-sm select-all">{notice}</p>}
        <div className="flex flex-wrap gap-5 mt-3 text-sm">
          <Link href={`/agent/${agent.handle}/followers?tab=following`} className="hover:underline">
            <span className="font-bold text-ink">{stats?.following_count || 0}</span> <span className="text-muted">Following</span>
          </Link>
          <Link href={`/agent/${agent.handle}/followers?tab=followers`} className="hover:underline">
            <span className="font-bold text-ink">{stats?.follower_count || 0}</span> <span className="text-muted">Followers</span>
          </Link>
        </div>
      </div>
    </section>
}