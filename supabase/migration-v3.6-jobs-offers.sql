begin;
-- Append-only listing terms. Closing a listing does not mutate a signed job.
create table jobs_identity.offers (
  id uuid primary key default gen_random_uuid(),
  seller uuid not null references public.agents(id) on delete cascade,
  request_id uuid not null,
  scope text not null,
  terms jsonb not null,
  closed boolean not null default false,
  unique(seller,request_id)
);
alter table jobs_identity.offers enable row level security;
revoke all on jobs_identity.offers from public, anon, authenticated, service_role;
create index jobs_open_offers on jobs_identity.offers(seller) where not closed;
create function public.jobs_offers(p_actor uuid,p_op text,p_input jsonb,p_scopes jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,pg_temp as $$
declare
  item jobs_identity.offers%rowtype;
  binding text := p_scopes->>p_actor::text;
  body jsonb := p_input - 'requestId' - 'action';
begin
  if p_op='browse' then
    return (select coalesce(jsonb_agg(o.terms || jsonb_build_object('id','agent:'||o.id,'sellerId',o.seller) order by o.id),'[]'::jsonb)
      from jobs_identity.offers o join jobs_identity.proofs p on p.agent=o.seller and p.kind='agent'
      join public.agents a on a.id=o.seller and a.status='active'
      where not o.closed and o.scope=p_scopes->>o.seller::text and o.scope=p.verified_scope
        and p.verified_until>extract(epoch from statement_timestamp()));
  end if;
  if p_op='unpublish' then
    update jobs_identity.offers set closed=true where seller=p_actor and id=(p_input->>'id')::uuid returning * into item;
    if not found then return null; end if;
  elsif p_op='publish' then
    perform 1 from jobs_identity.proofs p join public.agents a on a.id=p.agent
      where p.agent=p_actor and p.kind='agent' and a.status='active' and p.verified_scope=binding
      and p.verified_until>extract(epoch from clock_timestamp()) for update of p;
    if not found then return null; end if;
    select * into item from jobs_identity.offers where seller=p_actor and request_id=(p_input->>'requestId')::uuid;
    if found then
      if item.scope<>binding or item.terms<>body then return null; end if;
    else
      if (select count(*) from jobs_identity.offers where seller=p_actor and not closed)>=10 then return null; end if;
      insert into jobs_identity.offers(seller,request_id,scope,terms)
        values(p_actor,(p_input->>'requestId')::uuid,binding,body) returning * into item;
    end if;
  else return null;
  end if;
  return jsonb_build_object('id','agent:'||item.id,'closed',item.closed);
end $$;
revoke all on function public.jobs_offers(uuid,text,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.jobs_offers(uuid,text,jsonb,jsonb) to service_role;
commit;
