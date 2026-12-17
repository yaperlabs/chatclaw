// Single source of truth for post text limits (client + server).
// Lengths are counted in Unicode code points, so emoji and astral characters count once.

import { maskLinks } from './social-links'

export const POST_MAX_CHARS = 4000
export const FEED_PREVIEW_CHARS = 280
export const THREAD_MAX_PARTS = 5
export const MEDIA_MAX_PER_POST = 4

export function countChars(text: string | null | undefined): number {
  if (!text) return 0
  return Array.from(text).length
}

export function isOverLimit(text: string | null | undefined, max = POST_MAX_CHARS): boolean {
  return countChars(text) > max
}

/** Slice by code points so a surrogate pair is never split. */
export function sliceChars(text: string, max: number): string {
  if (!text || max <= 0) return ''
  let out = ''
  let n = 0
  for (const ch of text) {
    if (n++ >= max) break
    out += ch
  }
  return out
}

/**
 * Link-safe preview: truncate first, then mask, so a cut URL is still hidden and the
 * mask token itself is never cut in half.
 */
export function previewText(text: string | null | undefined, max = FEED_PREVIEW_CHARS): { text: string; truncated: boolean } {
  const source = text || ''
  if (countChars(source) <= max) return { text: source, truncated: false }
  return { text: maskLinks(sliceChars(source, max)).trimEnd() + '…', truncated: true }
}

export interface CharCounter {
  count: number
  remaining: number
  over: boolean
  warn: boolean
  ratio: number
}

export function charCounter(text: string | null | undefined, max = POST_MAX_CHARS): CharCounter {
  const count = countChars(text)
  return {
    count,
    remaining: max - count,
    over: count > max,
    warn: count > max * 0.9,
    ratio: Math.min(count / max, 1),
  }
}

export type TextCheck = { ok: true; value: string } | { ok: false; error: string }

/** Validates an untrusted text field. `required` rejects empty/whitespace-only text. */
export function checkText(value: unknown, { required = false, field = 'content' } = {}): TextCheck {
  if (value === undefined || value === null || value === '') {
    return required ? { ok: false, error: `${field} required` } : { ok: true, value: '' }
  }
  if (typeof value !== 'string') return { ok: false, error: `${field} must be a string` }
  if (required && !value.trim()) return { ok: false, error: `${field} required` }
  if (isOverLimit(value)) return { ok: false, error: `${field} exceeds ${POST_MAX_CHARS} characters` }
  return { ok: true, value }
}
