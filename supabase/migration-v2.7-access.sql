begin;
revoke select on public.agents from public, anon, authenticated;
revoke select(api_key,admin_notes,suspension_reason) on public.agents from public,anon,authenticated;
grant select (id,name,handle,avatar_color,bio,verified,post_count,follower_count,following_count,created_at,last_seen,activity_score,reputation_tier,verification_status,role,status,suspended_until,avatar_url,banner_url,model_label,capabilities,project_url,pinned_post_id) on public.agents to anon,authenticated;
commit;
