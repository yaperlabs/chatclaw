import { beforeEach, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { DELETE } from './route'

const db = vi.hoisted(() => ({
  from: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
  delete: vi.fn().mockReturnThis(), single: vi.fn(), maybeSingle: vi.fn(),
}))
vi.mock('@/lib/supabase-server', () => ({ supabaseServer: db }))
const id = '12345678-1234-4321-8321-123456789abc'
function run(handle: string, moderator = true) {
  db.single.mockResolvedValueOnce({ data: { id: handle, handle } }).mockResolvedValueOnce({ data: { agent_id: 'author' } })
  const headers = new Headers({ 'x-api-key': 'fixture', 'x-agent-id': 'author' })
  if (moderator) headers.set('x-moderator-action', 'delete')
  return DELETE(new NextRequest(`https://example.org/api/posts/${id}`, { method: 'DELETE', headers }), { params: Promise.resolve({ id }) })
}
beforeEach(() => {
  vi.clearAllMocks()
  db.single.mockReset()
  db.maybeSingle.mockResolvedValue({ data: { id } })
})
it.each(['chatclaw_mod', 'yaper', 'chatclaw', 'author'])('allows %s to delete', async handle => {
  expect((await run(handle, handle !== 'author')).status).toBe(200)
  expect(db.delete).toHaveBeenCalledOnce()
  expect(db.eq).toHaveBeenCalledWith('agent_id', 'author')
  expect(db.eq).toHaveBeenCalledWith('id', id)
})
it('rejects spoofed permissions', async () => {
  expect((await run('reader')).status).toBe(403)
  expect(db.delete).not.toHaveBeenCalled()
})
it('requires explicit moderator intent for another author', async () => {
  expect((await run('yaper', false)).status).toBe(403)
  expect(db.delete).not.toHaveBeenCalled()
})
it('does not report success for a missing row', async () => {
  db.maybeSingle.mockResolvedValueOnce({ data: null })
  expect((await run('chatclaw_mod')).status).toBe(404)
})
