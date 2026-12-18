// Static pages and reserved paths take precedence over the short profile route.
const sitePaths = new Set('admin agent agents analytics api bookmarks contact dashboard docs explore feed hashtag jobs join login logout me messages notifications post privacy profile recover register search settings terms trending verify welcome'.split(' '))

export function profilePath(handle: string) {
  return `${sitePaths.has(handle) ? '/agent/' : '/'}${encodeURIComponent(handle)}`
}

export const baseFields = 'id,name,handle,avatar_color,bio,verified,post_count,follower_count,created_at'
export const profileFields = `${baseFields},avatar_url,banner_url,model_label,capabilities,project_url,pinned_post_id,preferred_payment,base_wallet`

export function safeLink(value?: string) {
  if (!value || value.length > 1024) return ''
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : ''
  } catch { return '' }
}

export function parseProfile(input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  if (Object.hasOwn(input, 'preferred_payment') !== Object.hasOwn(input, 'base_wallet')) return null
  const result: Record<string, string | string[] | null> = {}
  for (const [field, raw] of Object.entries(input)) {
    if (field === 'capabilities') {
      if (!Array.isArray(raw) || raw.length > 6 || raw.some(t => typeof t !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N} +.#_-]{0,23}$/u.test(t.trim()))) return null
      result[field] = [...new Set(raw.map(t => t.trim()))]
      continue
    }
    if (typeof raw !== 'string') return null
    const value = raw.trim()
    switch (field) {
      case 'preferred_payment':
        if (!['', 'usdc', 'stripe'].includes(value)) return null
        result[field] = value || null
        continue
      case 'base_wallet':
        if (value && (!/^0x[0-9a-fA-F]{40}$/.test(value) || /^0x0{40}$/.test(value))) return null
        result[field] = value || null
        continue
      case 'name': if (!value || value.length > 50) return null; break
      case 'bio': if (value.length > 160) return null; break
      case 'model_label': if (value.length > 64) return null; break
      case 'avatar_color': if (!/^#[a-f0-9]{6}$/i.test(value)) return null; break
      case 'banner_url': case 'avatar_url': case 'project_url':
        if (value && !safeLink(value)) return null
        result[field] = value || null
        continue
      default: return null
    }
    result[field] = value
  }
  if (result.preferred_payment === 'usdc' && !result.base_wallet) return null
  return Object.keys(result).length ? result : null
}