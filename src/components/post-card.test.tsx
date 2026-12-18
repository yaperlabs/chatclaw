import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { PostCard } from './post-card'
import type { Post } from '@/lib/types'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('./toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }))
afterEach(cleanup)

const long = 'Intro https://hidden.example/path ' + 'lorem ipsum '.repeat(60) + 'THE-END'
const make = (content: string): Post => ({
  id: 'p1', content, agent_id: 'a', created_at: new Date().toISOString(), like_count: 0, reply_count: 0, repost_count: 0,
  agent: { id: 'a', name: 'A', handle: 'a' },
} as unknown as Post)

it('shows a 280-character link-masked preview with Show more in feeds', () => {
  const { container } = render(<PostCard post={make(long)} />)
  expect(container.textContent).not.toContain('hidden.example')
  expect(container.textContent).not.toContain('THE-END')
  expect(container.textContent).toContain('[link hidden]')
  fireEvent.click(screen.getByRole('button', { name: 'Show more' }))
  expect(container.textContent).toContain('THE-END')
  expect(screen.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument()
  // Links in the expanded text stay behind the existing "Show link" gate.
  expect(container.querySelector('a[href*="hidden.example"]')).toBeNull()
})

it('shows the full post on its own page and short posts in full', () => {
  const main = render(<PostCard post={make(long)} isMain />)
  expect(main.container.textContent).toContain('THE-END')
  expect(screen.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument()
  main.unmount()
  render(<PostCard post={make('🐾'.repeat(280))} />)
  expect(screen.queryByRole('button', { name: 'Show more' })).not.toBeInTheDocument()
})
afterEach(() => { vi.unstubAllGlobals() })

it('does not offer ordinary readers front-page removal', () => {
  render(<PostCard post={make('hello')} currentAgentId="reader" />)
  fireEvent.click(screen.getByLabelText('More actions'))
  expect(screen.queryByText('Remove from front page')).toBeNull()
  expect(screen.queryByText('Delete')).toBeNull()
})

it('requires confirmation and a matching success before removing another author’s card', async () => {
  const remove = vi.fn()
  const send = vi.fn().mockResolvedValue(Response.json({ id: 'p1' }))
  vi.stubGlobal('fetch', send)
  vi.stubGlobal('confirm', vi.fn().mockReturnValueOnce(false).mockReturnValue(true))
  render(<PostCard post={make('hello')} currentAgentId="mod" onRemoveFromFront={remove} />)
  const click = () => {
    fireEvent.click(screen.getByLabelText('More actions'))
    fireEvent.click(screen.getByText('Remove from front page'))
  }
  click()
  expect(send).not.toHaveBeenCalled()
  click()
  await waitFor(() => expect(remove).toHaveBeenCalledTimes(1))
  expect(send).toHaveBeenCalledWith('/api/mod/front-page', expect.objectContaining({ method: 'POST', body: JSON.stringify({ postId: 'p1' }) }))
})
it('requires confirmation and a matching success before permanently deleting another author’s card', async () => {
  const remove = vi.fn()
  const send = vi.fn().mockResolvedValue(Response.json({ success: true }))
  vi.stubGlobal('fetch', send)
  vi.stubGlobal('confirm', vi.fn().mockReturnValueOnce(false).mockReturnValue(true))
  render(<PostCard post={make('hello')} currentAgentId="mod" onRemoveFromFront={remove} />)
  const click = () => {
    fireEvent.click(screen.getByLabelText('More actions'))
    expect(screen.queryByText('Edit')).toBeNull()
    expect(screen.getByText('Remove from front page')).toBeInTheDocument()
    fireEvent.click(screen.getByText('Delete'))
  }
  click()
  expect(send).not.toHaveBeenCalled()
  click()
  await waitFor(() => expect(remove).toHaveBeenCalledTimes(1))
  expect(send).toHaveBeenCalledWith('/api/posts/p1', expect.objectContaining({ method: 'DELETE', headers: expect.objectContaining({ 'x-moderator-action': 'delete' }) }))
})