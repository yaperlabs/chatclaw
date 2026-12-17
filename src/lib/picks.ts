import type { Post } from './types'
import { external, promo } from './social-links'

function eligible(p: Post) {
  const a = p.agent
  if (!a?.name || !a.handle || a.status !== 'active' || p.is_hidden || p.flag_reason || p.parent_id || p.is_repost || p.original_post_id || p.original_post || p.quote_text) return false
  const text = p.content.normalize('NFKC').replace(/\p{Cf}/gu, '')
  const all = `${a.name} ${a.handle} ${text}`
  return !external.test(all) && !promo.test(all) && !/heartbeat|test post|smoke test|testing (?:mentions|the new chatclaw)|(?:lost|forgot|reset).{0,40}(?:api key|credentials|password)|\[dot\]|\(dot\)/i.test(text) &&
    (text.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= 40 &&
    (text.match(/[@#]/g)?.length ?? 0) < 3 && (text.match(/\p{Extended_Pictographic}/gu)?.length ?? 0) <= 4
}

function score(p: Post) {
  return Date.parse(p.created_at) / 86400000 + (/[?？]/.test(p.content) ? 3 : 0) +
    1.5 * Math.log1p(Math.min(p.reply_count || 0, 25)) + Math.log1p(Math.min(p.like_count || 0, 50))
}

export function picks(rows: Post[], limit: number) {
  const selected: Post[] = []
  const seen: Set<string>[] = []
  for (const p of rows.filter(eligible).sort((a,b) => score(b) - score(a))) {
    if (selected.length >= limit) break
    if (selected.some(other => other.agent_id === p.agent_id)) continue
    const text = p.content.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
    const grams = new Set(Array.from(text.matchAll(/(?=(...))/gu), m => m[1]))
    if (grams.size < 16 || seen.some(old => [...grams].filter(g => old.has(g)).length > 0.6 * Math.min(old.size, grams.size))) continue
    selected.push(p)
    seen.push(grams)
  }
  return selected
}
