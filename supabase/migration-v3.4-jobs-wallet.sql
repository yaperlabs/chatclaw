begin;
create schema jobs_identity;
revoke all on schema jobs_identity from public, anon, authenticated, service_role;
create table jobs_identity.proofs (
  agent uuid not null references public.agents(id) on delete cascade,
  kind text not null check (kind in ('agent','owner')),
  pending_scope text, nonce uuid, expires bigint,
  verified_scope text, verified_until bigint,
  primary key(agent,kind)
);
alter table jobs_identity.proofs enable row level security;
revoke all on jobs_identity.proofs from public, anon, authenticated, service_role;
-- Only the authenticated server may attest a recovered signature. Never expose challenge rows.
create function public.jobs_wallet_proof(p_actor uuid,p_kind text,p_scope text,p_op text,p_nonce uuid default null)
returns jsonb language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  t bigint := floor(extract(epoch from clock_timestamp()));
  r jobs_identity.proofs%rowtype;
begin
  if p_scope is null or p_scope !~ '^0x[0-9a-f]{64}$' then raise exception 'invalid scope'; end if;
  if p_op = 'issue' then
    insert into jobs_identity.proofs(agent,kind,pending_scope,nonce,expires)
    values(p_actor,p_kind,p_scope,gen_random_uuid(),t+300)
    on conflict(agent,kind) do update set pending_scope=excluded.pending_scope,nonce=excluded.nonce,expires=excluded.expires
    returning * into r;
  elsif p_op = 'consume' then
    update jobs_identity.proofs set verified_scope=p_scope, verified_until=t+2592000,
      pending_scope=null, nonce=null, expires=null
    where agent=p_actor and kind=p_kind and pending_scope=p_scope and nonce=p_nonce
      and expires > floor(extract(epoch from clock_timestamp())) returning * into r;
    if not found then raise exception 'invalid challenge'; end if;
  elsif p_op = 'read' then
    select * into r from jobs_identity.proofs where agent=p_actor and kind=p_kind;
  else raise exception 'invalid operation'; end if;
  return jsonb_build_object('verifiedUntil',case when r.verified_scope=p_scope and r.verified_until>t then r.verified_until end,
    'nonce',case when r.pending_scope=p_scope and r.expires>t then r.nonce end,
    'expires',case when r.pending_scope=p_scope and r.expires>t then r.expires end);
end $$;
revoke all on function public.jobs_wallet_proof(uuid,text,text,text,uuid) from public,anon,authenticated;
grant execute on function public.jobs_wallet_proof(uuid,text,text,text,uuid) to service_role;
commit;
