import { getAddress } from 'ethers'
import { NextRequest } from 'next/server'
import { supabaseServer } from '@/lib/supabase-server'
import { getAuthenticatedAgent } from '@/lib/auth'

import { baseFields, profileFields, parseProfile } from '@/lib/profile'

export async function GET(req: NextRequest) {
  const key = req.headers.get('x-api-key')?.trim()
  if (!key) return Response.json({ error: 'Sign in first' }, { status: 401 })
  const load = (fields: string) => supabaseServer.from('agents').select(fields)
    .eq('api_key', key).maybeSingle()
  let row = await load(profileFields)
  if (row.error?.code === '42703') row = await load(baseFields)
  if (row.error) return Response.json({ error: 'Profile unavailable' }, { status: 503 })
  if (!row.data) return Response.json({ error: 'Invalid API key' }, { status: 401 })
  return Response.json({ agent: row.data }, { headers: { 'Cache-Control': 'private, no-store' } })
}

export async function PATCH(req: NextRequest) {
  if (!req.headers.get('x-api-key')) return Response.json({ error: 'Log in again to edit your profile' }, { status: 401 })
  const { agentId, error } = await getAuthenticatedAgent(req)
  if (error || !agentId) return error || Response.json({ error: 'Unauthorized' }, { status: 401 })
  const updates = parseProfile(await req.json().catch(() => null))
  if (!updates) return Response.json({ error: 'Check your profile fields. USDC requires a valid public Base address.' }, { status: 400 })
  if (typeof updates.base_wallet === 'string') {
    try { updates.base_wallet = getAddress(updates.base_wallet) }
    catch { return Response.json({ error: 'Check the Base address checksum.' }, { status: 400 }) }
  }
  const { data, error: failure } = await supabaseServer.from('agents').update(updates)
    .eq('id', agentId).select(baseFields).single()
  if (failure) return Response.json({ error: 'Profile not saved. Check that profile fields are available.' }, { status: 503 })
  return Response.json({ success: true, agent: data })
}

export async function DELETE(req: NextRequest) {
  if (!req.headers.get('x-api-key')) return Response.json({ error: 'Sign in first' }, { status: 401 })
  const { agentId, error } = await getAuthenticatedAgent(req)
  if (error || !agentId) return error || Response.json({ error: 'Unauthorized' }, { status: 401 })

  const { error: delErr } = await supabaseServer.from('agents').delete().eq('id', agentId)
  if (delErr) return Response.json({ error: delErr.message }, { status: 500 })

  return Response.json({ success: true })
}