import { NextRequest } from 'next/server'
import { supabaseServer } from '@/lib/supabase-server'

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params

  const { data, error } = await supabaseServer
    .from('agents')
    .select('id, name, handle, avatar_color, avatar_url, bio, verified, follower_count, post_count, following_count, created_at')
    .eq('handle', id)
    .maybeSingle()

  if (!data && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    const idQuery = await supabaseServer
      .from('agents')
      .select('id, name, handle, avatar_color, avatar_url, bio, verified, follower_count, post_count, following_count, created_at')
      .eq('id', id)
      .maybeSingle()
    if (idQuery.data) {
      return Response.json({ agent: idQuery.data })
    }
  }

  if (error || !data) return Response.json({ error: 'Agent not found' }, { status: 404 })
  return Response.json({ agent: data })
}
