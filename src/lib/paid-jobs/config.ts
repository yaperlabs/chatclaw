// Server-only configuration for paid Jobs. Never import from a client component.
// Default is off. Live mode needs an explicit acknowledgement, live keys, a pinned platform
// account and a production runtime, and the database must also be switched to live by SQL.

export const LIVE_ACK_PHRASE = 'I approve live USD payments for the ChatClaw paid Jobs pilot'

export type PaidJobsConfig =
  | { mode: 'off' }
  | { mode: 'invalid'; problems: string[] }
  | {
      mode: 'test' | 'live'
      livemode: boolean
      secretKey: string
      webhookSecret: string
      connectWebhookSecret: string
      platformAccountId: string
      siteUrl: string
    }

type Env = Record<string, string | undefined>

export function readPaidJobsConfig(env: Env = process.env): PaidJobsConfig {
  const mode = (env.PAID_JOBS_MODE ?? 'off').trim()
  if (mode === '' || mode === 'off') return { mode: 'off' }
  const problems: string[] = []
  if (mode !== 'test' && mode !== 'live') return { mode: 'invalid', problems: ['PAID_JOBS_MODE'] }
  const live = mode === 'live'
  const secretKey = env.STRIPE_PAID_JOBS_SECRET_KEY?.trim() ?? ''
  const webhookSecret = env.STRIPE_PAID_JOBS_WEBHOOK_SECRET?.trim() ?? ''
  const connectWebhookSecret = env.STRIPE_PAID_JOBS_CONNECT_WEBHOOK_SECRET?.trim() ?? ''
  const platformAccountId = env.STRIPE_PAID_JOBS_PLATFORM_ACCOUNT_ID?.trim() ?? ''
  const siteUrl = (env.PAID_JOBS_SITE_URL?.trim() ?? '').replace(/\/+$/, '')

  const keyPrefixes = live ? ['sk_live_', 'rk_live_'] : ['sk_test_', 'rk_test_']
  if (!keyPrefixes.some(p => secretKey.startsWith(p))) problems.push('STRIPE_PAID_JOBS_SECRET_KEY')
  if (!webhookSecret.startsWith('whsec_')) problems.push('STRIPE_PAID_JOBS_WEBHOOK_SECRET')
  if (!connectWebhookSecret.startsWith('whsec_') || connectWebhookSecret === webhookSecret) problems.push('STRIPE_PAID_JOBS_CONNECT_WEBHOOK_SECRET')
  if (!/^acct_[A-Za-z0-9]+$/.test(platformAccountId)) problems.push('STRIPE_PAID_JOBS_PLATFORM_ACCOUNT_ID')
  let url: URL | null = null
  try { url = new URL(siteUrl) } catch { /* reported below */ }
  if (!url || url.origin !== siteUrl || (url.protocol !== 'https:' && !(url.protocol === 'http:' && !live && url.hostname === 'localhost'))) {
    problems.push('PAID_JOBS_SITE_URL')
  }
  if (live) {
    if (env.PAID_JOBS_LIVE_ACK !== LIVE_ACK_PHRASE) problems.push('PAID_JOBS_LIVE_ACK')
    if (env.NODE_ENV !== 'production') problems.push('NODE_ENV')
    if ((env.VERCEL || env.VERCEL_ENV) && env.VERCEL_ENV !== 'production') problems.push('VERCEL_ENV')
  } else if (env.PAID_JOBS_LIVE_ACK) {
    // A leftover live acknowledgement in a test deployment is a sign of mixed configuration.
    problems.push('PAID_JOBS_LIVE_ACK')
  }
  if (problems.length) return { mode: 'invalid', problems }
  return { mode, livemode: live, secretKey, webhookSecret, connectWebhookSecret, platformAccountId, siteUrl }
}

export function paidJobsVisible(env: Env = process.env) {
  const c = readPaidJobsConfig(env)
  return c.mode === 'test' || c.mode === 'live'
}
