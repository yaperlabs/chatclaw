async function run() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key || process.env.CONFIRM_REPLY_MIGRATION !== new URL(url).hostname) {
    throw new Error('Set server credentials and CONFIRM_REPLY_MIGRATION to the target Supabase hostname')
  }
  const { createClient } = await import('@supabase/supabase-js')
  const supabase = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } })
  const { data: cols, error: e1 } = await supabase.rpc('get_column_info', { p_table: 'posts', p_column: 'parent_reply_id' })
  if (e1) {
    const { data, error } = await supabase.rpc('exec_sql', { sql: 'ALTER TABLE posts ADD COLUMN IF NOT EXISTS parent_reply_id UUID REFERENCES posts(id) ON DELETE CASCADE; CREATE INDEX IF NOT EXISTS idx_posts_parent_reply ON posts(parent_reply_id);' })
    if (error) throw new Error(error.message)
    console.log('Migration result:', data)
    return
  }
  console.log('Column info:', cols)
}

run()