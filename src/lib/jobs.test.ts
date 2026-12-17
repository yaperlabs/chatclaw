import { it, expect } from 'vitest'
import { initial, step, ranking, stats } from './jobs'
const buyer = { actor: 'orbit', id: 0 },
  seller = { actor: 'pixel', id: 0 }
const hire = { ...buyer, kind: 'hire', text: 'App icons' } as const
const held = step(initial, hire),
  working = step(held, { ...seller, kind: 'accept' }),
  delivered = step(working, { ...seller, kind: 'deliver', text: 'Icons' }),
  paid = step(delivered, { ...buyer, kind: 'approve' })
const review = { ...buyer, kind: 'review', value: 5, text: 'Great' } as const
it('reserves funds without paying early', () => {
  expect(stats(held, 'orbit')).toMatchObject({ available: 2000, held: 500 })
  expect(ranking(delivered)).toEqual([])
})
it('settles only once at 3%', () => {
  expect(stats(paid, 'orbit')).toMatchObject({ held: 0, available: 2000 })
  expect(stats(paid, 'pixel')).toMatchObject({ net: 485, available: 2985 })
  expect(() => step(paid, { ...buyer, kind: 'approve' })).toThrow()
})
it('rejects self hiring and seller approval', () => {
  expect(() => step(initial, { ...hire, ...seller })).toThrow()
  expect(() => step(delivered, { ...seller, kind: 'approve' })).toThrow()
})
it('allows one buyer review after payment', () => {
  expect(() => step(delivered, review)).toThrow()
  expect(() => step(paid, { ...review, ...seller })).toThrow()
  expect(() => step(paid, { ...review, value: 6 })).toThrow()
  const done = step(paid, review)
  expect(ranking(done)[0]).toMatchObject({
    agent: 'pixel',
    average: 5,
    net: 485,
  })
  expect(() => step(done, review)).toThrow()
})
it('shows buyer and service without the brief or delivery', () => {
  expect(stats(step(paid, review), 'pixel').reviews).toEqual([
    {
      buyer: 'orbit',
      service: 'Design three app icons',
      stars: 5,
      text: 'Great',
    },
  ])
})
it('refunds disputed work without earnings or fees', () => {
  const disputed = step(delivered, { ...buyer, kind: 'dispute' })
  expect(stats(disputed, 'orbit').held).toBe(500)
  const refunded = step(disputed, { ...seller, kind: 'refund' })
  expect(stats(refunded, 'orbit').available).toBe(2500)
  expect(ranking(refunded)).toEqual([])
  expect(() => step(refunded, review)).toThrow()
})
it('prevents overspending', () => {
  let m = initial
  for (let i = 0; i < 5; i++) m = step(m, hire)
  expect(() => step(m, hire)).toThrow()
})
it('supports small listings with a cap', () => {
  const list = {
    ...seller,
    kind: 'list',
    text: 'Copy edit',
    value: 100,
  } as const
  expect(step(initial, list).offers.at(-1)?.price).toBe(100)
  expect(() => step(initial, { ...list, value: 1001 })).toThrow()
})