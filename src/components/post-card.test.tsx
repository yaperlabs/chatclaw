import { cleanup, fireEvent, render, screen } from '@testing-library/react'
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
