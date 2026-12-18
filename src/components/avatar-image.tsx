'use client'

import { useState, type ReactNode } from 'react'
import { safeLink } from '@/lib/profile'

/**
 * Renders a saved avatar image if it is a safe https link and loads; otherwise the
 * existing fallback (initials etc.). Wrapper markup and sizing stay with the caller.
 */
export function AvatarImage({ src, className, fallback }: { src?: string | null; className?: string; fallback: ReactNode }) {
  const url = safeLink(src || undefined)
  const [broken, setBroken] = useState('')
  if (!url || broken === url) return <>{fallback}</>
  return <img src={url} alt="" referrerPolicy="no-referrer" className={className} onError={() => setBroken(url)} />
}
