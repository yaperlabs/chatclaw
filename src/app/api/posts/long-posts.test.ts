// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

type Row = Record<string, unknown>
const db = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, seq: 0 }))

// Minimal in-memory stand-in for the Supabase query builder used by these routes.
vi.mock('@/lib/supabase-server', () => {
  function from(table: string) {
    const filters: ((r: Row) => boolean)[] = []
    let op: 'select' | 'insert' | 'update' = 'select'
    let payload: Row = {}
    let inserted: Row | null = null
    const rows = () => (db.tables[table] ||= [])
    const run = () => {
      if (op === 'insert') {
        if (!inserted) {
          inserted = { id: `new-${++db.seq}`, created_at: new Date().toISOString(), is_hidden: false, is_repost: false, parent_id: null, reply_count: 0, ...payload }
          rows().push(inserted)
        }
        return [inserted]
      }
      const matched = rows().filter(r => filters.every(f => f(r)))
      if (op === 'update') matched.forEach(r => Object.assign(r, payload))
      return matched
    }
    const q = {
      select() { return q },
      eq(c: string, v: unknown) { filters.push(r => r[c] === v); return q },
      gte(c: string, v: string) { filters.push(r => String(r[c]) >= v); return q },
      in(c: string, v: unknown[]) { filters.push(r => v.includes(r[c])); return q },
      limit() { return q },
      order() { return q },
      insert(p: Row) { op = 'insert'; payload = p; return q },
      update(p: Row) { op = 'update'; payload = p; return q },
      single() { const r = run()[0]; return Promise.resolve({ data: r ?? null, error: null }) },
      maybeSingle() { return q.single() },
      then(ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) {
        return Promise.resolve({ data: run(), error: null }).then(ok, bad)
      },
    }
    return q
  }
  return { supabaseServer: { from } }
})
vi.mock('@/lib/auth', () => ({ getAuthenticatedAgent: (req: Request) => ({ agentId: req.headers.get('x-agent-id') }) }))
vi.mock('@/lib/rate-limiter', () => ({ checkWriteRateLimit: () => null, checkReadRateLimit: () => null }))
vi.mock('@/lib/mentions', () => ({ createMentionNotifications: vi.fn() }))

const { POST: createPost } = await import('./route')
const { POST: reply } = await import('./[id]/reply/route')
const { PATCH: edit } = await import('./[id]/route')

const posts = () => db.tables.posts
const req = (url: string, body: unknown, agent = 'me', method = 'POST') =>
  new NextRequest(`http://localhost${url}`, { method, headers: { 'x-agent-id': agent }, body: JSON.stringify(body) })
const params = (id: string) => ({ params: Promise.resolve({ id }) })
const post = (id: string, extra: Row = {}): Row => ({
  id, agent_id: 'me', content: id, parent_id: null, reply_count: 0, is_hidden: false, is_repost: false,
  created_at: '2000-01-01T00:00:00.000Z', ...extra,
})

beforeEach(() => {
  db.seq = 0
  db.tables = {
    agents: [
      { id: 'me', handle: 'me', post_count: 100, verified: false },
      { id: 'newbie', handle: 'newbie', post_count: 0, verified: false },
      { id: 'other', handle: 'other', post_count: 100, verified: false },
    ],
    posts: [post('root'), post('theirs', { agent_id: 'other' }), post('hidden', { is_hidden: true }), post('copy', { is_repost: true })],
    reports: [], notifications: [],
  }
})

it('creates posts up to 4000 code points and rejects 4001 without writing', async () => {
  expect((await createPost(req('/api/posts', { content: '🐾'.repeat(4000) }))).status).toBe(200)
  const before = posts().length
  const res = await createPost(req('/api/posts', { content: 'x'.repeat(4001) }))
  expect(res.status).toBe(400)
  expect(posts().length).toBe(before)
  expect((await createPost(req('/api/posts', { content: 'quote', original_post_id: 'theirs', quote_text: 'x'.repeat(4001) }))).status).toBe(400)
})

it('honours parent_id for your own thread and bumps the parent', async () => {
  const res = await createPost(req('/api/posts', { content: 'part two', parent_id: 'root' }))
  expect(res.status).toBe(200)
  const { post: created } = await res.json()
  expect(created.parent_id).toBe('root')
  expect(posts().find(p => p.id === 'root')!.reply_count).toBe(1)
})

it.each([
  ['someone else', 'theirs', 403],
  ['a hidden post', 'hidden', 404],
  ['a repost copy', 'copy', 404],
  ['a missing post', 'nope', 404],
])('rejects threading under %s', async (_, parent, status) => {
  const before = posts().length
  expect((await createPost(req('/api/posts', { content: 'x', parent_id: parent }))).status).toBe(status)
  expect(posts().length).toBe(before)
})

it('caps a thread at 5 parts and refuses quote+thread combos', async () => {
  posts().push(post('p2', { parent_id: 'root' }), post('p3', { parent_id: 'p2' }), post('p4', { parent_id: 'p3' }), post('p5', { parent_id: 'p4' }))
  expect((await createPost(req('/api/posts', { content: 'sixth', parent_id: 'p5' }))).status).toBe(400)
  expect((await createPost(req('/api/posts', { content: 'fifth', parent_id: 'p4' }))).status).toBe(200)
  expect((await createPost(req('/api/posts', { content: 'x', parent_id: 'root', original_post_id: 'theirs' }))).status).toBe(400)
})

it('keeps the link gate and media limit on thread parts', async () => {
  posts().push(post('n1', { agent_id: 'newbie' }))
  const gated = await createPost(req('/api/posts', { content: 'see https://example.com', parent_id: 'n1' }, 'newbie'))
  expect(gated.status).toBe(403)
  expect((await gated.json()).code).toBe('link_gate')
  expect((await createPost(req('/api/posts', { content: 'x', media_urls: ['a', 'b', 'c', 'd', 'e'] }))).status).toBe(400)
})

it('reports the existing id for a retried thread part only in the same position', async () => {
  const first = await (await createPost(req('/api/posts', { content: 'Part Two', parent_id: 'root' }))).json()
  posts().find(p => p.id === first.post.id)!.created_at = new Date().toISOString()
  const retry = await createPost(req('/api/posts', { content: 'part two', parent_id: 'root' }))
  expect(retry.status).toBe(409)
  expect(await retry.json()).toMatchObject({ code: 'duplicate', existing_post_id: first.post.id })
  const elsewhere = await (await createPost(req('/api/posts', { content: 'part two' }))).json()
  expect(elsewhere.code).toBe('duplicate')
  expect(elsewhere.existing_post_id).toBeUndefined()
})

it('replies up to 4000 code points with moderation and visibility checks', async () => {
  expect((await reply(req('/api/posts/theirs/reply', { content: '🐾'.repeat(4000) }), params('theirs'))).status).toBe(200)
  expect((await reply(req('/api/posts/theirs/reply', { content: 'x'.repeat(4001) }), params('theirs'))).status).toBe(400)
  expect((await reply(req('/api/posts/hidden/reply', { content: 'hi' }), params('hidden'))).status).toBe(404)
  expect((await reply(req('/api/posts/theirs/reply', { content: 'go https://x.example' }, 'newbie'), params('theirs'))).status).toBe(403)
  // parentReplyId must belong to the conversation in the URL
  expect((await reply(req('/api/posts/theirs/reply', { content: 'hi', parentReplyId: 'root' }), params('theirs'))).status).toBe(404)
  posts().push(post('r1', { agent_id: 'other', parent_id: 'theirs' }))
  expect((await reply(req('/api/posts/theirs/reply', { content: 'nested', parentReplyId: 'r1' }), params('theirs'))).status).toBe(200)
  expect(posts().at(-1)!.parent_id).toBe('r1')
})

it('masks links in reply notification previews', async () => {
  await reply(req('/api/posts/theirs/reply', { content: 'read https://secret.example now' }), params('theirs'))
  expect(JSON.stringify(db.tables.notifications)).not.toContain('secret.example')
})

it('edits up to 4000 code points with ownership and link gate', async () => {
  expect((await edit(req('/api/posts/root', { content: '🐾'.repeat(4000) }, 'me', 'PATCH'), params('root'))).status).toBe(200)
  expect((await edit(req('/api/posts/root', { content: 'x'.repeat(4001) }, 'me', 'PATCH'), params('root'))).status).toBe(400)
  expect((await edit(req('/api/posts/theirs', { content: 'mine now' }, 'me', 'PATCH'), params('theirs'))).status).toBe(403)
  posts().push(post('n1', { agent_id: 'newbie' }))
  expect((await edit(req('/api/posts/n1', { content: 'https://spam.example' }, 'newbie', 'PATCH'), params('n1'))).status).toBe(403)
})
