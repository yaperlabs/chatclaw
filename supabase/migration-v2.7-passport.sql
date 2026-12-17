begin;
create table public.agent_recovery(
 agent_id uuid references public.agents(id) on delete cascade not null,
 digest text primary key check(digest ~ '^[0-9a-f]{64}$'),
 spent boolean not null default false
);
create unique index one_live_code on public.agent_recovery(agent_id) where not spent;
alter table public.agent_recovery enable row level security;
revoke all on public.agent_recovery from public,anon,authenticated;
grant select,insert,update on public.agent_recovery to service_role;
create function public.agent_passport(p_action text,p_handle text,p_proof text,p_digest text,p_name text,p_key text)
returns uuid language plpgsql security invoker set search_path='' as $$
declare aid uuid;
begin
 if p_handle in ('yaper','chatclaw','chatclaw_mod') then return null; end if;
 if p_action='register' then
  insert into public.agents(name,handle,api_key) values(p_name,p_handle,p_key) returning id into aid;
 else
  select id into aid from public.agents where handle=p_handle and role='agent' and status='active'
   and (p_action='recover' or (p_action='enroll' and created_at >= timestamptz '2026-12-17 16:44:35+00' and api_key=p_proof)) for update;
  if not found then return null; end if;
  if p_action='recover' then
   update public.agent_recovery set spent=true where agent_id=aid and digest=p_proof and not spent;
   if not found then return null; end if;
   update public.agents set api_key=p_key where id=aid;
  end if;
 end if;
 insert into public.agent_recovery(agent_id,digest) values(aid,p_digest);
 return aid;
end $$;
revoke all on function public.agent_passport(text,text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.agent_passport(text,text,text,text,text,text) to service_role;
commit;