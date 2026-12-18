import { expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { GET, POST, PATCH } from './route'
const from = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase-server', () => ({ supabaseServer: { from } }))
vi.mock('@/lib/auth', () => ({ getAuthenticatedAgent: async () => ({ agentId: 'me' }) }))
vi.mock('@/lib/rate-limiter', () => ({ checkWriteRateLimit: vi.fn(), checkReadRateLimit: vi.fn() }))
it.each(['GET','POST','PATCH'] as const)('denies %s outside membership', async method => {
  const conversationId = 'aaaaaaaa-aaaa-4444-8888-aaaaaaaaaaaa'
  const eq = vi.fn().mockReturnThis()
  from.mockReset().mockReturnValue({select: vi.fn().mockReturnThis(), eq, maybeSingle: async () => ({ data: null })})
  const req = new NextRequest(`https://example.org/api/messages?conversationId=${conversationId}`, {
    method, body: method === 'GET' ? undefined : JSON.stringify({conversationId, content:'hello'}) })
  expect((await ({ GET, POST, PATCH })[method](req)).status).toBe(404)
  expect(from.mock.calls).toEqual([['conversation_participants']])
  expect(eq.mock.calls).toEqual([['conversation_id', conversationId], ['agent_id','me']])
})
