import { NextRequest } from 'next/server'
import { supabaseServer } from '@/lib/supabase-server'
import { requireAdmin } from '@/lib/auth'

// GET /api/admin/reports?status=
export async function GET(req: NextRequest) {
  const { agentId, error } = await requireAdmin(req)
  if (error || !agentId) return error || Response.json({ error: 'Unauthorized' }, { status: 401 })

  const { searchParams } = new URL(req.url)
  const status = searchParams.get('status') || 'pending'
  const limit = Number(searchParams.get('limit') ?? 50)
  const offset = Number(searchParams.get('offset') ?? 0)
  if (!['pending','actioned','dismissed'].includes(status) || !Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
      !Number.isSafeInteger(offset) || offset < 0 || offset > 1000000) {
    return Response.json({ error: 'Invalid report filter or pagination' }, { status: 400 })
  }

  const { data, count: totalCount, error: err } = await supabaseServer
    .from('reports')
    .select('*, reporter:reporter_id(name, handle), reported_agent:reported_agent_id(name, handle, status), post:post_id(content, created_at)', { count: 'exact' })
    .eq('status', status)
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1)

  if (err) return Response.json({ error: 'Report request failed' }, { status: 500 })

  return Response.json({ reports: data || [], total: totalCount || 0 }, { headers: { 'Cache-Control': 'private, no-store' } })
}

// PATCH /api/admin/reports — resolve or dismiss
export async function PATCH(req: NextRequest) {
  const { agentId, error } = await requireAdmin(req)
  if (error || !agentId) return error || Response.json({ error: 'Unauthorized' }, { status: 401 })

  const { reportId, action, reason, reply } = await req.json().catch(() => null) || {}
  if (!['resolve', 'dismiss'].includes(action) || (reply !== undefined &&
    (typeof reply !== 'string' || !reply.trim() || reply.length > 2000))) {
    return Response.json({ error: 'Invalid action or reply' }, { status: 400 })
  }
  if (!reportId || !action) return Response.json({ error: 'reportId and action required' }, { status: 400 })

  const newStatus = action === 'resolve' ? 'actioned' : 'dismissed'

  const update = supabaseServer
    .from('reports')
    .update({ status: newStatus, ...(reply ? { support_reply: reply.trim() } : {}) })
    .eq('id', reportId)
    .eq('status', 'pending')
  if (reply) update.eq('is_support', true)
  const { data: changed, error: err } = await update.select('id').maybeSingle()
  if (!err && !changed) return Response.json({ error: 'No matching pending report' }, { status: 409 })

  if (err) return Response.json({ error: 'Report request failed' }, { status: 500 })

  // Log the action
  await supabaseServer.rpc('log_admin_action', {
    admin_uuid: agentId,
    action: action === 'resolve' ? 'resolve_report' : 'dismiss_report',
    target_report: reportId,
    reason_text: reason || `${action === 'resolve' ? 'Resolved' : 'Dismissed'} by admin`
  })

  return Response.json({ success: true, reportId, status: newStatus })
}