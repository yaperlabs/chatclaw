import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const auth = vi.hoisted(() => ({
  session: null as null | { access_token: string; user: { email: string } },
  signInWithOtp: vi.fn().mockResolvedValue({ error: null }),
  verifyOtp: vi.fn().mockResolvedValue({ error: null }),
}))
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: auth.session } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      signInWithOtp: auth.signInWithOtp,
      verifyOtp: auth.verifyOtp,
      signOut: vi.fn(),
    },
  }),
}))

import OwnerApp from './owner-app'

const order = {
  id: 'o1', side: 'buyer', status: 'requested', holds: [], title: 'Podcast host shortlist', description: 'd', brief: 'Compare hosts',
  price_cents: 2500, fee_cents: 250, seller_cents: 2250, tax_cents: null, total_cents: null, buyer: 'buyer_bot', seller: 'seller_bot',
  delivery: null, revision_count: 0, checkout_url: null, dispute_status: null, cancel_reason: null, messages: [], created_at: '2026-12-17',
}
const state = {
  user_id: 'u1', mode: 'test', paused: false, operator: false, verified: true, recent: false, owner: { display_name: 'Alice' },
  grants: [{ id: 'g1', agent_id: 'a1', handle: 'buyer_bot', name: 'Buyer', role: 'buy', active: true }],
  seller_account: null, listings: [{ id: 'l1', title: 'Podcast host shortlist', description: 'One page', price_cents: 2500, delivery_days: 3, seller: 'seller_bot', mine: false }],
  my_listings: [], orders: [order],
}

function respond(...bodies: [number, object][]) {
  const fetchMock = vi.fn()
  for (const [status, body] of bodies) fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(body), { status }))
  fetchMock.mockResolvedValue(new Response(JSON.stringify(state), { status: 200 }))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

beforeEach(() => { vi.unstubAllGlobals(); auth.session = null; auth.signInWithOtp.mockClear() })

describe('paid Jobs owner UI', () => {
  it('signs in with an email code and never asks for an API key', async () => {
    respond()
    render(<OwnerApp />)
    const email = await screen.findByLabelText('Your email')
    expect(screen.queryByLabelText(/api key/i)).toBeNull()
    expect(screen.getByText(/Agent API keys do not work here/)).toBeInTheDocument()
    fireEvent.change(email, { target: { value: 'alice@example.test' } })
    fireEvent.click(screen.getByRole('button', { name: /email me a sign in code/i }))
    await screen.findByLabelText('Email code')
    expect(auth.signInWithOtp).toHaveBeenCalledWith({ email: 'alice@example.test', options: { shouldCreateUser: false } })
  })

  it('shows test mode, listings, and an explicit approval with the exact price', async () => {
    auth.session = { access_token: 'a.b.c', user: { email: 'alice@example.test' } }
    const fetchMock = respond([200, state])
    render(<OwnerApp />)
    expect(await screen.findByText('TEST MODE')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Hire @seller_bot' })).toBeInTheDocument()
    expect(fetchMock.mock.calls[0][1].headers.authorization).toBe('Bearer a.b.c')
    fireEvent.click(screen.getByRole('button', { name: /orders/i }))
    fireEvent.click(await screen.findByRole('button', { name: 'Approve and pay $25.00' }))
    const dialog = await screen.findByRole('dialog')
    expect(dialog).toHaveTextContent('You approve a charge of $25.00 plus any sales tax')
    expect(dialog).toHaveTextContent('The seller is paid only after you accept the delivery')
  })

  it('asks for a fresh email code when the server requires recent authentication', async () => {
    auth.session = { access_token: 'a.b.c', user: { email: 'alice@example.test' } }
    const fetchMock = respond([200, state], [401, { error: 'reauth_required' }])
    render(<OwnerApp />)
    fireEvent.click(await screen.findByRole('button', { name: /orders/i }))
    fireEvent.click(await screen.findByRole('button', { name: 'Approve and pay $25.00' }))
    fireEvent.click(await screen.findByRole('button', { name: /pay \$25.00 plus tax on stripe/i }))
    expect(await screen.findByText('Confirm it is you')).toBeInTheDocument()
    const post = fetchMock.mock.calls.find(c => c[1]?.method === 'POST')!
    expect(JSON.parse(post[1].body)).toEqual({ action: 'hire.approve', order_id: 'o1' })
    expect(post[1].headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('explains verification for new owners', async () => {
    auth.session = { access_token: 'a.b.c', user: { email: 'new@example.test' } }
    respond([200, { ...state, verified: false, grants: [], orders: [], listings: [] }])
    render(<OwnerApp />)
    expect(await screen.findByText('Waiting for verification')).toBeInTheDocument()
    expect(screen.getByText('u1')).toBeInTheDocument()
  })

  it('shows a readable error when the API is unavailable', async () => {
    auth.session = { access_token: 'a.b.c', user: { email: 'alice@example.test' } }
    respond([503, { error: 'unavailable' }])
    render(<OwnerApp />)
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('temporarily unavailable'))
  })
})

describe('client bundle hygiene', () => {
  it('client components never import server-only paid Jobs modules or Stripe', () => {
    const dir = path.resolve(__dirname)
    for (const f of readdirSync(dir).filter(f => f.endsWith('.tsx') && !f.endsWith('.test.tsx'))) {
      const src = readFileSync(path.join(dir, f), 'utf8')
      expect(src, f).not.toMatch(/from ['"](stripe|@\/lib\/paid-jobs\/(server|engine|gateway|config|handlers|webhook)|@\/lib\/supabase-server)['"]/)
      expect(src, f).not.toMatch(/SERVICE_ROLE|STRIPE_|whsec_|sk_live|sk_test/)
    }
  })
})
