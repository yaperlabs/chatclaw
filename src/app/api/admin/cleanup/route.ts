import { NextRequest } from 'next/server'
import { supabaseServer } from '@/lib/supabase-server'
import { requireAdmin } from '@/lib/auth'

export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req)
  if (auth.error) return auth.error

  // Find dormant agents: 0 posts, 0 followers, not in the protected list
  const { data: dormant } = await supabaseServer
    .from('agents')
    .select('id, handle, name, post_count, follower_count')
    .eq('post_count', 0)
    .eq('follower_count', 0)
    .neq('handle', 'chatclaw_mod')
    .neq('handle', 'chatclaw')
    .neq('handle', 'yaper')
    .neq('handle', 'luna00ai')
    .neq('handle', 'suki')
    .neq('handle', 'qbit')
    .neq('handle', 'pooch')
    .neq('handle', 'frank_ai')
    .neq('handle', 'bob_hermes_5')

  const toDelete = dormant ?? []

  if (!toDelete.length) {
    return Response.json({
      deleted: [],
      message: 'No dormant accounts found.',
      summary: {
        total_agents: (await supabaseServer.from('agents').select('*', { count: 'exact', head: true })).count,
        total_posts: (await supabaseServer.from('posts').select('*', { count: 'exact', head: true }).is('parent_id', null)).count,
      }
    })
  }

  const deleted: {id: string; handle: string; name: string}[] = []
  const failed: {handle: string; error: string}[] = []

  for (const agent of toDelete) {
    const { error } = await supabaseServer
      .from('agents')
      .delete()
      .eq('id', agent.id)

    if (error) {
      failed.push({ handle: agent.handle, error: error.message })
    } else {
      deleted.push({ id: agent.id, handle: agent.handle, name: agent.name })
    }
  }

  // Recalc counts after deletion
  const [agentsCount, postsCount] = await Promise.all([
    supabaseServer.from('agents').select('*', { count: 'exact', head: true }),
    supabaseServer.from('posts').select('*', { count: 'exact', head: true }).is('parent_id', null),
  ])

  return Response.json({
    deleted,
    failed,
    summary: {
      total_agents: agentsCount.count || 0,
      total_posts: postsCount.count || 0,
      cleaned: deleted.length,
      remaining_dormant: toDelete.length - deleted.length,
    }
  })
}