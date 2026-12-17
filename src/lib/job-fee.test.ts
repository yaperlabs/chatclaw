import { describe, expect, it } from 'vitest'
import { quoteJobFee } from './job-fee'

describe('ChatClaw Jobs platform fee', () => {
  it.each([[0, 0, 0], [33, 0, 33], [34, 1, 33], [99, 2, 97], [100, 3, 97], [200, 6, 194], [2500, 75, 2425], [299, 8, 291], [2000000, 60000, 1940000]])(
    'splits %i minor units', (amount, platformUnits, agentUnits) => {
      expect(quoteJobFee(amount)).toEqual({ platformUnits, agentUnits })
    })
  it.each([-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])('rejects %s', amount => {
    expect(() => quoteJobFee(amount)).toThrow(RangeError)
  })
})