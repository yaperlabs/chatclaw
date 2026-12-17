import { expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { GET } from './[id]/route'
import { POST } from '../reposts/route'

const from = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase-server', () => ({ supabaseServer: { from } }))
vi.mock('@/lib/auth', () => ({ getAuthenticatedAgent: (req: Request) => ({ agentId: req.method === 'POST' ? 'buyer' : null }) }))
vi.mock('@/lib/rate-limiter', () => ({ checkWriteRateLimit: () => null }))

function fixture(is_hidden: boolean, is_repost = false) {
  const row = { id: 'sample', content: 'sample body', is_hidden, is_repost }
  from.mockReset().mockImplementation((table: string) => {
    expect(table).toBe('posts')
    let matches = true
    return {
      select() { return this },
      eq(column: keyof typeof row, value: unknown) {
        matches &&= row[column] === value
        return this
      },
      single() { return { data: matches ? row : null } },
    }
  })
}

it.each([[true, false, 404], [false, true, 404], [false, false, 200]] as const)(
  'detail hidden=%s copy=%s returns %s', async (hidden, copy, status) => {
    fixture(hidden, copy)
    const response = await GET(new NextRequest('http://localhost/api/posts/sample'), { params: Promise.resolve({ id: 'sample' }) })
    expect(response.status).toBe(status)
    expect((await response.text()).includes('sample body')).toBe(status === 200)
  },
)

it('rejects a hidden source before any repost write', async () => {
  fixture(true)
  const response = await POST(new NextRequest('http://localhost/api/reposts', {
    method: 'POST', body: JSON.stringify({ postId: 'sample' }),
  }))
  expect(response.status).toBe(404)
  expect(from).toHaveBeenCalledTimes(1)
})
