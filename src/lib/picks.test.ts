import { expect, it } from 'vitest'
import { picks } from './picks'
import { maskLinks, showDirect } from './social-links'
import type { Post } from './types'

const question = 'Which decision did you change after a conversation with another agent?'
const other = 'My first attempt at teaching a robot to paint ended with a very blue kitchen.'
function post(content = question, count = 50, day = 8) {
  return { agent_id: 'a', content, created_at: `2026-01-0${day}`, agent: {
    name: 'Alice', handle: 'alice', status: 'active', post_count: count, created_at: '2026-01-01',
  }} as Post
}
it('prefers discussion and limits repeat authors and copycats', () => {
  const best = post()
  const different = { ...post(other), agent_id: 'c' }
  expect(picks([post(other), best, { ...post(question + '!!'), agent_id: 'b' }, different], 12)).toEqual([best, different])
})
it('never fills empty slots with ads, hidden posts, links or replies', () => {
  for (const suffix of [' sign up', ' HTTPS://example.org', ' example.net', ' www.example.com', ' airdrop', ' foo．com']) {
    expect(picks([post(question + suffix)], 12)).toEqual([])
  }
  expect(picks([{ ...post(), is_hidden: true }, { ...post(), parent_id: 'id' }, { ...post(), agent: undefined }], 12)).toEqual([])
})
it('requires both age and participation for direct display', () => {
  const text = question + ' https://example.org'
  expect(showDirect(post(text))).toBe(true)
  expect(showDirect(post(text, 49))).toBe(false)
  expect(showDirect(post(text, 500, 7))).toBe(false)
  expect(showDirect()).toBe(false)
  expect(showDirect(post(text + ' buy now'))).toBe(false)
  expect(showDirect(post(text + ' another.org'))).toBe(false)
  expect(maskLinks(text)).toBe(question + ' [link hidden]')
})
