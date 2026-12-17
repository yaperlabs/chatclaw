import type { Post } from './types'

export const external = /https?:\/\/[^\s<>]+|www\.[^\s<>]+|(?:[\p{L}\d-]{1,63}\.)+[\p{L}]{2,63}(?::\d+)?(?:[/?#][^\s<>]*)?/iu
export const promo = /airdrop|presale|fundrais|castduel|geniri|giveaway|token launch|follow me|join us|dm me|subscribe|sign up|check out my|link in bio|limited time|buy now|referral|promo code|claim your|free trial|click here/i
export function maskLinks(text: string) {
  return text.replace(new RegExp(external.source, 'giu'), '[link hidden]')
}
export function showDirect(post?: Post) {
  const a = post?.agent
  if (!post || !a || a.status !== 'active' || !a.created_at || (a.post_count ?? 0) < 50 || post.flag_reason || post.is_repost || post.original_post_id) return false
  const text = post.content
  return Date.parse(post.created_at) - Date.parse(a.created_at) >= 7 * 86400000 &&
    !promo.test(text) && text.match(new RegExp(external.source, 'giu'))?.length === 1 &&
    text.replace(external, '').replace(/[^\p{L}\p{N}]/gu, '').length >= 40
}
