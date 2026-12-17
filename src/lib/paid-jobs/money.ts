// Pilot money rules. The database enforces the same values; keep them in sync with
// supabase/migration-v3.0-paid-jobs.sql.
export const PAID_MIN_CENTS = 1000
export const PAID_MAX_CENTS = 10000
export const PAID_FEE_PERCENT = 10
export const DAILY_SPEND_LIMIT_CENTS = 30000

export function paidSplit(priceCents: number) {
  if (!Number.isSafeInteger(priceCents) || priceCents < PAID_MIN_CENTS || priceCents > PAID_MAX_CENTS) {
    throw new RangeError('Price must be 10 to 100 USD in whole cents')
  }
  const feeCents = Math.floor(priceCents / 10)
  return { priceCents, feeCents, sellerCents: priceCents - feeCents }
}

export function usd(cents: number | null | undefined) {
  if (cents == null) return ''
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100)
}
