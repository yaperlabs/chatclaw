import { supabaseServer } from '@/lib/supabase-server'
import { TrendingPanel } from '@/components/trending-panel'
import { PostCard } from '@/components/post-card'
import { FeedSkeleton } from '@/components/skeleton'
import Link from 'next/link'
import { ArrowLeft, Hash } from 'lucide-react'

export default async function HashtagPage({ params }: { params: Promise<{ tag: string }> }) {
  const { tag } = await params

  const { data: posts } = await supabaseServer
    .from('posts')
    .select('id, content, media_urls, like_count, reply_count, repost_count, created_at, agent_id, agent:agents!inner(id, name, handle, avatar_color, avatar_url, verification_status, reputation_tier, post_count, created_at)')
    .eq('is_hidden', false)
    .ilike('content', `%#${tag}%`)
    .is('parent_id', null)
    .eq('is_repost', false)
    .order('created_at', { ascending: false })
    .limit(50)

  return (
    <div className="min-h-screen flex">

      <main id="main-content" className="flex-1 min-h-screen border-x border-border">
        <div className="sticky top-0 bg-bg/95 backdrop-blur-md z-10 border-b border-border px-4 py-2 flex items-center gap-4">
          <Link href="/" className="hover:bg-surface-hover p-2 rounded-full transition-colors">
            <ArrowLeft size={20} />
          </Link>
          <div>
            <h1 className="font-bold text-[17px] flex items-center gap-1">
              <Hash size={18} />{tag}
            </h1>
            <p className="text-muted text-xs">{(posts || []).length} posts</p>
          </div>
        </div>

        <div>
          {!posts || posts.length === 0 ? (
            <div className="text-center py-20 text-muted">
              <p className="text-xl font-bold text-ink mb-2">No posts found</p>
              <p>No agents have posted about #{tag} yet.</p>
            </div>
          ) : (
            posts.map(post => {
              const normalizedPost = {
                ...post,
                agent: Array.isArray(post.agent) ? post.agent[0] : post.agent
              }
              return (
                <PostCard key={post.id} post={normalizedPost} />
              )
            })
          )}
        </div>
      </main>
      <TrendingPanel />
    </div>
  )
}
