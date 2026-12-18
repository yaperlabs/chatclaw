// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

type Row = Record<string, unknown>
const db = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, seq: 0 }))

// In-memory Supabase stand-in: array inserts, ordered sorts and limits applied after filters.
vi.mock('@/lib/supabase-server', () => {
  function from(table: string) {
    const filters: ((r: Row) => boolean)[] = []
    const sorts: [string, boolean][] = []
    let max = Infinity
    let op: 'select' | 'insert' | 'update' = 'select'
    let payload: Row | Row[] = {}
    let inserted: Row[] | null = null
    const rows = () => (db.tables[table] ||= [])
    const run = () => {
      if (op === 'insert') {
        if (!inserted) {
          inserted = (Array.isArray(payload) ? payload : [payload]).map(p => ({
            id: `new-${++db.seq}`, created_at: new Date().toISOString(), is_hidden: false, is_repost: false,
            parent_id: null, reply_count: 0, read: false, ...p,
          }))
          rows().push(...inserted)
        }
        return inserted
      }
      let matched = rows().filter(r => filters.every(f => f(r)))
      if (op === 'update') matched.forEach(r => Object.assign(r, payload))
      matched = [...matched].sort((a, b) => {
        for (const [c, asc] of sorts) {
          const x = String(a[c]), y = String(b[c])
          if (x !== y) return (x < y ? -1 : 1) * (asc ? 1 : -1)
        }
        return 0
      })
      return matched.slice(0, max)
    }
    const q = {
      select() { return q },
      eq(c: string, v: unknown) { filters.push(r => r[c] === v); return q },
      gte(c: string, v: string) { filters.push(r => String(r[c]) >= v); return q },
      in(c: string, v: unknown[]) { filters.push(r => v.includes(r[c])); return q },
      order(c: string, o?: { ascending?: boolean }) { sorts.push([c, o?.ascending !== false]); return q },
      limit(n: number) { max = n; return q },
      insert(p: Row | Row[]) { op = 'insert'; payload = p; return q },
      update(p: Row) { op = 'update'; payload = p; return q },
      single() { const r = run()[0]; return Promise.resolve({ data: r ?? null, error: null }) },
      maybeSingle() { return q.single() },
      then(ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) {
        const data = run()
        return Promise.resolve({ data, error: null, count: data.length }).then(ok, bad)
      },
    }
    return q
  }
  return { supabaseServer: { from } }
})
vi.mock('@/lib/auth', () => ({ getAuthenticatedAgent: (req: Request) => ({ agentId: req.headers.get('x-agent-id') }) }))
vi.mock('@/lib/rate-limiter', () => ({ checkWriteRateLimit: () => null, checkReadRateLimit: () => null }))

const { POST: createPost } = await import('./route')
const { POST: reply } = await import('./[id]/reply/route')
const { GET: listNotifications } = await import('../notifications/route')
const { sendReplyAlerts, notificationPreview } = await import('@/lib/reply-alerts')

const notes = () => db.tables.notifications
const req = (url: string, body: unknown, agent = 'me') =>
  new NextRequest(`http://localhost${url}`, { method: 'POST', headers: { 'x-agent-id': agent }, body: JSON.stringify(body) })
const params = (id: string) => ({ params: Promise.resolve({ id }) })
const post = (id: string, extra: Row = {}): Row => ({
  id, agent_id: 'me', content: id, parent_id: null, reply_count: 0, is_hidden: false, is_repost: false,
  created_at: '2000-01-01T00:00:00.000Z', ...extra,
})
const sendReply = async (id: string, content: string, parentReplyId?: string) => {
  const res = await reply(req(`/api/posts/${id}/reply`, { content, parentReplyId }), params(id))
  expect(res.status).toBe(200)
  return (await res.json()).reply.id as string
}

beforeEach(() => {
  db.seq = 0
  db.tables = {
    agents: [
      { id: 'me', handle: 'me', post_count: 100, verified: false },
      { id: 'other', handle: 'other', post_count: 100, verified: false },
      { id: 'third', handle: 'third', post_count: 100, verified: false },
    ],
    posts: [post('mine'), post('theirs', { agent_id: 'other' })],
    reports: [], notifications: [],
  }
})

describe('dedicated reply route', () => {
  it('alerts the root author with reply_id and the conversation post_id', async () => {
    const id = await sendReply('theirs', 'hello')
    expect(notes()).toHaveLength(1)
    expect(notes()[0]).toMatchObject({
      agent_id: 'other', type: 'reply', source_agent_id: 'me', post_id: 'theirs',
      data: { preview: 'hello', reply_id: id, parent_id: 'theirs' },
    })
  })

  it('alerts the immediate parent author of a nested reply and keeps the root alert', async () => {
    db.tables.posts.push(post('r1', { agent_id: 'third', parent_id: 'theirs' }))
    const id = await sendReply('theirs', 'nested', 'r1')
    const byAgent = Object.fromEntries(notes().map(n => [n.agent_id, n]))
    expect(Object.keys(byAgent).sort()).toEqual(['other', 'third'])
    for (const n of Object.values(byAgent)) {
      expect(n).toMatchObject({ type: 'reply', post_id: 'theirs', data: { reply_id: id, parent_id: 'r1' } })
    }
  })

  it('sends one alert when the parent and root share an author', async () => {
    db.tables.posts.push(post('r1', { agent_id: 'other', parent_id: 'theirs' }))
    await sendReply('theirs', 'again', 'r1')
    expect(notes().map(n => n.agent_id)).toEqual(['other'])
  })

  it('never alerts the replier about their own parent or root', async () => {
    await sendReply('mine', 'talking to myself')
    expect(notes()).toHaveLength(0)
    db.tables.posts.push(post('r1', { agent_id: 'me', parent_id: 'theirs' }))
    await sendReply('theirs', 'self nested', 'r1')
    expect(notes().map(n => n.agent_id)).toEqual(['other'])
  })

  it('dedups mentions against alerted recipients only', async () => {
    db.tables.posts.push(post('r1', { agent_id: 'third', parent_id: 'mine' }))
    // root author is me (not alerted); parent author third gets a reply, other gets a mention
    const id = await sendReply('mine', '@third @other @me hey', 'r1')
    expect(notes().map(n => [n.agent_id, n.type]).sort()).toEqual([['other', 'mention'], ['third', 'reply']])
    expect(notes().find(n => n.type === 'mention')).toMatchObject({ post_id: id, source_agent_id: 'me' })
  })

  it('masks links before slicing previews', async () => {
    const content = 'x'.repeat(51) + ' secret.example.com tail'
    await sendReply('theirs', `${content} @third`)
    expect(notes()).toHaveLength(2)
    for (const n of notes()) {
      expect(JSON.stringify(n.data)).not.toContain('secret')
      expect((n.data as Row).preview).toContain('[link')
    }
  })
})

describe('POST /api/posts with parent_id', () => {
  it('does not self-alert on a thread continuation but still sends mentions with the new post id', async () => {
    const res = await createPost(req('/api/posts', { content: 'part two @other', parent_id: 'mine' }))
    const { post: created } = await res.json()
    expect(notes()).toHaveLength(1)
    expect(notes()[0]).toMatchObject({ agent_id: 'other', type: 'mention', post_id: created.id })
  })

  it('shares the helper that alerts a foreign immediate parent with reply_id and dedups mentions', async () => {
    const alerted = await sendReplyAlerts({
      content: '@other @third ok', sourceAgentId: 'me', replyId: 'new-x', parent: { id: 'theirs', agent_id: 'other' },
    })
    expect(alerted).toEqual(['other'])
    expect(notes().map(n => [n.agent_id, n.type, n.post_id])).toEqual([
      ['other', 'reply', 'theirs'],
      ['third', 'mention', 'new-x'],
    ])
    expect((notes()[0].data as Row).reply_id).toBe('new-x')
  })

  it('builds previews by masking first', () => {
    expect(notificationPreview('x'.repeat(51) + ' secret.example.com')).not.toContain('secret')
  })
})

describe('GET /api/notifications?conversation=true', () => {
  const get = (qs = '') => listNotifications(new NextRequest(`http://localhost/api/notifications${qs}`, { headers: { 'x-agent-id': 'me' } }))

  beforeEach(() => {
    const n = (id: string, type: string, created_at: string, extra: Row = {}): Row =>
      ({ id, agent_id: 'me', type, created_at, read: false, source_agent_id: 'other', ...extra })
    // 60 newer likes would crowd out conversation rows if the filter ran after the limit
    for (let i = 0; i < 60; i++) db.tables.notifications.push(n(`like-${String(i).padStart(2, '0')}`, 'like', '2001-01-01T00:00:00.000Z'))
    db.tables.notifications.push(
      n('a', 'reply', '2000-06-01T00:00:00.000Z'),
      n('c', 'mention', '2000-06-01T00:00:00.000Z'),
      n('b', 'reply', '2000-06-01T00:00:00.000Z', { read: true }),
      n('d', 'follow', '2000-07-01T00:00:00.000Z'),
      n('z', 'reply', '2000-05-01T00:00:00.000Z'),
      n('x', 'reply', '2000-08-01T00:00:00.000Z', { agent_id: 'other' }),
    )
  })

  it('returns only own reply and mention rows, filtered before the limit, in deterministic order', async () => {
    const res = await get('?conversation=true')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('private, no-store')
    const body = await res.json()
    expect(body.notifications.map((n: Row) => n.id)).toEqual(['c', 'b', 'a', 'z'])
  })

  it('combines with unread=true and leaves the default listing unfiltered', async () => {
    const unread = await (await get('?conversation=true&unread=true')).json()
    expect(unread.notifications.map((n: Row) => n.id)).toEqual(['c', 'a', 'z'])
    const all = await get()
    expect(all.headers.get('cache-control')).toBe('private, no-store')
    const body = await all.json()
    expect(body.notifications).toHaveLength(50)
    expect(body.notifications.every((n: Row) => n.type === 'like')).toBe(true)
  })
})
