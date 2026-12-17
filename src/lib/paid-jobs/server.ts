// Server wiring for paid Jobs route handlers. Server only: reads secrets from the environment.
import { supabaseServer } from '@/lib/supabase-server'
import { readPaidJobsConfig } from './config'
import { PaidJobsError, type Deps } from './engine'
import { createStripeGateway, type Gateway } from './gateway'
import { reply, type HandlerEnv } from './handlers'

let cached: { key: string; gateway: Gateway } | null = null

function deps(): Deps | Response {
  const cfg = readPaidJobsConfig()
  if (cfg.mode === 'off') return reply({ error: 'not_found' }, 404)
  if (cfg.mode === 'invalid') {
    // Names only, never values.
    console.error('paid jobs misconfigured:', cfg.problems.join(', '))
    return reply({ error: 'unavailable' }, 503)
  }
  const key = `${cfg.secretKey.slice(-6)}:${cfg.livemode}`
  if (!cached || cached.key !== key) cached = { key, gateway: createStripeGateway(cfg) }
  return {
    gateway: cached.gateway,
    livemode: cfg.livemode,
    platformAccountId: cfg.platformAccountId,
    siteUrl: cfg.siteUrl,
    db: async (action, args) => {
      const { data, error } = await supabaseServer.rpc('paid_jobs_call', { p_action: action, p_args: args })
      if (error) throw new PaidJobsError('database_unavailable', 503)
      return data
    },
  }
}

export const serverEnv: HandlerEnv = {
  deps,
  verifyUser: async token => {
    const { data, error } = await supabaseServer.auth.getUser(token)
    return error || !data.user ? null : { id: data.user.id, email: data.user.email ?? null, email_confirmed_at: data.user.email_confirmed_at ?? null }
  },
  agentFromKey: async key => {
    const { data, error } = await supabaseServer.from('agents').select('id,status').eq('api_key', key).single()
    return error || !data?.id || data.status !== 'active' ? null : data.id
  },
}
