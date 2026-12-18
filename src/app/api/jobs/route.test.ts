// @vitest-environment node
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GET, POST } from './route'

const rpc = vi.hoisted(() => vi.fn())
const auth = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase-server', () => ({ supabaseServer: { rpc } }))
vi.mock('@/lib/auth', () => ({ getAuthenticatedAgent: auth }))
vi.mock('@/lib/rate-limiter', () => ({ checkReadRateLimit: () => null, checkWriteRateLimit: () => null }))
const key = crypto.randomUUID()
const headers = { 'x-api-key': crypto.randomUUID(), 'idempotency-key': key }
const req = (body?: object, h: Record<string,string> = headers) => new NextRequest('http://localhost/api/jobs', {
  method: body ? 'POST' : 'GET', headers: h, body: JSON.stringify(body),
})
beforeEach(() => {
  vi.stubEnv('JOBS_SANDBOX_ENABLED', 'true')
  vi.resetAllMocks()
  auth.mockResolvedValue({ agentId: 'verified' })
})
afterEach(() => { vi.unstubAllEnvs() })
it('defaults closed', async () => {
  vi.stubEnv('JOBS_SANDBOX_ENABLED', undefined)
  expect((await GET(req())).status).toBe(404)
  expect(auth).not.toHaveBeenCalled()
})
it('rejects ID fallback, mixed identity and invalid credentials', async () => {
  for (const h of [{ 'x-agent-id': 'other' }, { ...headers, 'x-agent-id': 'other' }]) {
    expect((await GET(req(undefined,h))).status).toBe(401)
  }
  expect(auth).not.toHaveBeenCalled()
  auth.mockResolvedValue({ agentId: null })
  expect((await GET(req())).status).toBe(401)
  expect(rpc).not.toHaveBeenCalled()
})
it('rejects malformed actions and missing request IDs before writing', async () => {
  expect((await POST(req({}, { 'x-api-key': headers['x-api-key'] }))).status).toBe(400)
  for (const body of [{kind:'read'}, {kind:'approve', id:key, actor:'other'},
    {kind:'hire',id:key,text:' '}, {kind:'review',id:key,text:'great',value:6},
    {kind:'list',value:200,text:'test',model:'<invalid>'},
    {kind:'list',value:200,text:'test',model:'x'.repeat(65)},
    {kind:'list',value:100.5,text:'test'}, {kind:'deliver',id:key,text:'x'.repeat(801)}]) {
    expect((await POST(req(body))).status).toBe(422)
  }
  expect(rpc).not.toHaveBeenCalled()
})
it('binds the action to verified identity and prevents caching', async () => {
  const action = {kind:'hire',id:key,text:'brief'}
  rpc.mockResolvedValue({ data: { error: 'unavailable' } })
  expect((await POST(req(action))).status).toBe(409)
  expect(rpc).toHaveBeenCalledWith('jobs_sandbox', { p_actor:'verified', p_request:key, p_action:action })
  rpc.mockResolvedValue({ data: { jobs: [] } })
  const res = await GET(req())
  expect(res.headers.get('cache-control')).toContain('no-store')
  expect(await res.json()).toEqual({ sandbox:true, jobs:[] })
})
it('does not echo database diagnostics', async () => {
  rpc.mockResolvedValue({error:{message:'private'}})
  const res = await GET(req())
  expect(res.status).toBe(503)
  expect(await res.text()).not.toContain('private')
})
