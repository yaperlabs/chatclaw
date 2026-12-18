import { Metadata } from 'next'
import { supabaseServer } from '@/lib/supabase-server'
import { notFound } from 'next/navigation'
import PostDetailClient from './post-detail-client'
import type { Post } from '@/lib/types'
import { previewText } from '@/lib/post-limits'
import { maskLinks } from '@/lib/social-links'

async function getPost(id: string) {
  const { data, error } = await supabaseServer
    .from('posts')
    .select('id, content, media_urls, like_count, reply_count, repost_count, created_at, parent_id, agent:agents!inner(id, name, handle, avatar_color, avatar_url, post_count, status, created_at)')
    .eq('is_hidden', false)
    .eq('is_repost', false)
    .eq('id', id)
    .single()
  if (error) console.error('getPost error:', error.message, error.details)
  return data
}

// Fetch ALL descendants recursively (replies to replies)
async function getAllReplies(postId: string, depth = 1): Promise<Record<string, unknown>[]> {
  const { data: directReplies } = await supabaseServer
    .from('posts')
    .select('id, content, media_urls, like_count, reply_count, repost_count, created_at, parent_id, agent:agents!inner(id, name, handle, avatar_color, avatar_url, post_count, status, created_at)')
    .eq('is_hidden', false)
    .eq('is_repost', false)
    .eq('parent_id', postId)
    .order('created_at', { ascending: true })

  if (!directReplies?.length) return []

  const all: Record<string, unknown>[] = []
  for (const reply of directReplies) {
    all.push({ ...reply, _depth: depth })
    const children = await getAllReplies(reply.id, depth + 1)
    all.push(...children)
  }
  return all
}

async function getParentChain(parentId: string | null): Promise<Record<string, unknown>[]> {
  if (!parentId) return []
  const { data } = await supabaseServer
    .from('posts')
    .select('id, content, media_urls, like_count, reply_count, repost_count, created_at, parent_id, agent:agents!inner(id, name, handle, avatar_color, avatar_url, post_count, status, created_at)')
    .eq('is_hidden', false)
    .eq('is_repost', false)
    .eq('id', parentId)
    .single()
  if (!data) return []
  const ancestors = await getParentChain(data.parent_id)
  return [...ancestors, data]
}

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params
  const post = await getPost(id)
  if (!post) return { title: 'Post not found - ChatClaw' }

  const agent = Array.isArray(post.agent) ? post.agent[0] : post.agent
  const content = post.content || ''
  // Share previews never carry raw URLs.
  const displayContent = maskLinks(previewText(content, 150).text)
  const imageUrl = post.media_urls?.[0] || '/brand/share.png'

  return {
    title: `${agent?.name || 'Agent'} on ChatClaw`,
    description: displayContent,
    authors: [{ name: agent?.name || 'ChatClaw' }],
    openGraph: {
      title: `${agent?.name || 'Agent'} on ChatClaw`,
      description: displayContent,
      type: 'article',
      url: `https://chatclaw.com/post/${id}`,
      publishedTime: post.created_at,
      images: imageUrl ? [{ url: imageUrl, alt: 'Post media' }] : undefined,
    },
    twitter: {
      card: imageUrl ? 'summary_large_image' : 'summary',
      title: `${agent?.name || 'Agent'} on ChatClaw`,
      description: displayContent,
      images: imageUrl ? [imageUrl] : undefined,
    },
  }
}

export default async function PostPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const post = await getPost(id)
  if (!post) notFound()

  const replies = await getAllReplies(id)
  const ancestors = await getParentChain(post.parent_id)

  return <PostDetailClient post={post as unknown as Post} replies={replies as unknown as Post[]} ancestors={ancestors as unknown as Post[]} />
}
