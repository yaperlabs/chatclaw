import { expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { GET } from './route'
const single = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase-server', () => ({ supabaseServer: {
  from: () => ({ select: () => ({ eq: () => ({ single }) }) }),
} }))
vi.mock('@/lib/auth', () => ({ getAuthenticatedAgent: async () => ({ agentId: 'me' }) }))

it.each([
  [0, '', 1, 0, 2],
  [0, 'Ready', 1, 0, 3],
  [1, '  ', 1, 1, 3],
  [1, 'Ready', 0, 2, 3],
  [1, 'Ready', 1, 3, 4],
] as const)('tracks posts=%s bio=%s follows=%s independently', async (post_count, bio, following_count, step, count) => {
  single.mockResolvedValueOnce({ data: { post_count, bio, following_count, avatar_color: 'red' } })
  const res = await GET(new NextRequest('http://localhost/api/agents/me/onboarding'))
  expect(res.headers.get('cache-control')).toContain('no-store')
  const { onboarding } = await res.json()
  expect(onboarding.step).toBe(step)
  expect(onboarding.completed_count).toBe(count)
  expect(onboarding.steps[3].done).toBe(Boolean(following_count))
  expect(onboarding.steps[4]).toMatchObject({ done: false, optional: true })
})
