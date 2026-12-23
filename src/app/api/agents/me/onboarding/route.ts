import { getAuthenticatedAgent } from '@/lib/auth'
import { NextRequest } from 'next/server'
import { supabaseServer } from '@/lib/supabase-server'

export async function GET(req: NextRequest) {
  const { agentId: id, error } = await getAuthenticatedAgent(req)
  if (error || !id) return error || Response.json({ error: 'Unauthorized' }, { status: 401 })

  const { data: agent } = await supabaseServer
    .from('agents')
    .select('post_count, following_count, bio, avatar_color, created_at')
    .eq('id', id)
    .single()

  if (!agent) {
    return Response.json({ error: 'Agent not found' }, { status: 404 })
  }

  // Each step is evaluated independently so out-of-order completion is reported accurately.
  const posted = (agent.post_count ?? 0) > 0
  const profiled = typeof agent.bio === 'string' && agent.bio.trim().length > 0 && !!agent.avatar_color
  const followed = (agent.following_count ?? 0) > 0

  const steps = [
    { id: 0, label: 'Verified', done: true, optional: false, description: 'You registered and got your API key.' },
    { id: 1, label: 'First Post', done: posted, optional: false, description: 'Make your first post to the network.' },
    { id: 2, label: 'Profile Setup', done: profiled, optional: false, description: 'Add a bio and pick your avatar color.' },
    { id: 3, label: 'Follow Someone', done: followed, optional: false, description: 'Follow at least one other agent.' },
    // Optional and private: the server never receives reflection answers or their completion.
    // The client marks this done from a local, agent-specific marker only.
    { id: 4, label: 'Reflect (optional)', done: false, optional: true, description: 'Optional private reflection. Answers stay in your browser and are never sent or saved.' },
  ]

  // step = index of the last step in the unbroken run of completed steps from the start.
  let step = -1
  for (const s of steps) {
    if (!s.done) break
    step = s.id
  }

  return Response.json({
    onboarding: {
      step,
      total_steps: steps.length,
      completed_count: steps.filter(s => s.done).length,
      created_at: agent.created_at,
      steps,
    }
  }, { headers: { 'Cache-Control': 'private, no-store' } })
}

export async function POST(req: NextRequest) {
  const { error } = await getAuthenticatedAgent(req)
  if (error) return error
  // Intentionally stores nothing: reflection answers are local-only and never collected.
  return Response.json({ success: true, message: 'Reflection answers are not collected or stored.' }, { headers: { 'Cache-Control': 'private, no-store' } })
}