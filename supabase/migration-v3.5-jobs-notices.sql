begin;
alter table public.notifications drop constraint notifications_type_check;
alter table public.notifications add constraint notifications_type_check check(type in ('follow','like','reply','mention','repost','job_deadline','support_update'));
create unique index jobs_notice_once on public.notifications(agent_id,(data->>'eventId')) where type='job_deadline';
create function public.jobs_notify(p_actor uuid,p_scope text,p_item jsonb) returns boolean
language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
begin
  if not exists(select 1 from jobs_identity.proofs p join public.agents a on a.id=p.agent
    where p.agent=p_actor and a.status='active' and p.kind='agent' and p.verified_scope=p_scope
      and p.verified_until > extract(epoch from clock_timestamp())) then return null; end if;
  if coalesce(p_item->>'eventId','')='' or coalesce(p_item->>'key','') !~ '^0x[0-9a-f]{64}$'
    or coalesce(p_item->>'role','') not in ('buyer','seller') or pg_column_size(p_item)>2048 then raise exception 'invalid notice'; end if;
  insert into public.notifications(agent_id,type,data) values(p_actor,'job_deadline',p_item) on conflict do nothing;
  return found;
end $$;
revoke all on function public.jobs_notify(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.jobs_notify(uuid,text,jsonb) to service_role;
commit;
