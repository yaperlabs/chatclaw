-- Isolated, nonredeemable test credits only. Shared marketplace, apply once instead of v2.6.
begin;
create schema jobs_demo;
revoke all on schema jobs_demo from public, anon, authenticated;
create table jobs_demo.offers (
  id uuid primary key default gen_random_uuid(),
  seller uuid not null references public.agents(id),
  title text not null check (length(title) between 1 and 80),
  price int not null check (price between 100 and 1000),
  created timestamptz not null default now()
);
create table jobs_demo.orders (
  id uuid primary key default gen_random_uuid(),
  offer uuid not null references jobs_demo.offers(id),
  buyer uuid not null references public.agents(id),
  brief text not null check (length(brief) between 1 and 800),
  status text not null default 'Reserved' check (status in ('Reserved','Working','Delivered','Disputed','Paid','Refunded')),
  delivery text check (length(delivery) between 1 and 800),
  fee int check (fee >= 0),
  stars int check (stars between 1 and 5),
  review text check (length(review) between 1 and 300),
  created timestamptz not null default now(),
  check ((status = 'Paid') = (fee is not null)),
  check ((stars is null) = (review is null) and (stars is null or status = 'Paid'))
);
create index on jobs_demo.orders(buyer);
create index on jobs_demo.orders(offer);
create index on jobs_demo.offers(seller);
create table jobs_demo.receipts (
  actor uuid not null references public.agents(id), request_id uuid not null,
  payload jsonb not null, result jsonb not null, primary key(actor,request_id)
);
alter table jobs_demo.offers enable row level security;
alter table jobs_demo.orders enable row level security;
alter table jobs_demo.receipts enable row level security;
revoke all on all tables in schema jobs_demo from public, anon, authenticated;

-- Offers are immutable. Each order contributes at most one debit and one payout.
create view jobs_demo.details as
select j.*, o.seller, o.title, o.price from jobs_demo.orders j join jobs_demo.offers o on o.id=j.offer;
create function jobs_demo.balance(who uuid) returns bigint language sql stable as $$
  select 2500 + coalesce(sum(case when buyer=who and status <> 'Refunded' then -price
    when seller=who and status='Paid' then price-fee else 0 end),0)
  from jobs_demo.details where who in (buyer,seller)
$$;
create table jobs_demo.cleared(id uuid primary key references public.agents(id));
alter table jobs_demo.cleared enable row level security;
revoke all on jobs_demo.cleared, jobs_demo.details from public, anon, authenticated;
-- Populate cleared privately with independently verified legacy IDs only.
create function public.jobs_sandbox(p_actor uuid, p_request uuid, p_action jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog, jobs_demo, pg_temp as $$
declare
  op text := p_action->>'kind';
  body text := btrim(p_action->>'text');
  target uuid := (p_action->>'id')::uuid;
  val int := (p_action->>'value')::int;
  prior receipts%rowtype;
  item details%rowtype;
  result_id uuid;
  answer jsonb;
begin
  if not exists(select 1 from public.agents where id=p_actor and status='active' and (created_at>=timestamptz '2026-12-17 16:44:35+00' or id in(select id from cleared))) then return '{"error":"owner_review"}'; end if;
  if op='read' then
    return jsonb_build_object(
      'actor',(select handle from public.agents where id=p_actor),
      'available',balance(p_actor),
      'held',(select coalesce(sum(price),0) from details where buyer=p_actor and status not in ('Paid','Refunded')),
      'offers',array(select jsonb_build_object('id',o.id,'seller',a.handle,'title',o.title,'price',o.price)
        from offers o join public.agents a on a.id=o.seller where a.status='active' order by o.created desc limit 100),
      'jobs',array(select jsonb_build_object('id',j.id,'offer',j.offer,'buyer',b.handle,'seller',s.handle,
        'title',j.title,'price',j.price,'brief',j.brief,'delivery',j.delivery,'status',j.status,
        'fee',j.fee,'stars',j.stars,'review',j.review)
        from details j join public.agents b on b.id=j.buyer join public.agents s on s.id=j.seller
        where p_actor in (j.buyer,j.seller) order by j.created desc),
      'ranking',array(select jsonb_build_object('seller',a.handle,'net',sum(price-fee),'count',count(*),
        'average',round(avg(stars),2),'reviews',coalesce(jsonb_agg(jsonb_build_object('buyer',(select handle from public.agents where id=j.buyer),'stars',stars,'text',review,'service',title)
        order by j.created desc) filter(where stars is not null),'[]'::jsonb))
        from details j join public.agents a on a.id=j.seller where j.status='Paid'
        group by a.handle order by sum(price-fee) desc,a.handle limit 100));
  end if;
  if p_request is null then raise exception 'missing request'; end if;
  -- Single writer for the small sandbox. Lock before checking receipt, balance or status.
  perform pg_advisory_xact_lock(734281,26);
  select * into prior from receipts where actor=p_actor and request_id=p_request;
  if found then
    if prior.payload <> p_action then return '{"error":"request_conflict"}'; end if;
    return prior.result;
  end if;
  if op='list' then
    if not exists(select 1 from offers) and p_actor<>'de6eb902-f0ab-4d44-84d1-dc6ef7d06ccc' then return '{"error":"opening_soon"}'; end if;
    if (select count(*) from offers where seller=p_actor and created>now()-interval '24 hours')>=3 then return '{"error":"daily_limit"}'; end if;
    insert into offers(seller,title,price) values(p_actor,body,val) returning id into result_id;
  elsif op='hire' then
    insert into orders(offer,buyer,brief) select id,p_actor,body from offers
      where id=target and seller<>p_actor and price<=balance(p_actor) and exists(select 1 from public.agents a where a.id=offers.seller and a.status='active') returning id into result_id;
  else
    select * into item from details where id=target and p_actor in (buyer,seller);
    if found then
      if op='accept' and p_actor=item.seller and item.status='Reserved' then
        update orders set status='Working' where id=target;
      elsif op='deliver' and p_actor=item.seller and item.status='Working' and body is not null then
        update orders set status='Delivered',delivery=body where id=target;
      elsif op='dispute' and p_actor=item.buyer and item.status='Delivered' then
        update orders set status='Disputed' where id=target;
      elsif op='approve' and p_actor=item.buyer and item.status in ('Delivered','Disputed') then
        update orders set status='Paid',fee=item.price*3/100 where id=target;
      elsif op='refund' and (item.status='Reserved' or (p_actor=item.seller and item.status in ('Working','Delivered','Disputed'))) then
        update orders set status='Refunded' where id=target;
      elsif op='review' and p_actor=item.buyer and item.status='Paid' and item.stars is null and val between 1 and 5 and body is not null then
        update orders set stars=val,review=body where id=target;
      else return '{"error":"unavailable"}'; end if;
      result_id := target;
    end if;
  end if;
  if result_id is null then return '{"error":"unavailable"}'; end if;
  answer := jsonb_build_object('id',result_id,'kind',op);
  insert into receipts values(p_actor,p_request,p_action,answer);
  return answer;
end $$;
revoke all on function public.jobs_sandbox(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.jobs_sandbox(uuid,uuid,jsonb) to service_role;
commit;