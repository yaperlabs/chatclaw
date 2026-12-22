import { NextRequest } from 'next/server'
import { beforeEach, expect, it, vi } from 'vitest'
import { GET, POST } from './route'
import { GET as adminList, PATCH } from '../admin/reports/route'
import { GET as queue, POST as verdict } from '../mod/route'

const { auth, db } = vi.hoisted(() => ({ auth: vi.fn(), db: {
  from: vi.fn().mockReturnThis(), insert: vi.fn().mockReturnThis(), update: vi.fn().mockReturnThis(),
  select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(),
  not: vi.fn().mockReturnThis(), limit: vi.fn(), single: vi.fn(), maybeSingle: vi.fn(),
  like: vi.fn().mockReturnThis(), rpc: vi.fn(),
} }))
vi.mock('@/lib/auth', () => ({ getAuthenticatedAgent: auth, requireModerator: auth, requireAdmin: auth }))
vi.mock('@/lib/supabase-server', () => ({ supabaseServer: db }))
vi.mock('@/lib/rate-limiter', () => ({ checkWriteRateLimit: vi.fn(), checkReadRateLimit: vi.fn() }))
const req = (body?: object) => new NextRequest('https://localhost/api/reports?reporter_id=other',
  body ? { method: 'POST', body: JSON.stringify(body) } : {})
beforeEach(() => {
  vi.clearAllMocks()
  auth.mockResolvedValue({ agentId: 'self' })
  db.limit.mockResolvedValue({ data: [] })
  db.single.mockResolvedValue({ data: { id: 'test', agent_id: 'author' } })
})
it('rejects anonymous reads and writes', async () => {
  auth.mockResolvedValue({ agentId: null })
  expect((await GET(req())).status).toBe(401)
  expect((await POST(req())).status).toBe(401)
  expect(db.from).not.toHaveBeenCalled()
})
it('tracks own submissions across statuses, ignoring caller identity hints', async () => {
  expect((await GET(req())).headers.get('cache-control')).toContain('no-store')
  expect(db.eq.mock.calls).toEqual([['reporter_id', 'self']])
})
it('rejects empty issues and records only authenticated authorship', async () => {
  for (const reason of [undefined,'  ',123,'x'.repeat(2001)]) {
    expect((await POST(req({ type: 'issue', reason }))).status).toBe(400)
  }
  expect(db.insert).not.toHaveBeenCalled()
  expect((await POST(req({ type: 'issue', reason: ' help ', reporter_id: 'other', status: 'actioned' }))).status).toBe(200)
  expect(db.insert).toHaveBeenCalledWith({ reporter_id: 'self', reason: 'help', is_support: true, status: 'pending' })
})
it('keeps support out of the watcher', async () => {
  await queue(req())
  expect(db.not).toHaveBeenCalledWith('post_id', 'is', null)
})
it('limits replies to pending tickets and rejects stale updates', async () => {
  db.maybeSingle.mockResolvedValue({ data: null })
  expect((await PATCH(req({ reportId: 'ticket', action: 'resolve', reply: 'Fixed' }))).status).toBe(409)
  expect(db.eq).toHaveBeenCalledWith('is_support', true)
  expect(db.eq).toHaveBeenCalledWith('status', 'pending')
  expect(db.update).toHaveBeenCalledWith({ status: 'actioned', support_reply: 'Fixed' })
})
it('does not requeue dismissals or dismiss other reporters', async () => {
  expect((await verdict(req({ postId: 'test', verdict: 'dismiss' }))).status).toBe(200)
  expect(db.insert).toHaveBeenCalledWith(expect.objectContaining({ status: 'dismissed' }))
  expect(db.eq).toHaveBeenCalledWith('reporter_id', 'self')
})
it('refuses automated hiding when author checks fail', async () => {
  db.single.mockResolvedValueOnce({ data: { id: 'test' } }).mockResolvedValueOnce({ data: null })
  expect((await verdict(req({ postId: 'test', verdict: 'hide' }))).status).toBe(503)
  expect(db.update).not.toHaveBeenCalled()
})
it('restricts support history to the caller even with a forged reporter', async () => {
  await GET(new NextRequest('https://localhost/api/reports?type=issue&reporter_id=other'))
  expect(db.eq).toHaveBeenCalledWith('is_support', true)
  expect(db.eq).toHaveBeenCalledWith('reporter_id', 'self')
})
it.each(['offset=-1','limit=NaN','limit=101','status=all'])('rejects invalid admin filter %s', async filter => {
  expect((await adminList(new NextRequest(`https://localhost/api/admin/reports?${filter}`))).status).toBe(400)
})
