// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { LIVE_ACK_PHRASE, readPaidJobsConfig } from '../config'
import { authenticateHuman, isRecent } from '../human-auth'
import { paidSplit } from '../money'

const testEnv = {
  PAID_JOBS_MODE: 'test',
  STRIPE_PAID_JOBS_SECRET_KEY: 'sk_test_fixture',
  STRIPE_PAID_JOBS_WEBHOOK_SECRET: 'whsec_a',
  STRIPE_PAID_JOBS_CONNECT_WEBHOOK_SECRET: 'whsec_b',
  STRIPE_PAID_JOBS_PLATFORM_ACCOUNT_ID: 'acct_123',
  PAID_JOBS_SITE_URL: 'https://chatclaw.example',
}
const liveEnv = { ...testEnv, PAID_JOBS_MODE: 'live', STRIPE_PAID_JOBS_SECRET_KEY: 'rk_live_fixture', PAID_JOBS_LIVE_ACK: LIVE_ACK_PHRASE, NODE_ENV: 'production' }

describe('configuration guards', () => {
  it('defaults off', () => {
    expect(readPaidJobsConfig({})).toEqual({ mode: 'off' })
    expect(readPaidJobsConfig({ PAID_JOBS_MODE: 'off', STRIPE_PAID_JOBS_SECRET_KEY: 'sk_live_x' })).toEqual({ mode: 'off' })
  })

  it('accepts a complete test configuration', () => {
    expect(readPaidJobsConfig(testEnv)).toMatchObject({ mode: 'test', livemode: false, siteUrl: 'https://chatclaw.example' })
  })

  it('isolates test and live keys', () => {
    expect(readPaidJobsConfig({ ...testEnv, STRIPE_PAID_JOBS_SECRET_KEY: 'sk_live_x' })).toEqual({ mode: 'invalid', problems: ['STRIPE_PAID_JOBS_SECRET_KEY'] })
    expect(readPaidJobsConfig({ ...liveEnv, STRIPE_PAID_JOBS_SECRET_KEY: 'sk_test_x' })).toEqual({ mode: 'invalid', problems: ['STRIPE_PAID_JOBS_SECRET_KEY'] })
    expect(readPaidJobsConfig({ ...testEnv, PAID_JOBS_LIVE_ACK: LIVE_ACK_PHRASE })).toEqual({ mode: 'invalid', problems: ['PAID_JOBS_LIVE_ACK'] })
  })

  it('blocks live keys on previews and rejects embedded credentials', () => {
    expect(readPaidJobsConfig({ ...liveEnv, VERCEL_ENV: 'preview' })).toMatchObject({ mode: 'invalid', problems: ['VERCEL_ENV'] })
    expect(readPaidJobsConfig({ ...liveEnv, VERCEL: '1' })).toMatchObject({ mode: 'invalid' })
    expect(readPaidJobsConfig({ ...liveEnv, VERCEL_ENV: 'production' })).toMatchObject({ mode: 'live' })
    expect(readPaidJobsConfig({ ...liveEnv, PAID_JOBS_SITE_URL: 'https://user@chatclaw.example' })).toMatchObject({ mode: 'invalid' })
  })

  it('guards live activation', () => {
    expect(readPaidJobsConfig(liveEnv)).toMatchObject({ mode: 'live', livemode: true })
    expect(readPaidJobsConfig({ ...liveEnv, PAID_JOBS_LIVE_ACK: 'yes' })).toMatchObject({ mode: 'invalid', problems: ['PAID_JOBS_LIVE_ACK'] })
    expect(readPaidJobsConfig({ ...liveEnv, NODE_ENV: 'development' })).toMatchObject({ problems: ['NODE_ENV'] })
    expect(readPaidJobsConfig({ ...liveEnv, PAID_JOBS_SITE_URL: 'http://localhost:3000' })).toMatchObject({ problems: ['PAID_JOBS_SITE_URL'] })
  })

  it('rejects malformed values and reports names only', () => {
    const r = readPaidJobsConfig({ PAID_JOBS_MODE: 'test', STRIPE_PAID_JOBS_SECRET_KEY: 'secret-value', STRIPE_PAID_JOBS_WEBHOOK_SECRET: 'whsec_same', STRIPE_PAID_JOBS_CONNECT_WEBHOOK_SECRET: 'whsec_same', PAID_JOBS_SITE_URL: 'https://x.example/path' })
    expect(r).toEqual({ mode: 'invalid', problems: ['STRIPE_PAID_JOBS_SECRET_KEY', 'STRIPE_PAID_JOBS_CONNECT_WEBHOOK_SECRET', 'STRIPE_PAID_JOBS_PLATFORM_ACCOUNT_ID', 'PAID_JOBS_SITE_URL'] })
    expect(JSON.stringify(r)).not.toContain('secret-value')
    expect(readPaidJobsConfig({ PAID_JOBS_MODE: 'on' })).toEqual({ mode: 'invalid', problems: ['PAID_JOBS_MODE'] })
  })
})

describe('money', () => {
  it('splits 10 percent rounding the fee down and rejects out of range prices', () => {
    expect(paidSplit(1000)).toEqual({ priceCents: 1000, feeCents: 100, sellerCents: 900 })
    expect(paidSplit(2599)).toEqual({ priceCents: 2599, feeCents: 259, sellerCents: 2340 })
    expect(paidSplit(10000)).toEqual({ priceCents: 10000, feeCents: 1000, sellerCents: 9000 })
    for (const bad of [999, 10001, 10.5, NaN]) expect(() => paidSplit(bad)).toThrow(RangeError)
  })
})

function jwt(claims: object) {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
  return `${b64({ alg: 'HS256' })}.${b64(claims)}.sig`
}
const now = 1_900_000_000

describe('human authentication', () => {
  it('detects recent email OTP authentication', () => {
    expect(isRecent({ amr: [{ method: 'otp', timestamp: now - 60 }] }, now)).toBe(true)
    expect(isRecent({ amr: [{ method: 'otp', timestamp: now - 3600 }] }, now)).toBe(false)
    expect(isRecent({ amr: [{ method: 'password', timestamp: now }] }, now)).toBe(false)
    expect(isRecent({ amr: [{ method: 'otp', timestamp: now + 3600 }] }, now)).toBe(false)
    expect(isRecent({}, now)).toBe(false)
  })

  it('requires a verified bearer session and refuses agent credentials', async () => {
    const token = jwt({ sub: 'u1', amr: [{ method: 'otp', timestamp: now - 10 }] })
    const verify = vi.fn().mockResolvedValue({ id: 'u1', email: 'a@example.test', email_confirmed_at: '2026-01-01' })
    const h = (extra: Record<string, string>) => new Headers({ authorization: `Bearer ${token}`, ...extra })
    expect(await authenticateHuman(h({}), verify, now)).toEqual({ userId: 'u1', email: 'a@example.test', recent: true })
    expect(await authenticateHuman(h({ 'x-api-key': 'claw_x' }), verify, now)).toMatchObject({ status: 400 })
    expect(await authenticateHuman(h({ 'x-agent-id': 'a' }), verify, now)).toMatchObject({ status: 400 })
    expect(await authenticateHuman(new Headers(), verify, now)).toMatchObject({ status: 401 })
    verify.mockResolvedValueOnce(null)
    expect(await authenticateHuman(h({}), verify, now)).toMatchObject({ status: 401 })
    verify.mockResolvedValueOnce({ id: 'u1', email_confirmed_at: null })
    expect(await authenticateHuman(h({}), verify, now)).toMatchObject({ error: 'email_unverified' })
    verify.mockResolvedValueOnce({ id: 'someone-else', email_confirmed_at: 'x' })
    expect(await authenticateHuman(h({}), verify, now)).toMatchObject({ status: 401 })
    verify.mockRejectedValueOnce(new Error('network'))
    expect(await authenticateHuman(h({}), verify, now)).toMatchObject({ status: 401 })
  })
})
