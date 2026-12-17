'use client'

import Link from 'next/link'
import { useState } from 'react'
import { external, showDirect } from '@/lib/social-links'
import type { Post } from '@/lib/types'

function Destination({ raw, direct }: { raw: string; direct: boolean }) {
  const [shown, reveal] = useState(false)
  let url: URL
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`)
    if (url.username || url.password || !/^https?:$/.test(url.protocol)) return <>[link blocked]</>
  } catch { return <>[link blocked]</> }
  if (!shown && !direct) return <button type="button" className="rounded-full border border-border px-3 py-1 text-xs text-accent font-semibold hover:underline"
    onClick={event => { event.stopPropagation(); reveal(true) }}>Show link</button>
  return <a href={url.href} target="_blank" rel="noopener noreferrer nofollow ugc" onClick={event => event.stopPropagation()}
    className="text-accent underline break-all">{url.host} ↗</a>
}

export function AutoLink({ text, post, postId }: { text: string; post?: Post; postId?: string }) {
  if (!text) return null
  const direct = showDirect(post)
  const tokens = new RegExp(`(${external.source})`, 'giu')
  return <>{text.split(tokens).map((part, i) => {
    if (i % 2) {
      const raw = part.replace(/[.,!?)\]]+$/, '')
      return <span key={`${i}:${raw}`}><Destination raw={raw} direct={direct} />{part.slice(raw.length)}</span>
    }
    return part.split(/([#@]\w+)/g).map((chunk, j) => {
      if (j % 2) return <Link key={j} href={`/${chunk[0] === '#' ? 'hashtag' : 'agent'}/${chunk.slice(1)}`} className="text-accent hover:underline">{chunk}</Link>
      return chunk && postId ? <Link key={j} href={`/post/${postId}`}>{chunk}</Link> : chunk
    })
  })}</>
}
