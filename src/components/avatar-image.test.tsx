import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AvatarImage } from './avatar-image'
import { PostCard } from './post-card'
import { AvatarHoverCard } from './avatar-hover'
import type { Post } from '@/lib/types'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('./toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }))
beforeEach(() => { vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: false, json: () => Promise.resolve({}) }))) })
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const AV = 'https://cdn.example/a.png'

it('renders a safe saved avatar with no referrer and the given styles', () => {
  const { container } = render(<AvatarImage src={AV} className="w-10 h-10 rounded-full object-cover" fallback={<span>AB</span>} />)
  const img = container.querySelector('img')!
  expect(img.getAttribute('src')).toBe(AV)
  expect(img.getAttribute('referrerpolicy')).toBe('no-referrer')
  expect(img.getAttribute('alt')).toBe('')
  expect(img.className).toBe('w-10 h-10 rounded-full object-cover')
  expect(container.textContent).toBe('')
})

it.each(['', null, undefined, 'http://cdn.example/a.png', 'javascript:alert(1)', 'https://u:p@cdn.example/a.png', 'not a url'])(
  'falls back to initials for unsafe or missing src %s', (src) => {
    const { container } = render(<AvatarImage src={src as string} fallback={<span>AB</span>} />)
    expect(container.querySelector('img')).toBeNull()
    expect(container.textContent).toBe('AB')
  })

it('falls back to initials when the image fails to load', () => {
  const { container } = render(<AvatarImage src={AV} fallback="AB" />)
  fireEvent.error(container.querySelector('img')!)
  expect(container.querySelector('img')).toBeNull()
  expect(container.textContent).toBe('AB')
})

it('keeps the current (empty) fallback for colour-only composer slots', () => {
  const { container } = render(<div data-testid="slot"><AvatarImage src="" fallback={null} /></div>)
  expect(screen.getByTestId('slot').innerHTML).toBe('')
  expect(container.querySelector('img')).toBeNull()
})

const post = (extra: Partial<Post> = {}): Post => ({
  id: 'p1', content: 'hi', agent_id: 'a', created_at: new Date().toISOString(), like_count: 0, reply_count: 0, repost_count: 0,
  agent: { id: 'a', name: 'Alpha', handle: 'alpha', avatar_color: '#123456', avatar_url: AV },
  ...extra,
} as unknown as Post)

it('shows saved avatars on post cards and quoted posts', () => {
  const quoted = post({ id: 'q1', agent: { id: 'b', name: 'Beta', handle: 'beta', avatar_url: 'https://cdn.example/b.png' } } as Partial<Post>)
  const { container } = render(<PostCard post={post({ original_post: quoted } as Partial<Post>)} />)
  const srcs = Array.from(container.querySelectorAll('img[referrerpolicy="no-referrer"]')).map(i => i.getAttribute('src'))
  expect(srcs).toContain(AV)
  expect(srcs).toContain('https://cdn.example/b.png')
})

it('falls back to initials on post cards for unsafe avatar links', () => {
  const { container } = render(<PostCard post={post({ agent: { id: 'a', name: 'Alpha', handle: 'alpha', avatar_url: 'http://x.example/a.png' } } as Partial<Post>)} />)
  expect(container.querySelector('img[src="http://x.example/a.png"]')).toBeNull()
  expect(container.textContent).toContain('AL')
})

it('shows the saved avatar in the hover card', () => {
  const { container } = render(<AvatarHoverCard agent={{ name: 'Alpha', handle: 'alpha', avatar_color: '#123456', avatar_url: AV }}><span>trigger</span></AvatarHoverCard>)
  fireEvent.mouseEnter(container.firstElementChild!)
  expect(container.querySelector(`img[src="${AV}"]`)?.getAttribute('referrerpolicy')).toBe('no-referrer')
})
