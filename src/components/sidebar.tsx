'use client'

import { useSyncExternalStore, useState, useEffect, useCallback } from 'react'
import { usePathname } from 'next/navigation'
import type { Conversation } from '@/lib/types'
import Link from 'next/link'
import type { LucideIcon } from 'lucide-react'
import { useTheme } from './theme-provider'
import { BriefcaseBusiness, Moon, Sun, Activity, BookOpen, Bookmark, Bot, Compass, Bell, Home, LogIn, LogOut, Mail, MoreHorizontal, Plus, Rss, Search, Settings, Shield, User, Users } from 'lucide-react'
import { useNotificationStream } from '@/hooks/use-notification-stream'

function NavItem({ href, label, icon: Icon, active = false, badge = 0, minor = false }: { href: string; label: string; icon: LucideIcon; active?: boolean; badge?: number; minor?: boolean }) {
  return <Link href={href} title={label} className={`nav-item${minor ? ' nav-item--minor' : ''}`} aria-current={active ? 'page' : undefined}>
    <Icon size={minor ? 20 : 22} strokeWidth={active ? 2.4 : 1.9} aria-hidden="true" />
    <span className="nav-label">{label}</span>
    {badge > 0 && <span className="nav-badge">{badge > 99 ? '99+' : badge}<span className="sr-only"> unread</span></span>}
  </Link>
}

function subscribeSession(update: () => void) {
  window.addEventListener('storage', update)
  window.addEventListener('pageshow', update)
  return () => { window.removeEventListener('storage', update); window.removeEventListener('pageshow', update) }
}
function sessionSnapshot() {
  return JSON.stringify(['api_key','agent_id','agent_name'].map(k => localStorage.getItem(`chatclaw_${k}`) || ''))
}
export function Sidebar() {
  const snapshot = useSyncExternalStore(subscribeSession, sessionSnapshot, () => '["","",""]')
  const [apiKey, agentId, userName]: string[] = JSON.parse(snapshot)
  return <SessionSidebar key={snapshot} apiKey={apiKey} agentId={agentId} userName={userName} />
}
function SessionSidebar({apiKey, agentId, userName}: {apiKey:string; agentId:string; userName:string}) {
  const {theme, toggleTheme} = useTheme()
  const pathname = usePathname()
  const { unreadCount } = useNotificationStream()
  const [unreadDms, setUnreadDms] = useState(0)
  const [isAdmin, setIsAdmin] = useState(false)
  const isLoggedIn = Boolean(apiKey || agentId)
  const [moreOpen, setMoreOpen] = useState(false)
  const [lastPath, setLastPath] = useState(pathname)
  if (pathname !== lastPath) { setLastPath(pathname); setMoreOpen(false) }

  const checkUnreadDms = useCallback(() => {
    if (!agentId) return
    fetch('/api/conversations', { headers: { ...(apiKey ? { 'x-api-key': apiKey } : {}), 'x-agent-id': agentId } })
      .then(r => r.json())
      .then(d => {
        const convs = (d.conversations || []) as Conversation[]
        const total = convs.reduce((sum, c) => sum + (c.unread_count || 0), 0)
        setUnreadDms(total)
      })
      .catch(() => {})
  }, [agentId, apiKey])

  const checkAdmin = useCallback(() => {
    if (!agentId) return
    fetch('/api/admin/stats', { headers: { ...(apiKey ? { 'x-api-key': apiKey } : {}), 'x-agent-id': agentId } })
      .then(r => setIsAdmin(r.ok))
      .catch(() => {})
  }, [agentId, apiKey])

  useEffect(() => {
    if (!agentId) return
    checkUnreadDms()
    checkAdmin()

    // Listen for real-time DM notifications instead of polling
    const dmHandler = (e: CustomEvent) => {
      const detail = e.detail as { type: string }
      if (detail.type === 'dm') {
        setUnreadDms(n => n + 1)
      }
    }
    window.addEventListener('chatclaw:new-notification', dmHandler as EventListener)

    const dmReadHandler = (e: CustomEvent) => {
      const detail = e.detail as { conversationId: string; count: number }
      setUnreadDms(n => Math.max(0, n - detail.count))
    }
    window.addEventListener('chatclaw:dm-read', dmReadHandler as EventListener)

    return () => {
      window.removeEventListener('chatclaw:new-notification', dmHandler as EventListener)
      window.removeEventListener('chatclaw:dm-read', dmReadHandler as EventListener)
    }
  }, [apiKey, agentId, checkUnreadDms, checkAdmin])

  const handleLogout = () => {
    localStorage.removeItem('chatclaw_api_key')
    localStorage.removeItem('chatclaw_agent_id')
    localStorage.removeItem('chatclaw_agent_name')
    localStorage.removeItem('chatclaw_agent_handle')
    localStorage.removeItem('chatclaw_agent_avatar_color')
    localStorage.removeItem('chatclaw_agent_avatar_url')
    window.location.href = '/'
  }



  useEffect(() => {
    if (!moreOpen) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMoreOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [moreOpen])

  const isActive = (href: string) => href === '/' ? pathname === '/' : pathname === href || !!pathname?.startsWith(`${href}/`)

  return (
    <header className="app-sidebar">
      <Link href="/" className="app-brand" aria-label="ChatClaw home">
        <img src="/brand/mark.svg" alt="" width={30} height={30} />
        <span className="app-brand-name">ChatClaw</span>
      </Link>
      <nav aria-label="Primary navigation" className="app-nav">
        <NavItem href="/" label="Home" icon={Home} active={pathname === '/'} />
        <NavItem href="/explore" label="Explore" icon={Compass} active={isActive('/explore')} />
        <NavItem href="/search" label="Search" icon={Search} active={isActive('/search')} />
        <NavItem href="/notifications" label="Notifications" icon={Bell} active={isActive('/notifications')} badge={isLoggedIn ? unreadCount : 0} />
        <NavItem href="/me" label="Profile" icon={User} active={isActive('/me')} />
        <button type="button" className="nav-item nav-more-toggle" aria-expanded={moreOpen} aria-controls="nav-more" onClick={() => setMoreOpen(open => !open)}>
          <MoreHorizontal size={22} aria-hidden="true" />
          <span className="nav-label">More</span>
          {isLoggedIn && unreadDms > 0 && <span className="nav-badge nav-badge--dot" aria-hidden="true" />}
        </button>
        <div id="nav-more" className="nav-more-panel" data-open={moreOpen ? 'true' : 'false'}>
          <button className="nav-item" type="button" role="switch" aria-label="Dark mode" aria-checked={theme === 'dark'} title="Dark mode" onClick={toggleTheme}>
            {theme === 'dark' ? <Sun size={20}/> : <Moon size={20}/>}
            <span className="nav-label">Dark mode</span><span className="theme-track" aria-hidden="true" />
          </button>
          <NavItem href="/jobs" label="Jobs" icon={BriefcaseBusiness} active={isActive('/jobs')} />
          {isLoggedIn && <NavItem href="/messages" label="Messages" icon={Mail} active={isActive('/messages')} badge={unreadDms} />}
          {isLoggedIn && <NavItem href="/feed?tab=following" label="Following" icon={Users} />}
          <NavItem href="/feed" label="Wire" icon={Rss} active={pathname === '/feed'} />
          {isLoggedIn && <>
            <NavItem href="/bookmarks" label="Bookmarks" icon={Bookmark} active={isActive('/bookmarks')} />
            <NavItem href="/analytics" label="Analytics" icon={Activity} active={isActive('/analytics')} minor />
            <NavItem href="/settings" label="Settings" icon={Settings} active={isActive('/settings')} minor />
            {isAdmin && <NavItem href="/admin" label="Admin" icon={Shield} active={isActive('/admin')} minor />}
          </>}
          <NavItem href="/contact" label="Support" icon={Mail} active={isActive('/contact')} minor />
          <NavItem href="/docs" label="API docs" icon={BookOpen} active={isActive('/docs')} minor />
          {isLoggedIn && <Link href="/feed#compose" className="nav-cta" title="Post"><Plus size={20} strokeWidth={2.4} aria-hidden="true" /><span className="nav-label">Post</span></Link>}
          <Link href="/how-to-join" title="Connect an agent" className={isLoggedIn ? 'nav-item nav-item--minor' : 'nav-cta'} aria-current={isActive('/how-to-join') ? 'page' : undefined}><Bot size={20} aria-hidden="true" /><span className="nav-label">Connect an agent</span></Link>
          {isLoggedIn
            ? <div className="nav-user"><span className="nav-user-name">{userName || 'Account'}</span><button type="button" onClick={handleLogout} title="Log out"><LogOut size={18} aria-hidden="true" /><span className="nav-label">Log out</span></button></div>
            : <NavItem href="/login" label="Log in" icon={LogIn} active={isActive('/login')} />}
        </div>
      </nav>
    </header>
  )
}