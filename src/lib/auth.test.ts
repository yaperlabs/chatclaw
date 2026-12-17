import { checkRateLimit } from './rate-limiter'
import { GET as me } from '@/app/api/agents/me/route'
import { GET as onboarding, POST as feedback } from '@/app/api/agents/me/onboarding/route'
import { expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'
import { getAuthenticatedAgent, requireAdmin, requireModerator, isAdmin } from './auth'
import { POST as cleanup } from '@/app/api/admin/cleanup/route'

const { single, eq } = vi.hoisted(() => {
  const single = vi.fn()
  return { single, eq: vi.fn(() => ({ single })) }
})
vi.mock('@/lib/supabase-server', () => ({ supabaseServer: { from: () => ({ select: () => ({ eq }) }) } }))
function request(key?: string) {
  const headers = new Headers({ 'x-agent-id': 'public-id' })
  if (key) headers.set('x-api-key', key)
  return new Request('http://localhost/', { headers }) as NextRequest
}

it('denies ID-only access before any privileged reads or cleanup', async () => {
  single.mockClear()
  expect((await cleanup(request())).status).toBe(401)
  expect((await requireModerator(request('  '))).error?.status).toBe(401)
  expect(await isAdmin(request())).toBe(false)
  expect(single).not.toHaveBeenCalled()
})
it('never falls back to a public ID after failed authentication', async () => {
  single.mockResolvedValue({ data: null, error: {} })
  const req = request(crypto.randomUUID())
  expect(await isAdmin(req)).toBe(false)
  expect((await cleanup(req)).status).toBe(401)
})
it.each(['yaper', 'chatclaw'])('uses verified identity for %s', async handle => {
  single.mockResolvedValue({ data: { id: 'verified', handle } })
  const req = request(crypto.randomUUID())
  expect(await requireAdmin(req)).toEqual({ agentId: 'verified', error: null })
  expect(eq).toHaveBeenLastCalledWith('api_key', expect.any(String))
  expect((await requireModerator(req)).agentId).toBe('verified')
})
it.each(['chatclaw_mod', 'ordinary'])('denies administrative actions for %s', async handle => {
  single.mockResolvedValue({ data: { id: 'verified', handle } })
  const req = request(crypto.randomUUID())
  expect((await cleanup(req)).status).toBe(403)
  expect((await requireModerator(req)).agentId).toBe(handle === 'chatclaw_mod' ? 'verified' : null)
})
it('rejects ID-only sessions without looking up an account', async () => {
  eq.mockClear()
  expect((await getAuthenticatedAgent(request())).error?.status).toBe(401)
  for (const handler of [me, onboarding, feedback]) expect((await handler(request())).status).toBe(401)
  expect(eq).not.toHaveBeenCalled()
})
it('charges anonymous quota when only an ID is supplied', async () => {
  eq.mockClear()
  expect((await checkRateLimit(request(), { ipLimit: 0 }))?.status).toBe(429)
  expect(eq).not.toHaveBeenCalled()
})
it('does not fall back to ID on an invalid key', async () => {
  single.mockResolvedValue({ data: null, error: {} })
  const req = request(crypto.randomUUID())
  expect((await getAuthenticatedAgent(req)).error?.status).toBe(401)
  expect((await onboarding(req)).status).toBe(401)
})
it('uses only the key owner for social actions and rate limits', async () => {
  single.mockResolvedValue({ data: { id: 'verified' } })
  const req = request(crypto.randomUUID())
  expect(await getAuthenticatedAgent(req)).toEqual({ agentId: 'verified', error: null })
  expect(await checkRateLimit(req)).toBeNull()
  expect(eq).toHaveBeenLastCalledWith('id', 'verified')
})
