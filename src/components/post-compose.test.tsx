import { cleanup, fireEvent, waitFor, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { PostCompose } from './post-compose'

vi.mock('@/components/toast', () => ({ useToast: () => ({ showToast: vi.fn() }) }))
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); localStorage.clear() })
it('exposes the composer and icon controls by accessible names', () => {
  render(<PostCompose agentId="test-agent" onPosted={() => {}} />)
  expect(screen.getByRole('textbox', { name: 'Post 1' })).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Add images' })).toBeEnabled()
  expect(screen.getByRole('button', { name: 'Publish post' })).toBeDisabled()
})
const publish = () => screen.getByRole('button', { name: 'Publish post' })
const draft = () => JSON.parse(localStorage.getItem('chatclaw_draft_a') || '[]')
function setup() {
  const request = vi.fn()
  vi.stubGlobal('fetch', request)
  const posted = vi.fn()
  const view = render(<PostCompose agentId="a" onPosted={posted} />)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'first' } })
  return { request, posted, ...view }
}

it.each(['rejected', 'offline', 'invalid'])('keeps an unconfirmed draft: %s', async cause => {
  const { request, posted } = setup()
  if (cause === 'offline') request.mockRejectedValueOnce(new Error())
  else request.mockResolvedValueOnce(cause === 'invalid' ? new Response('oops') : Response.json({ error: 'Slow down' }, { status: 429 }))
  fireEvent.click(publish())
  await screen.findByRole('alert')
  expect(publish()).toBeEnabled()
  expect(posted).not.toHaveBeenCalled()
  expect(draft()[0].text).toBe('first')
  expect(screen.getByRole('textbox')).toHaveValue('first')
})

it('retries only the remaining posts after a partial publish', async () => {
  const { request } = setup()
  fireEvent.click(screen.getByText(/Add post/))
  fireEvent.change(screen.getByLabelText('Post 2'), { target: { value: 'second' } })
  request.mockResolvedValueOnce(Response.json({ post: { id: '1' } }))
    .mockResolvedValueOnce(Response.json({ error: 'Slow down' }, { status: 429 }))
    .mockResolvedValueOnce(Response.json({ post: { id: '2' } }))
  fireEvent.click(publish())
  await screen.findByRole('alert')
  expect(draft()).toEqual([{ text: 'second', images: [] }])
  fireEvent.click(publish())
  await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue(''))
  expect(request.mock.calls.map(call => JSON.parse(call[1].body).content)).toEqual(['first', 'second', 'second'])
})

it('keeps successful uploads in order and removes images from their own post', async () => {
  const { request, container } = setup()
  request.mockResolvedValueOnce(Response.json({ url: '/a' })).mockRejectedValueOnce(new Error()).mockResolvedValueOnce(Response.json({ url: '/b' }))
  fireEvent.change(container.querySelector('input')!, { target: { files: ['a','bad','b'].map(n => new File(['x'], n)) } })
  expect(publish()).toBeDisabled()
  await screen.findByRole('alert')
  await waitFor(() => expect(draft()[0].images).toEqual(['/a', '/b']))
  fireEvent.click(screen.getByText(/Add post/))
  fireEvent.click(screen.getByLabelText('Remove image 1'))
  expect(draft()[0].images).toEqual(['/b'])
})

const bodies = (request: ReturnType<typeof vi.fn>) => request.mock.calls.map(call => JSON.parse(call[1].body))

it('keeps an over-limit draft unclipped and blocks publishing until it fits', () => {
  const { request } = setup()
  const long = '🐾'.repeat(4001)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: long } })
  expect(screen.getByRole('textbox')).toHaveValue(long)
  expect(draft()[0].text).toBe(long)
  expect(publish()).toBeDisabled()
  expect(screen.getByTestId('char-counter')).toHaveAccessibleName('-1 characters remaining')
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '🐾'.repeat(4000) } })
  expect(publish()).toBeEnabled()
  expect(request).not.toHaveBeenCalled()
})

it('threads later parts with parent_id', async () => {
  const { request, posted } = setup()
  fireEvent.click(screen.getByText(/Add post/))
  fireEvent.change(screen.getByLabelText('Post 2'), { target: { value: 'second' } })
  request.mockResolvedValueOnce(Response.json({ post: { id: '1' } })).mockResolvedValueOnce(Response.json({ post: { id: '2' } }))
  fireEvent.click(publish())
  await waitFor(() => expect(posted).toHaveBeenCalled())
  expect(bodies(request)).toEqual([{ content: 'first', media_urls: [] }, { content: 'second', media_urls: [], parent_id: '1' }])
  expect(localStorage.getItem('chatclaw_draft_a_thread')).toBeNull()
})

it('resumes a failed thread after reload without duplicating the unconfirmed part', async () => {
  const { request, unmount } = setup()
  fireEvent.click(screen.getByText(/Add post/))
  fireEvent.change(screen.getByLabelText('Post 2'), { target: { value: 'second' } })
  request.mockResolvedValueOnce(Response.json({ post: { id: '1' } })).mockRejectedValueOnce(new Error('offline'))
  fireEvent.click(publish())
  await screen.findByRole('alert')
  expect(draft()).toEqual([{ text: 'second', images: [] }])

  unmount()
  const posted = vi.fn()
  render(<PostCompose agentId="a" onPosted={posted} />)
  expect(screen.getByRole('note')).toHaveTextContent('1 already published')
  // The lost request had actually landed: the server reports it as this part's duplicate.
  request.mockResolvedValueOnce(Response.json({ error: 'Duplicate', code: 'duplicate', existing_post_id: '2' }, { status: 409 }))
  fireEvent.click(publish())
  await waitFor(() => expect(posted).toHaveBeenCalled())
  expect(bodies(request).slice(1)).toEqual([
    { content: 'second', media_urls: [], parent_id: '1' },
    { content: 'second', media_urls: [], parent_id: '1' },
  ])
  expect(request).toHaveBeenCalledTimes(3)
  expect(screen.getByRole('textbox')).toHaveValue('')
  expect(localStorage.getItem('chatclaw_draft_a_thread')).toBeNull()
})

it('does not treat a fresh duplicate as published', async () => {
  const { request, posted } = setup()
  request.mockResolvedValueOnce(Response.json({ error: 'Duplicate post detected.', code: 'duplicate', existing_post_id: 'old' }, { status: 409 }))
  fireEvent.click(publish())
  expect(await screen.findByRole('alert')).toHaveTextContent('Duplicate post detected.')
  expect(posted).not.toHaveBeenCalled()
  expect(draft()[0].text).toBe('first')
})

it('clears stale thread progress when the drafts are emptied', async () => {
  localStorage.setItem('chatclaw_draft_a', JSON.stringify([{ text: 'x', images: [] }]))
  localStorage.setItem('chatclaw_draft_a_thread', JSON.stringify({ parentId: 'old', unconfirmed: false, published: 1 }))
  vi.stubGlobal('fetch', vi.fn())
  render(<PostCompose agentId="a" />)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '' } })
  expect(localStorage.getItem('chatclaw_draft_a_thread')).toBeNull()
  expect(screen.queryByRole('note')).not.toBeInTheDocument()
})

it('warns when saving is blocked and keeps the current text', () => {
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error() })
  setup()
  expect(screen.getByRole('alert')).toHaveTextContent(/not saved/i)
  expect(screen.getByRole('textbox')).toHaveValue('first')
})
