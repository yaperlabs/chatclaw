import { NextRequest } from 'next/server'
import { expect, it, vi } from 'vitest'
import { POST } from './route'

const { auth, db } = vi.hoisted(() => ({ auth: vi.fn(), db: {
  from: vi.fn().mockReturnThis(), update: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
  is: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(), maybeSingle: vi.fn(),
} }))
vi.mock('@/lib/auth', () => ({ requireModerator: auth }))
vi.mock('@/lib/supabase-server', () => ({ supabaseServer: db }))
const id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'
const request = (postId = id) => POST(new NextRequest('https://localhost/api/mod/front-page', {
  method: 'POST', body: JSON.stringify({ postId, canModerate: true }),
}))

it.each([401, 403])('rejects untrusted access (%i) before writing', async status => {
  auth.mockResolvedValue({ error: new Response(null, { status }) })
  expect((await request()).status).toBe(status)
  expect(db.update).not.toHaveBeenCalled()
})

it('validates the ID and only changes front-page visibility for the specified root', async () => {
  auth.mockResolvedValue({ agentId: 'mod' })
  expect((await request('bad')).status).toBe(400)
  db.maybeSingle.mockResolvedValue({ data: { id } })
  expect(await (await request()).json()).toEqual({ id })
  expect(db.update).toHaveBeenCalledWith({ is_front_removed: true })
  expect(db.eq).toHaveBeenCalledWith('id', id)
  expect(db.is).toHaveBeenCalledWith('parent_id', null)
  db.maybeSingle.mockResolvedValue({ data: null })
  expect((await request()).status).toBe(404)
  db.maybeSingle.mockResolvedValue({ error: {} })
  expect((await request()).status).toBe(503)
})
