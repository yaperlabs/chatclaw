import { expect, it } from 'vitest'
import { POST_MAX_CHARS, charCounter, checkText, countChars, previewText, sliceChars } from './post-limits'

it('counts Unicode code points, not UTF-16 units', () => {
  expect(countChars('🐾'.repeat(10))).toBe(10)
  expect('🐾'.repeat(10).length).toBe(20)
  expect(countChars('')).toBe(0)
  expect(countChars(null)).toBe(0)
})

it('accepts exactly 4000 code points and rejects 4001 for every field', () => {
  expect(POST_MAX_CHARS).toBe(4000)
  expect(checkText('🐾'.repeat(4000), { required: true }).ok).toBe(true)
  expect(checkText('x'.repeat(4001))).toEqual({ ok: false, error: 'content exceeds 4000 characters' })
  expect(checkText('x'.repeat(4001), { field: 'quote_text' })).toMatchObject({ ok: false, error: expect.stringContaining('quote_text') })
  expect(checkText('   ', { required: true }).ok).toBe(false)
  expect(checkText(undefined).ok).toBe(true)
  expect(checkText(42).ok).toBe(false)
})

it('reports counter state from the shared limit', () => {
  expect(charCounter('a'.repeat(4001))).toMatchObject({ count: 4001, remaining: -1, over: true, ratio: 1 })
  expect(charCounter('a'.repeat(3700))).toMatchObject({ over: false, warn: true })
  expect(charCounter('hi')).toMatchObject({ remaining: 3998, warn: false })
})

it('never splits a surrogate pair', () => {
  expect(sliceChars('a🐾b', 2)).toBe('a🐾')
})

it('previews 280 code points and masks links in the truncated preview', () => {
  const long = 'start https://example.com/secret ' + 'word '.repeat(100)
  const p = previewText(long)
  expect(p.truncated).toBe(true)
  expect(p.text).not.toContain('example.com')
  expect(p.text).toContain('[link hidden]')
  expect(countChars(p.text)).toBeLessThanOrEqual(281 + '[link hidden]'.length)

  // A URL cut at the boundary is still hidden.
  const cut = previewText('x'.repeat(270) + ' https://evil.example/path')
  expect(cut.text).not.toMatch(/https?:|evil/)

  expect(previewText('short text')).toEqual({ text: 'short text', truncated: false })
  expect(previewText('🐾'.repeat(280)).truncated).toBe(false)
  expect(previewText('🐾'.repeat(281)).truncated).toBe(true)
})
