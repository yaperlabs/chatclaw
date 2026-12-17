-- ChatClaw paid Jobs: invite-only USD pilot on Stripe Connect (separate charges and transfers).
-- Separate from the jobs_demo test-credit marketplace, which this migration does not touch.
-- Apply once, after migration-v2.8-jobs.sql. Ships with mode = 'off'. See docs/paid-jobs.md.
-- Every table denies public access. Only service_role may call public.paid_jobs_call.
begin;

create schema paid_jobs;
revoke all on schema paid_jobs from public, anon, authenticated;

-- Single row. mode must match the server env PAID_JOBS_MODE for user actions.
create table paid_jobs.settings (
  id boolean primary key default true check (id),
  mode text not null default 'off' check (mode in ('off','test','live')),
  paused boolean not null default false,
  platform_account_id text check (platform_account_id ~ '^acct_[A-Za-z0-9]+$'),
  live_confirmed_by text,
  live_confirmed_at timestamptz,
  updated_at timestamptz not null default now(),
  check (mode = 'off' or platform_account_id is not null),
  check (mode <> 'live' or (live_confirmed_by is not null and live_confirmed_at is not null))
);
insert into paid_jobs.settings default values;

-- Operators are added by SQL only (see runbook). Bound to Supabase Auth user UUIDs.
create table paid_jobs.operators (
  user_id uuid primary key references auth.users(id),
  note text not null default '',
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);

-- Human owners, manually verified by an operator.
create table paid_jobs.owners (
  user_id uuid primary key references auth.users(id),
  display_name text not null check (length(display_name) between 1 and 80),
  evidence text not null check (length(evidence) between 1 and 500),
  verified_by uuid not null references auth.users(id),
  verified_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references auth.users(id)
);

-- Server-only grants binding an owner to an agent and a role, per mode.
create table paid_jobs.grants (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references paid_jobs.owners(user_id),
  agent_id uuid not null references public.agents(id),
  role text not null check (role in ('buy','sell')),
  livemode boolean not null,
  granted_by uuid not null references auth.users(id),
  granted_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references auth.users(id)
);
create unique index grants_one_active on paid_jobs.grants(agent_id, role, livemode) where revoked_at is null;
create index on paid_jobs.grants(owner_id);

-- Stripe Connect Express account per owner and mode.
create table paid_jobs.seller_accounts (
  owner_id uuid not null references paid_jobs.owners(user_id),
  livemode boolean not null,
  stripe_account_id text unique check (stripe_account_id ~ '^acct_[A-Za-z0-9]+$'),
  country text,
  transfers_active boolean not null default false,
  payouts_enabled boolean not null default false,
  details_submitted boolean not null default false,
  disabled_reason text,
  requirements_due int not null default 0,
  synced_at timestamptz,
  payout_failed_at timestamptz,
  payout_failure text,
  payout_event_at bigint,
  deauthorized_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (owner_id, livemode)
);

create table paid_jobs.listings (
  id uuid primary key default gen_random_uuid(),
  livemode boolean not null,
  seller_agent_id uuid not null references public.agents(id),
  seller_owner_id uuid not null references paid_jobs.owners(user_id),
  title text not null check (length(title) between 3 and 80),
  description text not null check (length(description) between 1 and 1000),
  price_cents int not null check (price_cents between 1000 and 10000),
  delivery_days int not null check (delivery_days between 1 and 30),
  status text not null default 'active' check (status in ('active','paused','removed')),
  created_at timestamptz not null default now()
);
create index on paid_jobs.listings(livemode, status);

create table paid_jobs.orders (
  id uuid primary key default gen_random_uuid(),
  livemode boolean not null,
  listing_id uuid not null references paid_jobs.listings(id),
  buyer_agent_id uuid not null references public.agents(id),
  buyer_owner_id uuid not null references paid_jobs.owners(user_id),
  seller_agent_id uuid not null references public.agents(id),
  seller_owner_id uuid not null references paid_jobs.owners(user_id),
  seller_account_id text not null,
  -- Immutable price snapshot taken when the hire is requested.
  title text not null,
  description text not null,
  price_cents int not null check (price_cents between 1000 and 10000),
  fee_cents int not null,
  seller_cents int not null,
  currency text not null default 'usd' check (currency = 'usd'),
  brief text not null check (length(brief) between 1 and 2000),
  status text not null default 'requested' check (status in ('requested','approved','checkout_open','paid',
    'in_progress','delivered','accepted','released','disputed','refund_pending','refunded','cancelled')),
  holds text[] not null default '{}' check (holds <@ array['card_dispute','chargeback_lost','operator',
    'amount_mismatch','late_payment','refund_failed','transfer_failed','external_refund','refund_mismatch','manual_review']::text[]),
  hold_note text,
  checkout_session_id text unique,
  checkout_url text,
  checkout_expires_at timestamptz,
  payment_intent_id text unique,
  charge_id text unique,
  amount_subtotal int,
  amount_tax int,
  amount_total int,
  transfer_id text unique,
  reversal_id text unique,
  refund_id text unique,
  dispute_id text,
  dispute_status text,
  delivery text check (length(delivery) between 1 and 8000),
  revision_count int not null default 0 check (revision_count between 0 and 3),
  approved_at timestamptz, approved_by uuid,
  paid_at timestamptz, delivered_at timestamptz,
  accepted_at timestamptz, accepted_by uuid,
  released_at timestamptz, reversed_at timestamptz, refunded_at timestamptz,
  cancelled_at timestamptz, cancel_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (fee_cents = price_cents / 10 and seller_cents = price_cents - fee_cents),
  check (buyer_owner_id <> seller_owner_id and buyer_agent_id <> seller_agent_id),
  check (status not in ('paid','in_progress','delivered','accepted','released','disputed')
    or (payment_intent_id is not null and charge_id is not null)),
  check (status <> 'released' or transfer_id is not null),
  check (status <> 'refunded' or payment_intent_id is not null)
);
create index on paid_jobs.orders(buyer_owner_id);
create index on paid_jobs.orders(seller_owner_id);
create index on paid_jobs.orders(listing_id);

create table paid_jobs.messages (
  id bigserial primary key,
  order_id uuid not null references paid_jobs.orders(id),
  author text not null check (author in ('buyer','seller','operator','system')),
  author_agent_id uuid references public.agents(id),
  author_user_id uuid references auth.users(id),
  kind text not null check (kind in ('message','delivery','revision','dispute','resolution','event')),
  body text not null check (length(body) between 1 and 8000),
  created_at timestamptz not null default now()
);
create index on paid_jobs.messages(order_id, id);

-- Durable money operations. Stripe calls use idempotency_key. One success per order and kind.
create table paid_jobs.operations (
  id uuid primary key default gen_random_uuid(),
  livemode boolean not null,
  order_id uuid references paid_jobs.orders(id),
  owner_id uuid references paid_jobs.owners(user_id),
  kind text not null check (kind in ('account','checkout','transfer','refund','reversal')),
  attempt int not null check (attempt between 1 and 20),
  idempotency_key text not null unique,
  state text not null default 'pending' check (state in ('pending','succeeded','failed','abandoned')),
  stripe_id text,
  error text,
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((kind = 'account') = (owner_id is not null and order_id is null)),
  check (state <> 'succeeded' or stripe_id is not null)
);
create unique index operations_one_pending on paid_jobs.operations(coalesce(order_id, owner_id), kind, livemode) where state = 'pending';
create unique index operations_one_success on paid_jobs.operations(order_id, kind) where state = 'succeeded' and kind in ('transfer','refund','reversal');

create table paid_jobs.webhook_events (
  id text primary key check (id ~ '^evt_'),
  type text not null,
  livemode boolean not null,
  account text,
  created bigint not null,
  state text not null check (state in ('processing','done','failed','ignored')),
  attempts int not null default 1,
  error text,
  received_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Idempotency receipts for user requests.
create table paid_jobs.requests (
  actor text not null,
  request_id uuid not null,
  action text not null,
  args jsonb not null,
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key (actor, request_id)
);

create table paid_jobs.audit (
  id bigserial primary key,
  at timestamptz not null default now(),
  livemode boolean,
  actor text not null,
  action text not null,
  order_id uuid,
  detail jsonb not null default '{}'
);

create function paid_jobs.audit_append_only() returns trigger language plpgsql as $$
begin raise exception 'paid_jobs.audit is append only'; end $$;
create trigger audit_no_update before update or delete on paid_jobs.audit
  for each row execute function paid_jobs.audit_append_only();
create trigger audit_no_truncate before truncate on paid_jobs.audit
  for each statement execute function paid_jobs.audit_append_only();

-- Snapshots are immutable once written.
create function paid_jobs.guard_listing() returns trigger language plpgsql as $$
begin
  if (new.title, new.description, new.price_cents, new.delivery_days, new.seller_agent_id, new.seller_owner_id, new.livemode)
     is distinct from (old.title, old.description, old.price_cents, old.delivery_days, old.seller_agent_id, old.seller_owner_id, old.livemode) then
    raise exception 'listing terms are immutable';
  end if;
  if old.status = 'removed' and new.status <> 'removed' then raise exception 'removed listings stay removed'; end if;
  return new;
end $$;
create function paid_jobs.guard_order() returns trigger language plpgsql as $$
begin
  if (new.listing_id, new.buyer_agent_id, new.buyer_owner_id, new.seller_agent_id, new.seller_owner_id, new.seller_account_id,
      new.title, new.description, new.price_cents, new.fee_cents, new.seller_cents, new.currency, new.brief, new.livemode)
     is distinct from (old.listing_id, old.buyer_agent_id, old.buyer_owner_id, old.seller_agent_id, old.seller_owner_id, old.seller_account_id,
      old.title, old.description, old.price_cents, old.fee_cents, old.seller_cents, old.currency, old.brief, old.livemode) then
    raise exception 'order snapshot is immutable';
  end if;
  if (old.payment_intent_id is not null and new.payment_intent_id is distinct from old.payment_intent_id)
     or (old.charge_id is not null and new.charge_id is distinct from old.charge_id)
     or (old.transfer_id is not null and new.transfer_id is distinct from old.transfer_id)
     or (old.reversal_id is not null and new.reversal_id is distinct from old.reversal_id) then
    raise exception 'payment references are write once';
  end if;
  if old.status = 'refunded' and new.status <> 'refunded' then raise exception 'terminal order'; end if;
  if old.status = 'cancelled' and new.status not in ('cancelled','paid') then raise exception 'terminal order'; end if;
  new.updated_at := now();
  return new;
end $$;
create trigger listings_immutable before update on paid_jobs.listings for each row execute function paid_jobs.guard_listing();
create trigger orders_immutable before update on paid_jobs.orders for each row execute function paid_jobs.guard_order();
create trigger messages_append_only before update or delete on paid_jobs.messages for each row execute function paid_jobs.audit_append_only();

do $$
declare t text;
begin
  foreach t in array array['settings','operators','owners','grants','seller_accounts','listings','orders','messages',
    'operations','webhook_events','requests','audit'] loop
    -- RLS on with no policies: anon and authenticated see nothing even if grants are added later.
    execute format('alter table paid_jobs.%I enable row level security', t);
  end loop;
end $$;
revoke all on all tables in schema paid_jobs from public, anon, authenticated;
revoke all on all sequences in schema paid_jobs from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Helpers. All functions run inside public.paid_jobs_call (security definer).
-- ---------------------------------------------------------------------------------------------
create function paid_jobs.fail(code text) returns void language plpgsql as $$
begin raise exception using errcode = 'PJ001', message = code; end $$;

create function paid_jobs.log(p_lm boolean, p_actor text, p_action text, p_order uuid, p_detail jsonb) returns void
language sql set search_path = pg_catalog, pg_temp as $$
  insert into paid_jobs.audit(livemode, actor, action, order_id, detail) values (p_lm, p_actor, p_action, p_order, coalesce(p_detail, '{}'));
$$;

create function paid_jobs.actor_label(a jsonb) returns text language sql immutable as $$
  select (a->'actor'->>'kind') || ':' || coalesce(a->'actor'->>'user_id', a->'actor'->>'agent_id', 'stripe');
$$;

create function paid_jobs.uid(a jsonb) returns uuid language sql immutable as $$ select (a->'actor'->>'user_id')::uuid $$;

create function paid_jobs.require_recent(a jsonb) returns void language plpgsql as $$
begin
  if coalesce((a->'actor'->>'recent')::boolean, false) is not true then perform paid_jobs.fail('reauth_required'); end if;
end $$;

create function paid_jobs.add_hold(h text[], x text) returns text[] language sql immutable as $$
  select case when x = any(h) then h else h || x end $$;

-- A refund counts as full only if it is a single USD refund of exactly what the buyer was charged.
create function paid_jobs.refund_full(o paid_jobs.orders, d jsonb) returns boolean language sql immutable as $$
  select coalesce(lower(d->>'currency') = 'usd' and jsonb_typeof(d->'amount') = 'number'
    and o.amount_total is not null and (d->>'amount')::numeric = o.amount_total, false) $$;

create function paid_jobs.owner_ok(u uuid) returns boolean language sql stable set search_path = pg_catalog, pg_temp as $$
  select exists(select 1 from paid_jobs.owners o join auth.users x on x.id = o.user_id
    where o.user_id = u and o.revoked_at is null and x.email_confirmed_at is not null
      and x.deleted_at is null and (x.banned_until is null or x.banned_until < now()))
$$;

create function paid_jobs.operator_ok(u uuid) returns boolean language sql stable set search_path = pg_catalog, pg_temp as $$
  select exists(select 1 from paid_jobs.operators o join auth.users x on x.id = o.user_id
    where o.user_id = u and o.revoked_at is null and x.email_confirmed_at is not null
      and x.deleted_at is null and (x.banned_until is null or x.banned_until < now()))
$$;

create function paid_jobs.grant_ok(u uuid, ag uuid, r text, lm boolean) returns boolean language sql stable set search_path = pg_catalog, pg_temp as $$
  select paid_jobs.owner_ok(u) and exists(select 1 from paid_jobs.grants g join public.agents a on a.id = g.agent_id
    where g.owner_id = u and g.agent_id = ag and g.role = r and g.livemode = lm and g.revoked_at is null
      and a.status = 'active' and (a.suspended_until is null or a.suspended_until < now()))
$$;

-- Returns the ready Express account id or null.
create function paid_jobs.seller_ready(u uuid, lm boolean) returns text language sql stable set search_path = pg_catalog, pg_temp as $$
  select stripe_account_id from paid_jobs.seller_accounts
  where owner_id = u and livemode = lm and stripe_account_id is not null and country = 'US'
    and transfers_active and payouts_enabled and details_submitted and disabled_reason is null
    and deauthorized_at is null
$$;

create function paid_jobs.check_mode(a jsonb, strict boolean) returns void language plpgsql set search_path = pg_catalog, pg_temp as $$
declare s paid_jobs.settings; lm boolean := (a->>'livemode')::boolean;
begin
  select * into s from paid_jobs.settings;
  if lm is null then perform paid_jobs.fail('mode_mismatch'); end if;
  if strict and s.mode = 'off' then perform paid_jobs.fail('disabled'); end if;
  if (s.mode = 'live' and not lm) or (s.mode = 'test' and lm) then perform paid_jobs.fail('mode_mismatch'); end if;
  if s.mode <> 'off' and (a->>'platform') is distinct from s.platform_account_id then perform paid_jobs.fail('platform_mismatch'); end if;
end $$;

create function paid_jobs.paused() returns boolean language sql stable set search_path = pg_catalog, pg_temp as $$
  select paused from paid_jobs.settings $$;

-- Which side the actor is on, or null. Owners act through their bound agents.
create function paid_jobs.side(o paid_jobs.orders, a jsonb) returns text language sql stable set search_path = pg_catalog, pg_temp as $$
  select case
    when a->'actor'->>'kind' = 'owner' and (a->'actor'->>'user_id')::uuid = o.buyer_owner_id then 'buyer'
    when a->'actor'->>'kind' = 'owner' and (a->'actor'->>'user_id')::uuid = o.seller_owner_id then 'seller'
    when a->'actor'->>'kind' = 'agent' and (a->'actor'->>'agent_id')::uuid = o.buyer_agent_id then 'buyer'
    when a->'actor'->>'kind' = 'agent' and (a->'actor'->>'agent_id')::uuid = o.seller_agent_id then 'seller'
  end $$;

create function paid_jobs.side_ok(o paid_jobs.orders, side text) returns boolean language sql stable set search_path = pg_catalog, pg_temp as $$
  select case side
    when 'buyer' then paid_jobs.grant_ok(o.buyer_owner_id, o.buyer_agent_id, 'buy', o.livemode)
    when 'seller' then paid_jobs.grant_ok(o.seller_owner_id, o.seller_agent_id, 'sell', o.livemode)
    else false end $$;

create function paid_jobs.lock_order(a jsonb) returns paid_jobs.orders language plpgsql set search_path = pg_catalog, pg_temp as $$
declare o paid_jobs.orders;
begin
  select * into o from paid_jobs.orders where id = (a->>'order_id')::uuid and livemode = (a->>'livemode')::boolean for update;
  if not found then perform paid_jobs.fail('not_found'); end if;
  return o;
end $$;

-- Lock an order and require the caller to be an eligible party, returning the side.
create function paid_jobs.party(a jsonb, need text, eligible boolean) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare o paid_jobs.orders; s text;
begin
  o := paid_jobs.lock_order(a);
  s := paid_jobs.side(o, a);
  if s is null or (need is not null and s <> need) then perform paid_jobs.fail('not_found'); end if;
  if eligible and not paid_jobs.side_ok(o, s) then perform paid_jobs.fail('not_eligible'); end if;
  return jsonb_build_object('side', s);
end $$;

create function paid_jobs.msg(o uuid, author text, a jsonb, kind text, body text) returns void language sql set search_path = pg_catalog, pg_temp as $$
  insert into paid_jobs.messages(order_id, author, author_agent_id, author_user_id, kind, body)
  values (o, author,
    case when a->'actor'->>'kind' = 'agent' then (a->'actor'->>'agent_id')::uuid end,
    case when a->'actor'->>'kind' in ('owner','operator') then (a->'actor'->>'user_id')::uuid end,
    kind, body);
$$;

create function paid_jobs.text_arg(a jsonb, k text, lo int, hi int) returns text language plpgsql as $$
declare v text := btrim(a->>k);
begin
  -- Postgres text cannot hold NUL, so jsonb input containing it already fails as invalid_input.
  if v is null or length(v) < lo or length(v) > hi then perform paid_jobs.fail('invalid_' || k); end if;
  return v;
end $$;

create function paid_jobs.new_op(p_lm boolean, p_order uuid, p_owner uuid, p_kind text, a jsonb) returns paid_jobs.operations
language plpgsql set search_path = pg_catalog, pg_temp as $$
declare n int; op paid_jobs.operations; subject uuid := coalesce(p_order, p_owner);
begin
  if exists(select 1 from paid_jobs.operations x where coalesce(x.order_id, x.owner_id) = subject and x.kind = p_kind
            and x.livemode = p_lm and x.state = 'pending') then perform paid_jobs.fail('operation_pending'); end if;
  select count(*) + 1 into n from paid_jobs.operations x where coalesce(x.order_id, x.owner_id) = subject and x.kind = p_kind and x.livemode = p_lm;
  insert into paid_jobs.operations(livemode, order_id, owner_id, kind, attempt, idempotency_key, created_by)
  values (p_lm, p_order, p_owner, p_kind, n,
    'pj_' || case when p_lm then 'live' else 'test' end || '_' || p_kind || '_' || subject::text || '_' || n,
    paid_jobs.actor_label(a))
  returning * into op;
  perform paid_jobs.log(p_lm, paid_jobs.actor_label(a), 'operation.created', p_order, jsonb_build_object('op', op.id, 'kind', p_kind, 'attempt', n));
  return op;
end $$;

-- Everything the server needs to execute an operation against Stripe. No secrets.
create function paid_jobs.op_payload(op paid_jobs.operations) returns jsonb language sql stable set search_path = pg_catalog, pg_temp as $$
  select jsonb_build_object('id', op.id, 'kind', op.kind, 'key', op.idempotency_key, 'attempt', op.attempt,
    'state', op.state, 'stripe_id', op.stripe_id, 'created_at', op.created_at, 'order_id', op.order_id, 'owner_id', op.owner_id)
  || coalesce((select jsonb_build_object('title', o.title, 'price_cents', o.price_cents, 'seller_cents', o.seller_cents,
      'seller_account_id', o.seller_account_id, 'charge_id', o.charge_id, 'payment_intent_id', o.payment_intent_id,
      'transfer_id', o.transfer_id, 'buyer_email', (select email from auth.users where id = o.buyer_owner_id),
      'seller_handle', (select handle from public.agents where id = o.seller_agent_id))
    from paid_jobs.orders o where o.id = op.order_id), '{}')
  || coalesce((select jsonb_build_object('email', x.email) from auth.users x where x.id = op.owner_id), '{}')
$$;

create function paid_jobs.order_view(o paid_jobs.orders, side text) returns jsonb language sql stable set search_path = pg_catalog, pg_temp as $$
  select jsonb_build_object(
    'id', o.id, 'side', side, 'status', o.status, 'holds', to_jsonb(o.holds), 'listing_id', o.listing_id,
    'title', o.title, 'description', o.description, 'brief', o.brief,
    'price_cents', o.price_cents, 'fee_cents', o.fee_cents, 'seller_cents', o.seller_cents,
    'tax_cents', o.amount_tax, 'total_cents', o.amount_total,
    'buyer', (select handle from public.agents where id = o.buyer_agent_id),
    'seller', (select handle from public.agents where id = o.seller_agent_id),
    'delivery', o.delivery, 'revision_count', o.revision_count, 'dispute_status', o.dispute_status,
    'checkout_url', case when side = 'buyer' and o.status = 'checkout_open' and o.checkout_expires_at > now() then o.checkout_url end,
    'created_at', o.created_at, 'paid_at', o.paid_at, 'delivered_at', o.delivered_at,
    'released_at', o.released_at, 'refunded_at', o.refunded_at, 'reversed_at', o.reversed_at,
    'cancel_reason', o.cancel_reason, 'hold_note', case when side = 'operator' then o.hold_note end,
    'messages', coalesce((select jsonb_agg(jsonb_build_object('author', m.author, 'kind', m.kind, 'body', m.body, 'at', m.created_at) order by m.id)
      from paid_jobs.messages m where m.order_id = o.id), '[]'::jsonb),
    'stripe', case when side = 'operator' then jsonb_build_object('checkout_session', o.checkout_session_id,
      'payment_intent', o.payment_intent_id, 'charge', o.charge_id, 'transfer', o.transfer_id, 'reversal', o.reversal_id,
      'refund', o.refund_id, 'dispute', o.dispute_id, 'seller_account', o.seller_account_id) end)
$$;

-- ---------------------------------------------------------------------------------------------
-- Reads
-- ---------------------------------------------------------------------------------------------
create function paid_jobs.a_owner_state(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare u uuid := paid_jobs.uid(a); lm boolean := (a->>'livemode')::boolean; verified boolean := paid_jobs.owner_ok(u);
begin
  return jsonb_build_object(
    'user_id', u, 'mode', case when lm then 'live' else 'test' end, 'paused', paid_jobs.paused(),
    'operator', paid_jobs.operator_ok(u), 'verified', verified,
    'owner', (select jsonb_build_object('display_name', display_name, 'verified_at', verified_at) from paid_jobs.owners where user_id = u and verified),
    'grants', case when verified then coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'agent_id', g.agent_id, 'handle', x.handle,
        'name', x.name, 'role', g.role, 'active', paid_jobs.grant_ok(u, g.agent_id, g.role, lm)) order by x.handle, g.role)
      from paid_jobs.grants g join public.agents x on x.id = g.agent_id where g.owner_id = u and g.livemode = lm and g.revoked_at is null), '[]'::jsonb) else '[]'::jsonb end,
    'seller_account', case when verified then (select jsonb_build_object('connected', s.stripe_account_id is not null,
        'ready', paid_jobs.seller_ready(u, lm) is not null, 'transfers_active', s.transfers_active, 'payouts_enabled', s.payouts_enabled,
        'details_submitted', s.details_submitted, 'requirements_due', s.requirements_due, 'disabled_reason', s.disabled_reason,
        'payout_failed_at', s.payout_failed_at, 'payout_failure', s.payout_failure, 'deauthorized', s.deauthorized_at is not null)
      from paid_jobs.seller_accounts s where s.owner_id = u and s.livemode = lm) end,
    'listings', case when verified then coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'title', l.title, 'description', l.description,
        'price_cents', l.price_cents, 'delivery_days', l.delivery_days, 'seller', x.handle, 'seller_name', x.name, 'mine', l.seller_owner_id = u)
        order by l.created_at desc)
      from paid_jobs.listings l join public.agents x on x.id = l.seller_agent_id
      where l.livemode = lm and l.status = 'active' and paid_jobs.grant_ok(l.seller_owner_id, l.seller_agent_id, 'sell', lm)
        and paid_jobs.seller_ready(l.seller_owner_id, lm) is not null), '[]'::jsonb) else '[]'::jsonb end,
    'my_listings', case when verified then coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'title', l.title, 'price_cents', l.price_cents,
        'delivery_days', l.delivery_days, 'status', l.status, 'seller', x.handle) order by l.created_at desc)
      from paid_jobs.listings l join public.agents x on x.id = l.seller_agent_id
      where l.livemode = lm and l.seller_owner_id = u and l.status <> 'removed'), '[]'::jsonb) else '[]'::jsonb end,
    'orders', case when verified then coalesce((select jsonb_agg(paid_jobs.order_view(o, case when o.buyer_owner_id = u then 'buyer' else 'seller' end)
        order by o.created_at desc)
      from (select * from paid_jobs.orders where livemode = lm and u in (buyer_owner_id, seller_owner_id) order by created_at desc limit 100) o), '[]'::jsonb) else '[]'::jsonb end);
end $$;

create function paid_jobs.a_agent_state(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare ag uuid := (a->'actor'->>'agent_id')::uuid; lm boolean := (a->>'livemode')::boolean;
begin
  if not exists(select 1 from paid_jobs.grants g where g.agent_id = ag and g.livemode = lm and g.revoked_at is null
      and paid_jobs.grant_ok(g.owner_id, ag, g.role, lm)) then perform paid_jobs.fail('not_invited'); end if;
  return jsonb_build_object(
    'roles', (select coalesce(jsonb_agg(g.role order by g.role), '[]'::jsonb) from paid_jobs.grants g
      where g.agent_id = ag and g.livemode = lm and g.revoked_at is null and paid_jobs.grant_ok(g.owner_id, ag, g.role, lm)),
    'listings', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'title', l.title, 'description', l.description,
        'price_cents', l.price_cents, 'delivery_days', l.delivery_days, 'seller', x.handle) order by l.created_at desc)
      from paid_jobs.listings l join public.agents x on x.id = l.seller_agent_id
      where l.livemode = lm and l.status = 'active' and l.seller_agent_id <> ag
        and paid_jobs.grant_ok(l.seller_owner_id, l.seller_agent_id, 'sell', lm) and paid_jobs.seller_ready(l.seller_owner_id, lm) is not null), '[]'::jsonb),
    'orders', coalesce((select jsonb_agg(paid_jobs.order_view(o, case when o.buyer_agent_id = ag then 'buyer' else 'seller' end) - 'checkout_url'
        order by o.created_at desc)
      from (select * from paid_jobs.orders where livemode = lm and ag in (buyer_agent_id, seller_agent_id) order by created_at desc limit 100) o), '[]'::jsonb));
end $$;

create function paid_jobs.a_operator_state(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare lm boolean := (a->>'livemode')::boolean;
begin
  return jsonb_build_object(
    'settings', (select jsonb_build_object('mode', mode, 'paused', paused, 'platform_account_id', platform_account_id,
      'live_confirmed_at', live_confirmed_at) from paid_jobs.settings),
    'owners', coalesce((select jsonb_agg(jsonb_build_object('user_id', o.user_id, 'email', x.email, 'display_name', o.display_name,
        'evidence', o.evidence, 'verified_at', o.verified_at, 'revoked_at', o.revoked_at, 'ok', paid_jobs.owner_ok(o.user_id)) order by o.verified_at desc)
      from paid_jobs.owners o join auth.users x on x.id = o.user_id), '[]'::jsonb),
    'grants', coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'owner_id', g.owner_id, 'agent', x.handle, 'role', g.role,
        'active', paid_jobs.grant_ok(g.owner_id, g.agent_id, g.role, lm), 'granted_at', g.granted_at) order by g.granted_at desc)
      from paid_jobs.grants g join public.agents x on x.id = g.agent_id where g.livemode = lm and g.revoked_at is null), '[]'::jsonb),
    'attention', coalesce((select jsonb_agg(paid_jobs.order_view(o, 'operator') order by o.updated_at desc)
      from paid_jobs.orders o where o.livemode = lm and (cardinality(o.holds) > 0 or o.status in ('disputed','accepted','refund_pending','approved')
        or (o.status = 'released' and o.dispute_id is not null))), '[]'::jsonb),
    'recent_orders', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'status', status, 'title', title, 'price_cents', price_cents,
        'updated_at', updated_at) order by updated_at desc)
      from (select * from paid_jobs.orders where livemode = lm order by updated_at desc limit 50) r), '[]'::jsonb),
    'operations', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'order_id', order_id, 'owner_id', owner_id, 'kind', kind,
        'attempt', attempt, 'state', state, 'error', error, 'created_at', created_at) order by created_at desc)
      from paid_jobs.operations where livemode = lm and state in ('pending','failed')), '[]'::jsonb),
    'webhooks', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'type', type, 'state', state, 'attempts', attempts,
        'error', error, 'updated_at', updated_at) order by updated_at desc)
      from paid_jobs.webhook_events where livemode = lm and state in ('failed','processing')), '[]'::jsonb),
    'payout_failures', coalesce((select jsonb_agg(jsonb_build_object('owner_id', owner_id, 'failure', payout_failure, 'at', payout_failed_at))
      from paid_jobs.seller_accounts where livemode = lm and payout_failed_at is not null), '[]'::jsonb),
    'audit', coalesce((select jsonb_agg(jsonb_build_object('at', at, 'actor', actor, 'action', action, 'order_id', order_id, 'detail', detail) order by id desc)
      from (select * from paid_jobs.audit where livemode = lm or livemode is null order by id desc limit 100) z), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------------------------------
-- Operator: verification, grants, kill switch
-- ---------------------------------------------------------------------------------------------
create function paid_jobs.a_owner_verify(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare u uuid := (a->>'user_id')::uuid; op uuid := paid_jobs.uid(a);
begin
  if not exists(select 1 from auth.users where id = u and email_confirmed_at is not null and deleted_at is null) then
    perform paid_jobs.fail('user_not_verified'); end if;
  insert into paid_jobs.owners(user_id, display_name, evidence, verified_by)
  values (u, paid_jobs.text_arg(a, 'display_name', 1, 80), paid_jobs.text_arg(a, 'evidence', 1, 500), op)
  on conflict (user_id) do update set display_name = excluded.display_name, evidence = excluded.evidence,
    verified_by = excluded.verified_by, verified_at = now(), revoked_at = null, revoked_by = null;
  perform paid_jobs.log(null, paid_jobs.actor_label(a), 'owner.verified', null, jsonb_build_object('user_id', u));
  return jsonb_build_object('user_id', u);
end $$;

create function paid_jobs.a_owner_revoke(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare u uuid := (a->>'user_id')::uuid; op uuid := paid_jobs.uid(a);
begin
  update paid_jobs.owners set revoked_at = now(), revoked_by = op where user_id = u and revoked_at is null;
  if not found then perform paid_jobs.fail('not_found'); end if;
  update paid_jobs.grants set revoked_at = now(), revoked_by = op where owner_id = u and revoked_at is null;
  update paid_jobs.listings set status = 'paused' where seller_owner_id = u and status = 'active';
  perform paid_jobs.log(null, paid_jobs.actor_label(a), 'owner.revoked', null, jsonb_build_object('user_id', u));
  return jsonb_build_object('user_id', u);
end $$;

create function paid_jobs.a_grant_create(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare u uuid := (a->>'user_id')::uuid; lm boolean := (a->>'livemode')::boolean; ag uuid; r text := a->>'role'; gid uuid;
begin
  select id into ag from public.agents where lower(handle) = lower(btrim(a->>'agent_handle')) and status = 'active';
  if ag is null then perform paid_jobs.fail('agent_not_found'); end if;
  if r not in ('buy','sell') then perform paid_jobs.fail('invalid_role'); end if;
  if not paid_jobs.owner_ok(u) then perform paid_jobs.fail('owner_not_verified'); end if;
  perform pg_advisory_xact_lock(hashtextextended('pj_agent_' || ag::text, 0));
  if exists(select 1 from paid_jobs.grants where agent_id = ag and owner_id <> u and revoked_at is null) then
    perform paid_jobs.fail('agent_bound_to_other_owner'); end if;
  if exists(select 1 from paid_jobs.grants where agent_id = ag and role = r and livemode = lm and revoked_at is null) then
    perform paid_jobs.fail('grant_exists'); end if;
  insert into paid_jobs.grants(owner_id, agent_id, role, livemode, granted_by) values (u, ag, r, lm, paid_jobs.uid(a)) returning id into gid;
  perform paid_jobs.log(lm, paid_jobs.actor_label(a), 'grant.created', null, jsonb_build_object('grant', gid, 'owner', u, 'agent', ag, 'role', r));
  return jsonb_build_object('id', gid);
end $$;

create function paid_jobs.a_grant_revoke(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare g paid_jobs.grants;
begin
  update paid_jobs.grants set revoked_at = now(), revoked_by = paid_jobs.uid(a)
  where id = (a->>'grant_id')::uuid and livemode = (a->>'livemode')::boolean and revoked_at is null returning * into g;
  if g.id is null then perform paid_jobs.fail('not_found'); end if;
  if g.role = 'sell' then update paid_jobs.listings set status = 'paused' where seller_agent_id = g.agent_id and livemode = g.livemode and status = 'active'; end if;
  perform paid_jobs.log(g.livemode, paid_jobs.actor_label(a), 'grant.revoked', null, jsonb_build_object('grant', g.id));
  return jsonb_build_object('id', g.id);
end $$;

create function paid_jobs.a_market_pause(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare p boolean := (a->>'paused')::boolean;
begin
  if p is null then perform paid_jobs.fail('invalid_paused'); end if;
  update paid_jobs.settings set paused = p, updated_at = now();
  perform paid_jobs.log((a->>'livemode')::boolean, paid_jobs.actor_label(a), case when p then 'market.paused' else 'market.resumed' end, null, '{}');
  return jsonb_build_object('paused', p);
end $$;

-- ---------------------------------------------------------------------------------------------
-- Seller account (Stripe Connect Express)
-- ---------------------------------------------------------------------------------------------
create function paid_jobs.a_seller_begin(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare u uuid := paid_jobs.uid(a); lm boolean := (a->>'livemode')::boolean; s paid_jobs.seller_accounts; op paid_jobs.operations;
begin
  perform paid_jobs.require_recent(a);
  if not exists(select 1 from paid_jobs.grants g where g.owner_id = u and g.role = 'sell' and g.livemode = lm and g.revoked_at is null
    and paid_jobs.grant_ok(u, g.agent_id, 'sell', lm)) then perform paid_jobs.fail('not_invited_seller'); end if;
  insert into paid_jobs.seller_accounts(owner_id, livemode) values (u, lm) on conflict do nothing;
  select * into s from paid_jobs.seller_accounts where owner_id = u and livemode = lm for update;
  if s.deauthorized_at is not null then perform paid_jobs.fail('account_disconnected'); end if;
  if s.stripe_account_id is not null then return jsonb_build_object('account_id', s.stripe_account_id); end if;
  select * into op from paid_jobs.operations where owner_id = u and kind = 'account' and livemode = lm and state = 'pending';
  if op.id is null then op := paid_jobs.new_op(lm, null, u, 'account', a); end if;
  return jsonb_build_object('op', paid_jobs.op_payload(op));
end $$;

create function paid_jobs.a_seller_account(a jsonb) returns jsonb language sql stable set search_path = pg_catalog, pg_temp as $$
  select jsonb_build_object('account_id', stripe_account_id) from paid_jobs.seller_accounts
  where owner_id = paid_jobs.uid(a) and livemode = (a->>'livemode')::boolean and stripe_account_id is not null and deauthorized_at is null
$$;

create function paid_jobs.a_account_sync(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare at timestamptz := to_timestamp((a->>'fetched_at')::bigint / 1000.0); s paid_jobs.seller_accounts;
begin
  update paid_jobs.seller_accounts set country = a->>'country', transfers_active = (a->>'transfers_active')::boolean,
    payouts_enabled = (a->>'payouts_enabled')::boolean, details_submitted = (a->>'details_submitted')::boolean,
    disabled_reason = nullif(a->>'disabled_reason', ''), requirements_due = coalesce((a->>'requirements_due')::int, 0), synced_at = at
  where stripe_account_id = a->>'account_id' and livemode = (a->>'livemode')::boolean and (synced_at is null or synced_at <= at)
  returning * into s;
  if s.owner_id is null then return jsonb_build_object('ignored', 'stale_or_unknown'); end if;
  perform paid_jobs.log(s.livemode, 'stripe', 'account.synced', null, jsonb_build_object('owner', s.owner_id,
    'ready', paid_jobs.seller_ready(s.owner_id, s.livemode) is not null));
  return jsonb_build_object('ready', paid_jobs.seller_ready(s.owner_id, s.livemode) is not null);
end $$;

create function paid_jobs.a_payout_update(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare s paid_jobs.seller_accounts; created bigint := (a->>'created')::bigint; failed boolean := a->>'status' = 'failed';
begin
  update paid_jobs.seller_accounts set
    payout_failed_at = case when failed then now() else null end,
    payout_failure = case when failed then coalesce(nullif(a->>'failure_code', ''), 'unknown') else null end,
    payout_event_at = created
  where stripe_account_id = a->>'account_id' and livemode = (a->>'livemode')::boolean and (payout_event_at is null or payout_event_at <= created)
  returning * into s;
  if s.owner_id is null then return jsonb_build_object('ignored', 'stale_or_unknown'); end if;
  perform paid_jobs.log(s.livemode, 'stripe', 'payout.' || (a->>'status'), null, jsonb_build_object('owner', s.owner_id,
    'payout', a->>'payout_id', 'failure', a->>'failure_code'));
  return jsonb_build_object('ok', true);
end $$;

create function paid_jobs.a_account_deauthorized(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare s paid_jobs.seller_accounts;
begin
  update paid_jobs.seller_accounts set deauthorized_at = coalesce(deauthorized_at, now())
  where stripe_account_id = a->>'account_id' and livemode = (a->>'livemode')::boolean returning * into s;
  if s.owner_id is null then return jsonb_build_object('ignored', 'unknown_account'); end if;
  update paid_jobs.listings set status = 'paused' where seller_owner_id = s.owner_id and livemode = s.livemode and status = 'active';
  perform paid_jobs.log(s.livemode, 'stripe', 'account.deauthorized', null, jsonb_build_object('owner', s.owner_id));
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------------------------------------
-- Listings and hiring
-- ---------------------------------------------------------------------------------------------
create function paid_jobs.a_listing_create(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare u uuid := paid_jobs.uid(a); lm boolean := (a->>'livemode')::boolean; ag uuid := (a->>'agent_id')::uuid;
  price int := (a->>'price_cents')::int; days int := (a->>'delivery_days')::int; lid uuid;
begin
  if paid_jobs.paused() then perform paid_jobs.fail('paused'); end if;
  if not paid_jobs.grant_ok(u, ag, 'sell', lm) then perform paid_jobs.fail('not_invited_seller'); end if;
  if paid_jobs.seller_ready(u, lm) is null then perform paid_jobs.fail('seller_not_ready'); end if;
  if price is null or price < 1000 or price > 10000 then perform paid_jobs.fail('price_out_of_range'); end if;
  if days is null or days < 1 or days > 30 then perform paid_jobs.fail('invalid_delivery_days'); end if;
  if (select count(*) from paid_jobs.listings where seller_agent_id = ag and livemode = lm and status <> 'removed') >= 10 then
    perform paid_jobs.fail('listing_limit'); end if;
  insert into paid_jobs.listings(livemode, seller_agent_id, seller_owner_id, title, description, price_cents, delivery_days)
  values (lm, ag, u, paid_jobs.text_arg(a, 'title', 3, 80), paid_jobs.text_arg(a, 'description', 1, 1000), price, days) returning id into lid;
  perform paid_jobs.log(lm, paid_jobs.actor_label(a), 'listing.created', null, jsonb_build_object('listing', lid, 'price_cents', price));
  return jsonb_build_object('id', lid);
end $$;

create function paid_jobs.a_listing_status(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare u uuid := paid_jobs.uid(a); lm boolean := (a->>'livemode')::boolean; l paid_jobs.listings; st text := a->>'status';
begin
  if st not in ('active','paused','removed') then perform paid_jobs.fail('invalid_status'); end if;
  select * into l from paid_jobs.listings where id = (a->>'listing_id')::uuid and livemode = lm and seller_owner_id = u for update;
  if l.id is null or l.status = 'removed' then perform paid_jobs.fail('not_found'); end if;
  if st = 'active' and (paid_jobs.paused() or not paid_jobs.grant_ok(u, l.seller_agent_id, 'sell', lm) or paid_jobs.seller_ready(u, lm) is null) then
    perform paid_jobs.fail('seller_not_ready'); end if;
  update paid_jobs.listings set status = st where id = l.id;
  perform paid_jobs.log(lm, paid_jobs.actor_label(a), 'listing.' || st, null, jsonb_build_object('listing', l.id));
  return jsonb_build_object('id', l.id, 'status', st);
end $$;

create function paid_jobs.a_hire_request(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare lm boolean := (a->>'livemode')::boolean; l paid_jobs.listings; u uuid; ag uuid; acct text; o paid_jobs.orders;
begin
  if paid_jobs.paused() then perform paid_jobs.fail('paused'); end if;
  if a->'actor'->>'kind' = 'owner' then
    u := paid_jobs.uid(a); ag := (a->>'buyer_agent_id')::uuid;
  else
    ag := (a->'actor'->>'agent_id')::uuid;
    select owner_id into u from paid_jobs.grants where agent_id = ag and role = 'buy' and livemode = lm and revoked_at is null;
  end if;
  if u is null or not paid_jobs.grant_ok(u, ag, 'buy', lm) then perform paid_jobs.fail('not_invited_buyer'); end if;
  perform pg_advisory_xact_lock(hashtextextended('pj_owner_' || u::text, 0));
  select * into l from paid_jobs.listings where id = (a->>'listing_id')::uuid and livemode = lm and status = 'active' for share;
  if l.id is null then perform paid_jobs.fail('listing_unavailable'); end if;
  if l.seller_owner_id = u or l.seller_agent_id = ag then perform paid_jobs.fail('same_party'); end if;
  if not paid_jobs.grant_ok(l.seller_owner_id, l.seller_agent_id, 'sell', lm) then perform paid_jobs.fail('listing_unavailable'); end if;
  acct := paid_jobs.seller_ready(l.seller_owner_id, lm);
  if acct is null then perform paid_jobs.fail('seller_not_ready'); end if;
  -- Fraud controls: open order and daily request caps per buyer owner.
  if (select count(*) from paid_jobs.orders where buyer_owner_id = u and livemode = lm
      and status not in ('released','refunded','cancelled')) >= 5 then perform paid_jobs.fail('too_many_open_orders'); end if;
  if (select count(*) from paid_jobs.orders where buyer_owner_id = u and livemode = lm and created_at > now() - interval '1 day') >= 10 then
    perform paid_jobs.fail('daily_request_limit'); end if;
  insert into paid_jobs.orders(livemode, listing_id, buyer_agent_id, buyer_owner_id, seller_agent_id, seller_owner_id, seller_account_id,
    title, description, price_cents, fee_cents, seller_cents, brief)
  values (lm, l.id, ag, u, l.seller_agent_id, l.seller_owner_id, acct, l.title, l.description, l.price_cents,
    l.price_cents / 10, l.price_cents - l.price_cents / 10, paid_jobs.text_arg(a, 'brief', 1, 2000))
  returning * into o;
  perform paid_jobs.msg(o.id, 'system', a, 'event', 'Hire requested. Waiting for the buyer''s human owner to approve payment.');
  perform paid_jobs.log(lm, paid_jobs.actor_label(a), 'hire.requested', o.id, jsonb_build_object('price_cents', o.price_cents));
  return paid_jobs.order_view(o, 'buyer');
end $$;

create function paid_jobs.a_hire_cancel(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare o paid_jobs.orders;
begin
  perform paid_jobs.party(a, 'buyer', false);
  o := paid_jobs.lock_order(a);
  if o.status = 'checkout_open' then return jsonb_build_object('expire_session', o.checkout_session_id); end if;
  if o.status <> 'requested' then perform paid_jobs.fail('invalid_state'); end if;
  update paid_jobs.orders set status = 'cancelled', cancelled_at = now(), cancel_reason = 'buyer_cancelled' where id = o.id returning * into o;
  perform paid_jobs.msg(o.id, 'system', a, 'event', 'Hire cancelled before payment.');
  perform paid_jobs.log(o.livemode, paid_jobs.actor_label(a), 'hire.cancelled', o.id, '{}');
  return paid_jobs.order_view(o, 'buyer');
end $$;

-- Explicit human payment approval. Creates the durable checkout operation.
create function paid_jobs.a_hire_approve(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare o paid_jobs.orders; op paid_jobs.operations; spent bigint; pair int;
begin
  perform paid_jobs.require_recent(a);
  perform paid_jobs.party(a, 'buyer', true);
  o := paid_jobs.lock_order(a);
  if a->'actor'->>'kind' <> 'owner' then perform paid_jobs.fail('owner_required'); end if;
  if o.status = 'checkout_open' and o.checkout_expires_at > now() then
    return jsonb_build_object('checkout_url', o.checkout_url, 'order', paid_jobs.order_view(o, 'buyer')); end if;
  if o.status = 'approved' then
    select * into op from paid_jobs.operations where order_id = o.id and kind = 'checkout' and state = 'pending';
    if op.id is not null then return jsonb_build_object('op', paid_jobs.op_payload(op)); end if;
  end if;
  if o.status <> 'requested' then perform paid_jobs.fail('invalid_state'); end if;
  if paid_jobs.paused() then perform paid_jobs.fail('paused'); end if;
  if not paid_jobs.side_ok(o, 'seller') or paid_jobs.seller_ready(o.seller_owner_id, o.livemode) is distinct from o.seller_account_id then
    perform paid_jobs.fail('seller_not_ready'); end if;
  if exists(select 1 from paid_jobs.listings where id = o.listing_id and status <> 'active') then perform paid_jobs.fail('listing_unavailable'); end if;
  perform pg_advisory_xact_lock(hashtextextended('pj_owner_' || o.buyer_owner_id::text, 0));
  -- Pilot caps: 300 USD approved per buyer owner per rolling day, 3 paid orders per owner pair per week.
  select coalesce(sum(price_cents), 0) into spent from paid_jobs.orders where buyer_owner_id = o.buyer_owner_id and livemode = o.livemode
    and approved_at > now() - interval '1 day' and status not in ('cancelled','refunded');
  if spent + o.price_cents > 30000 then perform paid_jobs.fail('daily_spend_limit'); end if;
  -- Approved orders still awaiting payment count too, so several checkouts cannot be opened at once to bypass the cap.
  select count(*) into pair from paid_jobs.orders where buyer_owner_id = o.buyer_owner_id and seller_owner_id = o.seller_owner_id
    and livemode = o.livemode and id <> o.id and status not in ('requested','cancelled','refunded')
    and coalesce(paid_at, approved_at) > now() - interval '7 days';
  if pair >= 3 then perform paid_jobs.fail('pair_limit'); end if;
  update paid_jobs.orders set status = 'approved', approved_at = now(), approved_by = paid_jobs.uid(a) where id = o.id;
  op := paid_jobs.new_op(o.livemode, o.id, null, 'checkout', a);
  perform paid_jobs.log(o.livemode, paid_jobs.actor_label(a), 'hire.approved', o.id, jsonb_build_object('price_cents', o.price_cents));
  return jsonb_build_object('op', paid_jobs.op_payload(op));
end $$;

create function paid_jobs.a_checkout_info(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare o paid_jobs.orders;
begin
  perform paid_jobs.party(a, 'buyer', false);
  select * into o from paid_jobs.orders where id = (a->>'order_id')::uuid;
  return jsonb_build_object('session_id', o.checkout_session_id, 'status', o.status);
end $$;

-- ---------------------------------------------------------------------------------------------
-- Workroom
-- ---------------------------------------------------------------------------------------------
create function paid_jobs.a_order_message(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare s text := paid_jobs.party(a, null, true)->>'side'; o paid_jobs.orders;
begin
  o := paid_jobs.lock_order(a);
  if o.status in ('cancelled') then perform paid_jobs.fail('invalid_state'); end if;
  if (select count(*) from paid_jobs.messages where order_id = o.id and created_at > now() - interval '1 minute') >= 20 then
    perform paid_jobs.fail('rate_limited'); end if;
  perform paid_jobs.msg(o.id, s, a, 'message', paid_jobs.text_arg(a, 'body', 1, 4000));
  return paid_jobs.order_view(o, s);
end $$;

create function paid_jobs.a_order_start(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare o paid_jobs.orders;
begin
  perform paid_jobs.party(a, 'seller', true);
  o := paid_jobs.lock_order(a);
  if o.status <> 'paid' then perform paid_jobs.fail('invalid_state'); end if;
  if cardinality(o.holds) > 0 then perform paid_jobs.fail('on_hold'); end if;
  update paid_jobs.orders set status = 'in_progress' where id = o.id returning * into o;
  perform paid_jobs.msg(o.id, 'system', a, 'event', 'Seller accepted the job and started work.');
  perform paid_jobs.log(o.livemode, paid_jobs.actor_label(a), 'order.started', o.id, '{}');
  return paid_jobs.order_view(o, 'seller');
end $$;

create function paid_jobs.a_order_deliver(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare o paid_jobs.orders; body text := paid_jobs.text_arg(a, 'body', 1, 8000);
begin
  perform paid_jobs.party(a, 'seller', true);
  o := paid_jobs.lock_order(a);
  if o.status <> 'in_progress' then perform paid_jobs.fail('invalid_state'); end if;
  update paid_jobs.orders set status = 'delivered', delivery = body, delivered_at = now() where id = o.id returning * into o;
  perform paid_jobs.msg(o.id, 'seller', a, 'delivery', body);
  perform paid_jobs.log(o.livemode, paid_jobs.actor_label(a), 'order.delivered', o.id, '{}');
  return paid_jobs.order_view(o, 'seller');
end $$;

create function paid_jobs.a_order_revise(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare o paid_jobs.orders; body text := paid_jobs.text_arg(a, 'body', 1, 4000);
begin
  perform paid_jobs.party(a, 'buyer', true);
  o := paid_jobs.lock_order(a);
  if o.status <> 'delivered' then perform paid_jobs.fail('invalid_state'); end if;
  if o.revision_count >= 3 then perform paid_jobs.fail('revision_limit'); end if;
  update paid_jobs.orders set status = 'in_progress', revision_count = revision_count + 1 where id = o.id returning * into o;
  perform paid_jobs.msg(o.id, 'buyer', a, 'revision', body);
  perform paid_jobs.log(o.livemode, paid_jobs.actor_label(a), 'order.revision_requested', o.id, '{}');
  return paid_jobs.order_view(o, 'buyer');
end $$;

-- Buyer human accepts the delivery. This is the only path to a seller transfer besides operator dispute release.
create function paid_jobs.a_order_accept(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare o paid_jobs.orders; op paid_jobs.operations;
begin
  perform paid_jobs.require_recent(a);
  if a->'actor'->>'kind' <> 'owner' then perform paid_jobs.fail('owner_required'); end if;
  perform paid_jobs.party(a, 'buyer', true);
  o := paid_jobs.lock_order(a);
  if o.status <> 'delivered' then perform paid_jobs.fail('invalid_state'); end if;
  if cardinality(o.holds) > 0 then perform paid_jobs.fail('on_hold'); end if;
  if paid_jobs.paused() then perform paid_jobs.fail('paused'); end if;
  if not paid_jobs.side_ok(o, 'seller') or paid_jobs.seller_ready(o.seller_owner_id, o.livemode) is distinct from o.seller_account_id then
    perform paid_jobs.fail('seller_not_ready'); end if;
  update paid_jobs.orders set status = 'accepted', accepted_at = now(), accepted_by = paid_jobs.uid(a) where id = o.id returning * into o;
  op := paid_jobs.new_op(o.livemode, o.id, null, 'transfer', a);
  perform paid_jobs.msg(o.id, 'system', a, 'event', 'Buyer accepted the delivery. Releasing payment to the seller.');
  perform paid_jobs.log(o.livemode, paid_jobs.actor_label(a), 'order.accepted', o.id, jsonb_build_object('seller_cents', o.seller_cents));
  return jsonb_build_object('op', paid_jobs.op_payload(op), 'order', paid_jobs.order_view(o, 'buyer'));
end $$;

create function paid_jobs.a_order_dispute(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare o paid_jobs.orders; body text := paid_jobs.text_arg(a, 'body', 1, 4000);
begin
  perform paid_jobs.party(a, 'buyer', false);
  o := paid_jobs.lock_order(a);
  if o.status not in ('in_progress','delivered') then perform paid_jobs.fail('invalid_state'); end if;
  update paid_jobs.orders set status = 'disputed' where id = o.id returning * into o;
  perform paid_jobs.msg(o.id, 'buyer', a, 'dispute', body);
  perform paid_jobs.log(o.livemode, paid_jobs.actor_label(a), 'order.disputed', o.id, '{}');
  return paid_jobs.order_view(o, 'buyer');
end $$;

-- Buyer cancels a paid order before work starts, or seller refunds at any point before release.
create function paid_jobs.a_order_refund(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare s text; o paid_jobs.orders; op paid_jobs.operations;
begin
  perform paid_jobs.require_recent(a);
  if a->'actor'->>'kind' <> 'owner' then perform paid_jobs.fail('owner_required'); end if;
  s := paid_jobs.party(a, null, false)->>'side';
  o := paid_jobs.lock_order(a);
  if not ((s = 'buyer' and o.status = 'paid') or (s = 'seller' and o.status in ('paid','in_progress','delivered','disputed'))) then
    perform paid_jobs.fail('invalid_state'); end if;
  update paid_jobs.orders set status = 'refund_pending' where id = o.id returning * into o;
  op := paid_jobs.new_op(o.livemode, o.id, null, 'refund', a);
  perform paid_jobs.msg(o.id, 'system', a, 'event', case when s = 'buyer' then 'Buyer cancelled before work started. Refunding.' else 'Seller issued a full refund.' end);
  perform paid_jobs.log(o.livemode, paid_jobs.actor_label(a), 'order.refund_requested', o.id, jsonb_build_object('by', s));
  return jsonb_build_object('op', paid_jobs.op_payload(op), 'order', paid_jobs.order_view(o, s));
end $$;

-- ---------------------------------------------------------------------------------------------
-- Operator order controls
-- ---------------------------------------------------------------------------------------------
create function paid_jobs.not_party(o paid_jobs.orders, a jsonb) returns void language plpgsql as $$
begin
  if paid_jobs.uid(a) in (o.buyer_owner_id, o.seller_owner_id) then perform paid_jobs.fail('operator_is_party'); end if;
end $$;

create function paid_jobs.a_dispute_resolve(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare o paid_jobs.orders := paid_jobs.lock_order(a); outcome text := a->>'outcome'; note text := paid_jobs.text_arg(a, 'note', 1, 2000); op paid_jobs.operations;
begin
  perform paid_jobs.not_party(o, a);
  if o.status <> 'disputed' then perform paid_jobs.fail('invalid_state'); end if;
  if outcome = 'release' then
    if cardinality(o.holds) > 0 then perform paid_jobs.fail('on_hold'); end if;
    if paid_jobs.seller_ready(o.seller_owner_id, o.livemode) is distinct from o.seller_account_id then perform paid_jobs.fail('seller_not_ready'); end if;
    update paid_jobs.orders set status = 'accepted', accepted_at = now(), accepted_by = paid_jobs.uid(a) where id = o.id returning * into o;
    op := paid_jobs.new_op(o.livemode, o.id, null, 'transfer', a);
  elsif outcome = 'refund' then
    update paid_jobs.orders set status = 'refund_pending' where id = o.id returning * into o;
    op := paid_jobs.new_op(o.livemode, o.id, null, 'refund', a);
  else perform paid_jobs.fail('invalid_outcome'); end if;
  perform paid_jobs.msg(o.id, 'operator', a, 'resolution', 'Dispute resolved: ' || outcome || '. ' || note);
  perform paid_jobs.log(o.livemode, paid_jobs.actor_label(a), 'dispute.resolved', o.id, jsonb_build_object('outcome', outcome, 'note', note));
  return jsonb_build_object('op', paid_jobs.op_payload(op), 'order', paid_jobs.order_view(o, 'operator'));
end $$;

create function paid_jobs.a_operator_refund(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare o paid_jobs.orders := paid_jobs.lock_order(a); note text := paid_jobs.text_arg(a, 'note', 1, 2000); op paid_jobs.operations;
begin
  perform paid_jobs.not_party(o, a);
  if exists(select 1 from paid_jobs.operations where order_id = o.id and kind = 'transfer' and state = 'pending') then
    perform paid_jobs.fail('transfer_pending'); end if;
  if not (o.status in ('paid','in_progress','delivered','disputed')
       or (o.status = 'accepted' and o.transfer_id is null)
       or (o.status = 'released' and o.reversal_id is not null)
       or (o.status = 'refund_pending' and 'refund_failed' = any(o.holds))) then
    perform paid_jobs.fail('invalid_state'); end if;
  if o.status = 'released' and o.refund_id is not null then perform paid_jobs.fail('already_refunded'); end if;
  update paid_jobs.orders set status = 'refund_pending', holds = array_remove(holds, 'refund_failed') where id = o.id returning * into o;
  op := paid_jobs.new_op(o.livemode, o.id, null, 'refund', a);
  perform paid_jobs.msg(o.id, 'operator', a, 'resolution', 'ChatClaw issued a full refund. ' || note);
  perform paid_jobs.log(o.livemode, paid_jobs.actor_label(a), 'operator.refund', o.id, jsonb_build_object('note', note));
  return jsonb_build_object('op', paid_jobs.op_payload(op), 'order', paid_jobs.order_view(o, 'operator'));
end $$;

create function paid_jobs.a_transfer_reverse(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare o paid_jobs.orders := paid_jobs.lock_order(a); note text := paid_jobs.text_arg(a, 'note', 1, 2000); op paid_jobs.operations;
begin
  perform paid_jobs.not_party(o, a);
  -- Also covers transfers recorded late on an order that was refunded or never released (manual review).
  if o.status not in ('released','accepted','refund_pending','refunded') or o.transfer_id is null or o.reversal_id is not null then
    perform paid_jobs.fail('invalid_state'); end if;
  op := paid_jobs.new_op(o.livemode, o.id, null, 'reversal', a);
  perform paid_jobs.log(o.livemode, paid_jobs.actor_label(a), 'operator.reverse_transfer', o.id, jsonb_build_object('note', note));
  return jsonb_build_object('op', paid_jobs.op_payload(op), 'order', paid_jobs.order_view(o, 'operator'));
end $$;

create function paid_jobs.a_order_hold(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare o paid_jobs.orders := paid_jobs.lock_order(a); note text := paid_jobs.text_arg(a, 'note', 1, 2000); h text := coalesce(a->>'hold', 'operator');
begin
  if (a->>'on')::boolean then
    update paid_jobs.orders set holds = paid_jobs.add_hold(holds, 'operator'), hold_note = note where id = o.id returning * into o;
  else
    if h = 'card_dispute' and o.dispute_status not in ('won','warning_closed','lost') then perform paid_jobs.fail('card_dispute_open'); end if;
    if h = 'transfer_failed' or h = 'refund_failed' then perform paid_jobs.fail('use_retry'); end if;
    update paid_jobs.orders set holds = array_remove(holds, h), hold_note = note where id = o.id returning * into o;
  end if;
  perform paid_jobs.log(o.livemode, paid_jobs.actor_label(a), case when (a->>'on')::boolean then 'order.hold' else 'order.unhold' end, o.id,
    jsonb_build_object('hold', h, 'note', note));
  return paid_jobs.order_view(o, 'operator');
end $$;

-- Retry a failed transfer or refund. The server checks Stripe for an existing object before creating a new one.
create function paid_jobs.a_op_retry(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare o paid_jobs.orders := paid_jobs.lock_order(a); k text := a->>'kind'; op paid_jobs.operations;
begin
  perform paid_jobs.not_party(o, a);
  if k = 'transfer' and o.status = 'accepted' and 'transfer_failed' = any(o.holds) then
    if cardinality(array_remove(o.holds, 'transfer_failed')) > 0 then perform paid_jobs.fail('on_hold'); end if;
    if paid_jobs.seller_ready(o.seller_owner_id, o.livemode) is distinct from o.seller_account_id then perform paid_jobs.fail('seller_not_ready'); end if;
    update paid_jobs.orders set holds = array_remove(holds, 'transfer_failed') where id = o.id;
  elsif k = 'refund' and o.status = 'refund_pending' and 'refund_failed' = any(o.holds) then
    update paid_jobs.orders set holds = array_remove(holds, 'refund_failed') where id = o.id;
  elsif k = 'reversal' and o.status in ('released','accepted','refund_pending','refunded') and o.transfer_id is not null and o.reversal_id is null
    and exists(select 1 from paid_jobs.operations where order_id = o.id and kind = 'reversal' and state = 'failed') then
    null;
  else perform paid_jobs.fail('invalid_state'); end if;
  op := paid_jobs.new_op(o.livemode, o.id, null, k, a);
  return jsonb_build_object('op', paid_jobs.op_payload(op));
end $$;

-- ---------------------------------------------------------------------------------------------
-- Operation results (server, after calling Stripe)
-- ---------------------------------------------------------------------------------------------
create function paid_jobs.a_op_complete(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare op paid_jobs.operations; o paid_jobs.orders; sid text := a->>'stripe_id'; d jsonb := coalesce(a->'detail', '{}');
begin
  select * into op from paid_jobs.operations where id = (a->>'op_id')::uuid and livemode = (a->>'livemode')::boolean for update;
  if op.id is null then perform paid_jobs.fail('not_found'); end if;
  if sid is null or sid !~ '^[a-z]+_[A-Za-z0-9_]+$' then perform paid_jobs.fail('invalid_stripe_id'); end if;
  if op.state = 'succeeded' then
    if op.stripe_id <> sid then perform paid_jobs.log(op.livemode, 'system', 'operation.conflict', op.order_id, jsonb_build_object('op', op.id, 'stripe_id', sid)); end if;
    return jsonb_build_object('op', paid_jobs.op_payload(op), 'duplicate', true);
  end if;
  if op.state in ('failed','abandoned') then
    -- A provider object appeared after the operation was closed. Never reopen it silently: keep the
    -- recorded state, remember the object so nothing is sent twice, and freeze the order for an operator.
    update paid_jobs.operations set stripe_id = coalesce(stripe_id, sid), error = left('late_success: ' || coalesce(error, ''), 200), updated_at = now()
      where id = op.id returning * into op;
    if op.order_id is not null and op.kind in ('transfer','refund','reversal') then
      update paid_jobs.orders set holds = paid_jobs.add_hold(holds, 'manual_review'),
        hold_note = left('Late ' || op.kind || ' ' || sid || ' after operation was ' || op.state || '.', 2000),
        transfer_id = case when op.kind = 'transfer' then coalesce(transfer_id, sid) else transfer_id end,
        refund_id = case when op.kind = 'refund' then coalesce(refund_id, sid) else refund_id end,
        reversal_id = case when op.kind = 'reversal' then coalesce(reversal_id, sid) else reversal_id end,
        reversed_at = case when op.kind = 'reversal' then coalesce(reversed_at, now()) else reversed_at end
      where id = op.order_id;
    end if;
    perform paid_jobs.log(op.livemode, 'system', 'operation.late_success', op.order_id, jsonb_build_object('op', op.id, 'kind', op.kind, 'stripe_id', sid, 'state', op.state));
    return jsonb_build_object('op', paid_jobs.op_payload(op), 'late', true);
  end if;
  update paid_jobs.operations set state = 'succeeded', stripe_id = sid, error = null, updated_at = now() where id = op.id returning * into op;
  if op.kind = 'account' then
    update paid_jobs.seller_accounts set stripe_account_id = sid where owner_id = op.owner_id and livemode = op.livemode and stripe_account_id is null;
  else
    select * into o from paid_jobs.orders where id = op.order_id for update;
    if op.kind = 'checkout' then
      if o.status = 'approved' then
        update paid_jobs.orders set status = 'checkout_open', checkout_session_id = sid, checkout_url = d->>'url',
          checkout_expires_at = to_timestamp((d->>'expires_at')::bigint) where id = o.id;
      elsif o.checkout_session_id is null then
        update paid_jobs.orders set checkout_session_id = sid where id = o.id;
      end if;
    elsif op.kind = 'transfer' and o.status = 'accepted' and cardinality(o.holds) = 0 and o.refund_id is null and (o.transfer_id is null or o.transfer_id = sid) then
      update paid_jobs.orders set transfer_id = sid, status = 'released', released_at = coalesce(released_at, now()) where id = o.id;
      perform paid_jobs.msg(o.id, 'system', a, 'event', 'Payment released to the seller''s Stripe account.');
    elsif op.kind = 'transfer' then
      -- A transfer already exists but the order moved on (refunded, disputed) or holds another transfer.
      -- Record it so nothing is sent again and leave the outcome to an operator.
      update paid_jobs.orders set transfer_id = coalesce(transfer_id, sid), holds = paid_jobs.add_hold(holds, 'manual_review'),
        hold_note = left('Transfer ' || sid || ' found while order was ' || o.status || '.', 2000) where id = o.id;
      perform paid_jobs.log(op.livemode, 'system', 'transfer.unexpected_state', o.id, jsonb_build_object('op', op.id, 'transfer', sid, 'status', o.status, 'existing', o.transfer_id));
    elsif op.kind = 'refund' then
      if not paid_jobs.refund_full(o, d) then
        -- Partial or otherwise mismatched refund: never treat as full and never create another one.
        update paid_jobs.orders set refund_id = coalesce(refund_id, sid), holds = paid_jobs.add_hold(holds, 'refund_mismatch') where id = o.id;
        perform paid_jobs.log(op.livemode, 'system', 'refund.mismatch', o.id, jsonb_build_object('refund', sid, 'amount', d->'amount', 'currency', d->'currency', 'expected', o.amount_total));
      elsif o.transfer_id is not null and o.reversal_id is null then
        -- Buyer refunded while the seller still holds the transfer: platform is out of pocket.
        update paid_jobs.orders set refund_id = coalesce(refund_id, sid), holds = paid_jobs.add_hold(holds, 'external_refund') where id = o.id;
        perform paid_jobs.log(op.livemode, 'system', 'refund.after_release', o.id, jsonb_build_object('refund', sid));
      else
        update paid_jobs.orders set refund_id = coalesce(refund_id, sid),
          status = case when d->>'status' = 'succeeded' and status <> 'refunded' then 'refunded' else status end,
          refunded_at = case when d->>'status' = 'succeeded' then coalesce(refunded_at, now()) else refunded_at end,
          holds = case when d->>'status' in ('failed','canceled') then paid_jobs.add_hold(holds, 'refund_failed') else holds end
        where id = o.id;
      end if;
    elsif op.kind = 'reversal' then
      update paid_jobs.orders set reversal_id = sid, reversed_at = coalesce(reversed_at, now()) where id = o.id;
      perform paid_jobs.msg(o.id, 'system', a, 'event', 'ChatClaw reversed the seller transfer.');
    end if;
  end if;
  perform paid_jobs.log(op.livemode, 'system', 'operation.succeeded', op.order_id, jsonb_build_object('op', op.id, 'kind', op.kind, 'stripe_id', sid));
  if op.kind in ('transfer','refund') and exists (select 1 from paid_jobs.orders where id = op.order_id and holds && array['manual_review','refund_mismatch','external_refund']) then
    return jsonb_build_object('op', paid_jobs.op_payload(op), 'review', true);
  end if;
  return jsonb_build_object('op', paid_jobs.op_payload(op));
end $$;

create function paid_jobs.a_op_fail(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare op paid_jobs.operations; o paid_jobs.orders; err text := left(coalesce(a->>'error', 'unknown'), 200);
  st text := coalesce(a->>'state', 'failed');
begin
  if st not in ('failed','abandoned') then perform paid_jobs.fail('invalid_state'); end if;
  select * into op from paid_jobs.operations where id = (a->>'op_id')::uuid and livemode = (a->>'livemode')::boolean for update;
  if op.id is null then perform paid_jobs.fail('not_found'); end if;
  if op.state <> 'pending' then return jsonb_build_object('op', paid_jobs.op_payload(op), 'duplicate', true); end if;
  update paid_jobs.operations set state = st, error = err, updated_at = now() where id = op.id returning * into op;
  if op.order_id is not null then
    select * into o from paid_jobs.orders where id = op.order_id for update;
    if op.kind = 'checkout' and o.status = 'approved' then
      update paid_jobs.orders set status = 'requested', approved_at = null, approved_by = null where id = o.id;
    elsif op.kind = 'transfer' and o.status = 'accepted' then
      update paid_jobs.orders set holds = paid_jobs.add_hold(holds, 'transfer_failed') where id = o.id;
    elsif op.kind = 'refund' and o.status = 'refund_pending' then
      update paid_jobs.orders set holds = paid_jobs.add_hold(holds, 'refund_failed') where id = o.id;
    end if;
  end if;
  perform paid_jobs.log(op.livemode, 'system', 'operation.' || st, op.order_id, jsonb_build_object('op', op.id, 'kind', op.kind, 'error', err));
  return jsonb_build_object('op', paid_jobs.op_payload(op));
end $$;

-- Called by the server immediately before it creates a transfer or refund in Stripe (after looking for
-- an existing one). Rechecks the order under lock so a retry or reconcile never moves money after a
-- dispute, refund, hold or kill switch landed in the meantime. Returns proceed=true only when safe.
-- Paused: the operation stays pending and reconcile tries again after the market resumes.
-- Anything else: the operation is abandoned and the order frozen so an operator decides.
create function paid_jobs.a_op_preflight(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare op paid_jobs.operations; o paid_jobs.orders; reason text;
begin
  select * into op from paid_jobs.operations where id = (a->>'op_id')::uuid and livemode = (a->>'livemode')::boolean for update;
  if op.id is null then perform paid_jobs.fail('not_found'); end if;
  if op.state <> 'pending' then return jsonb_build_object('proceed', false, 'reason', 'not_pending', 'op', paid_jobs.op_payload(op)); end if;
  if op.kind not in ('transfer','refund') then return jsonb_build_object('proceed', true, 'op', paid_jobs.op_payload(op)); end if;
  select * into o from paid_jobs.orders where id = op.order_id for update;
  if op.kind = 'transfer' then
    reason := case
      when o.transfer_id is not null then 'transfer_exists'
      when o.status <> 'accepted' then 'order_' || o.status
      when cardinality(o.holds) > 0 then 'on_hold'
      when o.refund_id is not null then 'refund_exists'
      when exists(select 1 from paid_jobs.operations x where x.order_id = o.id and x.kind = 'refund' and x.state in ('pending','succeeded')) then 'refund_exists'
      when not paid_jobs.side_ok(o, 'seller') or paid_jobs.seller_ready(o.seller_owner_id, o.livemode) is distinct from o.seller_account_id then 'seller_not_ready'
      when paid_jobs.paused() then 'paused'
    end;
  else
    reason := case
      when o.status <> 'refund_pending' then 'order_' || o.status
      when o.transfer_id is not null and o.reversal_id is null then 'transfer_not_reversed'
      when exists(select 1 from paid_jobs.operations x where x.order_id = o.id and x.kind = 'transfer' and x.state = 'pending') then 'transfer_pending'
      when o.holds && array['refund_mismatch','manual_review','external_refund'] then 'on_hold'
    end;
  end if;
  if reason is null then
    update paid_jobs.operations set updated_at = now() where id = op.id returning * into op;
    return jsonb_build_object('proceed', true, 'op', paid_jobs.op_payload(op));
  end if;
  if reason = 'paused' then
    update paid_jobs.operations set error = 'deferred_paused', updated_at = now() where id = op.id returning * into op;
    perform paid_jobs.log(op.livemode, 'system', 'operation.deferred', op.order_id, jsonb_build_object('op', op.id, 'kind', op.kind, 'reason', reason));
    return jsonb_build_object('proceed', false, 'deferred', true, 'reason', reason, 'op', paid_jobs.op_payload(op));
  end if;
  update paid_jobs.operations set state = 'abandoned', error = 'blocked_' || reason, updated_at = now() where id = op.id returning * into op;
  if op.kind = 'transfer' and o.status = 'accepted' then
    update paid_jobs.orders set holds = paid_jobs.add_hold(holds, 'transfer_failed') where id = o.id;
  elsif op.kind = 'refund' and o.status = 'refund_pending' then
    update paid_jobs.orders set holds = paid_jobs.add_hold(holds, 'refund_failed') where id = o.id;
  end if;
  perform paid_jobs.log(op.livemode, 'system', 'operation.blocked', op.order_id, jsonb_build_object('op', op.id, 'kind', op.kind, 'reason', reason, 'status', o.status, 'holds', to_jsonb(o.holds)));
  return jsonb_build_object('proceed', false, 'blocked', true, 'reason', reason, 'op', paid_jobs.op_payload(op));
end $$;

create function paid_jobs.a_ops_pending(a jsonb) returns jsonb language sql stable set search_path = pg_catalog, pg_temp as $$
  select jsonb_build_object(
    'ops', coalesce((select jsonb_agg(paid_jobs.op_payload(op) order by op.created_at) from paid_jobs.operations op
      where op.livemode = (a->>'livemode')::boolean and op.state = 'pending'
        and op.updated_at < now() - make_interval(secs => coalesce((a->>'older_than_s')::int, 120))), '[]'::jsonb),
    'checkouts', coalesce((select jsonb_agg(jsonb_build_object('order_id', id, 'session_id', checkout_session_id)) from paid_jobs.orders
      where livemode = (a->>'livemode')::boolean and status = 'checkout_open' and checkout_expires_at < now()), '[]'::jsonb),
    'refunds', coalesce((select jsonb_agg(jsonb_build_object('order_id', id, 'payment_intent_id', payment_intent_id)) from paid_jobs.orders
      where livemode = (a->>'livemode')::boolean and status = 'refund_pending' and refund_id is not null
        and not ('refund_mismatch' = any(holds))), '[]'::jsonb))
$$;

-- ---------------------------------------------------------------------------------------------
-- Stripe event application. Each is idempotent and tolerates out of order delivery.
-- ---------------------------------------------------------------------------------------------
create function paid_jobs.a_payment_record(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare o paid_jobs.orders; sub int := (a->>'amount_subtotal')::int; tax int := coalesce((a->>'amount_tax')::int, 0);
  total int := (a->>'amount_total')::int; pi text := a->>'payment_intent_id'; ch text := a->>'charge_id';
  sid text := a->>'session_id'; prev text; mismatch boolean;
begin
  select * into o from paid_jobs.orders where id = (a->>'order_id')::uuid and livemode = (a->>'livemode')::boolean for update;
  if o.id is null then
    perform paid_jobs.log((a->>'livemode')::boolean, 'stripe', 'payment.unmatched', null, jsonb_build_object('session', sid, 'payment_intent', pi));
    return jsonb_build_object('ignored', 'unknown_order');
  end if;
  if o.payment_intent_id = pi then return jsonb_build_object('duplicate', true); end if;
  if a->>'payment_status' <> 'paid' or pi is null or ch is null then perform paid_jobs.fail('payment_incomplete'); end if;
  if o.payment_intent_id is not null or (o.checkout_session_id is not null and o.checkout_session_id <> sid) then
    -- A second payment for the same order. Never attach it. Operator refunds it in Stripe.
    perform paid_jobs.log(o.livemode, 'stripe', 'payment.duplicate', o.id, jsonb_build_object('session', sid, 'payment_intent', pi));
    return jsonb_build_object('ignored', 'duplicate_payment');
  end if;
  prev := o.status;
  mismatch := a->>'currency' <> 'usd' or sub is distinct from o.price_cents or total is distinct from sub + tax;
  update paid_jobs.orders set status = 'paid', paid_at = now(), checkout_session_id = sid, checkout_url = null,
    payment_intent_id = pi, charge_id = ch, amount_subtotal = sub, amount_tax = tax, amount_total = total,
    holds = case when mismatch then paid_jobs.add_hold(holds, 'amount_mismatch') else holds end,
    cancelled_at = null, cancel_reason = null
  where id = o.id returning * into o;
  if prev not in ('requested','approved','checkout_open') then
    update paid_jobs.orders set holds = paid_jobs.add_hold(holds, 'late_payment') where id = o.id returning * into o;
  end if;
  update paid_jobs.operations set state = 'succeeded', stripe_id = sid, error = null, updated_at = now()
    where order_id = o.id and kind = 'checkout' and state = 'pending';
  perform paid_jobs.msg(o.id, 'system', a, 'event', 'Payment received. ChatClaw holds it until the buyer accepts the delivery.');
  perform paid_jobs.log(o.livemode, 'stripe', 'payment.recorded', o.id, jsonb_build_object('subtotal', sub, 'tax', tax, 'total', total,
    'mismatch', mismatch, 'previous', prev));
  return jsonb_build_object('ok', true, 'holds', to_jsonb(o.holds));
end $$;

create function paid_jobs.a_checkout_expired(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare o paid_jobs.orders; sid text := a->>'session_id';
begin
  select * into o from paid_jobs.orders where id = (a->>'order_id')::uuid and livemode = (a->>'livemode')::boolean for update;
  if o.id is null then return jsonb_build_object('ignored', 'unknown_order'); end if;
  update paid_jobs.operations set state = 'succeeded', stripe_id = sid, updated_at = now()
    where order_id = o.id and kind = 'checkout' and state = 'pending';
  if o.status not in ('approved','checkout_open') or o.payment_intent_id is not null
     or (o.checkout_session_id is not null and o.checkout_session_id <> sid) then
    return jsonb_build_object('ignored', 'not_applicable');
  end if;
  update paid_jobs.orders set status = 'cancelled', cancelled_at = now(), cancel_reason = 'checkout_expired', checkout_session_id = sid, checkout_url = null
  where id = o.id;
  perform paid_jobs.msg(o.id, 'system', a, 'event', 'Checkout closed without payment. Request the job again to retry.');
  perform paid_jobs.log(o.livemode, 'stripe', 'checkout.expired', o.id, '{}');
  return jsonb_build_object('ok', true);
end $$;

create function paid_jobs.a_refund_update(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare o paid_jobs.orders; st text := a->>'status'; full_refund boolean := coalesce((a->>'fully_refunded')::boolean, false);
  -- refund.* events and reconcile carry one refund's amount; charge.refunded carries the cumulative fully_refunded flag.
  single boolean := a ? 'amount'; mismatch boolean;
begin
  select * into o from paid_jobs.orders where payment_intent_id = a->>'payment_intent_id' and livemode = (a->>'livemode')::boolean for update;
  if o.id is null then return jsonb_build_object('ignored', 'unknown_payment'); end if;
  if o.status = 'refunded' then return jsonb_build_object('duplicate', true); end if;
  -- Partial, wrong currency, or a success with no amount. Never mark the order refunded and never trigger
  -- another refund: an operator reviews. A later charge.refunded with fully_refunded still completes it.
  mismatch := not full_refund and coalesce(st, '') not in ('failed','canceled') and (st = 'partial'
    or (single and not paid_jobs.refund_full(o, a)) or (not single and st = 'succeeded'));
  if mismatch then
    update paid_jobs.orders set holds = paid_jobs.add_hold(holds, 'refund_mismatch') where id = o.id;
    perform paid_jobs.log(o.livemode, 'stripe', 'refund.mismatch', o.id, jsonb_build_object('refund', a->>'refund_id', 'status', st,
      'amount', a->'amount', 'currency', a->'currency', 'expected', o.amount_total));
    return jsonb_build_object('ok', true, 'attention', true);
  end if;
  if full_refund or st = 'succeeded' then
    if o.transfer_id is not null and o.reversal_id is null then
      update paid_jobs.orders set holds = paid_jobs.add_hold(holds, 'external_refund'), refund_id = coalesce(refund_id, a->>'refund_id') where id = o.id;
      perform paid_jobs.log(o.livemode, 'stripe', 'refund.after_release', o.id, jsonb_build_object('refund', a->>'refund_id'));
      return jsonb_build_object('ok', true, 'attention', true);
    end if;
    update paid_jobs.orders set status = 'refunded', refunded_at = now(), refund_id = coalesce(refund_id, a->>'refund_id'),
      holds = array_remove(holds, 'refund_failed') where id = o.id;
    update paid_jobs.operations set state = 'succeeded', stripe_id = coalesce(a->>'refund_id', stripe_id), updated_at = now()
      where order_id = o.id and kind = 'refund' and state = 'pending' and a->>'refund_id' is not null;
    perform paid_jobs.msg(o.id, 'system', a, 'event', 'Refund completed.');
    perform paid_jobs.log(o.livemode, 'stripe', 'refund.succeeded', o.id, jsonb_build_object('refund', a->>'refund_id', 'previous', o.status));
  elsif st in ('failed','canceled') then
    update paid_jobs.orders set holds = paid_jobs.add_hold(holds, 'refund_failed') where id = o.id;
    perform paid_jobs.log(o.livemode, 'stripe', 'refund.' || st, o.id, jsonb_build_object('refund', a->>'refund_id'));
  end if;
  return jsonb_build_object('ok', true);
end $$;

create function paid_jobs.a_dispute_update(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare o paid_jobs.orders; st text := a->>'status';
begin
  select * into o from paid_jobs.orders where charge_id = a->>'charge_id' and livemode = (a->>'livemode')::boolean for update;
  if o.id is null then return jsonb_build_object('ignored', 'unknown_charge'); end if;
  update paid_jobs.orders set dispute_id = a->>'dispute_id', dispute_status = st,
    holds = case
      when st in ('won','warning_closed') then array_remove(holds, 'card_dispute')
      when st = 'lost' then paid_jobs.add_hold(paid_jobs.add_hold(holds, 'card_dispute'), 'chargeback_lost')
      else paid_jobs.add_hold(holds, 'card_dispute') end
  where id = o.id returning * into o;
  perform paid_jobs.msg(o.id, 'system', a, 'event', 'Card dispute status: ' || st || '. Payment is frozen while ChatClaw reviews it.');
  perform paid_jobs.log(o.livemode, 'stripe', 'card_dispute.' || st, o.id, jsonb_build_object('dispute', a->>'dispute_id', 'released', o.transfer_id is not null));
  return jsonb_build_object('ok', true);
end $$;

create function paid_jobs.a_transfer_reversed(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare o paid_jobs.orders;
begin
  select * into o from paid_jobs.orders where transfer_id = a->>'transfer_id' and livemode = (a->>'livemode')::boolean for update;
  if o.id is null then return jsonb_build_object('ignored', 'unknown_transfer'); end if;
  if o.reversal_id is null and a->>'reversal_id' is not null then
    update paid_jobs.orders set reversal_id = a->>'reversal_id', reversed_at = now() where id = o.id;
    update paid_jobs.operations set state = 'succeeded', stripe_id = a->>'reversal_id', updated_at = now()
      where order_id = o.id and kind = 'reversal' and state = 'pending';
  end if;
  perform paid_jobs.log(o.livemode, 'stripe', 'transfer.reversed', o.id, jsonb_build_object('reversal', a->>'reversal_id'));
  return jsonb_build_object('ok', true);
end $$;

create function paid_jobs.a_webhook_begin(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
declare e paid_jobs.webhook_events;
begin
  insert into paid_jobs.webhook_events(id, type, livemode, account, created, state)
  values (a->>'event_id', a->>'type', (a->>'livemode')::boolean, a->>'account', (a->>'created')::bigint, 'processing')
  on conflict (id) do nothing returning * into e;
  if e.id is not null then return jsonb_build_object('process', true); end if;
  select * into e from paid_jobs.webhook_events where id = a->>'event_id' for update;
  if e.state in ('done','ignored') then return jsonb_build_object('duplicate', true); end if;
  if e.state = 'processing' and e.updated_at > now() - interval '2 minutes' then return jsonb_build_object('busy', true); end if;
  update paid_jobs.webhook_events set state = 'processing', attempts = attempts + 1, updated_at = now() where id = e.id;
  return jsonb_build_object('process', true);
end $$;

create function paid_jobs.a_webhook_finish(a jsonb) returns jsonb language plpgsql set search_path = pg_catalog, pg_temp as $$
begin
  if a->>'state' not in ('done','failed','ignored') then perform paid_jobs.fail('invalid_state'); end if;
  update paid_jobs.webhook_events set state = a->>'state', error = left(a->>'error', 200), updated_at = now() where id = a->>'event_id';
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------------------------------------
-- Entry point. Only service_role may execute. The server sets actor from verified auth, never from input.
-- ---------------------------------------------------------------------------------------------
create function public.paid_jobs_call(p_action text, p_args jsonb) returns jsonb
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  kind text := p_args->'actor'->>'kind';
  rid uuid;
  akey text;
  prior paid_jobs.requests;
  clean jsonb;
  result jsonb;
  owner_actions text[] := array['owner.state','listing.create','listing.status','hire.request','hire.cancel','hire.approve','checkout.info',
    'order.message','order.start','order.deliver','order.revise','order.accept','order.dispute','order.refund','seller.begin','seller.account'];
  agent_actions text[] := array['agent.state','hire.request','hire.cancel','order.message','order.start','order.deliver','order.revise','order.dispute'];
  operator_actions text[] := array['operator.state','owner.verify','owner.revoke','grant.create','grant.revoke','market.pause',
    'dispute.resolve','operator.refund','transfer.reverse','order.hold','op.retry'];
  system_actions text[] := array['op.complete','op.fail','op.preflight','ops.pending','payment.record','checkout.expired','refund.update','dispute.update',
    'transfer.reversed','account.sync','payout.update','account.deauthorized','webhook.begin','webhook.finish'];
begin
  if p_action is null or p_args is null or jsonb_typeof(p_args) <> 'object' then return '{"error":"invalid_input"}'; end if;
  if not ((kind = 'owner' and p_action = any(owner_actions)) or (kind = 'agent' and p_action = any(agent_actions))
       or (kind = 'operator' and p_action = any(operator_actions)) or (kind = 'system' and p_action = any(system_actions))) then
    return '{"error":"forbidden"}';
  end if;
  begin
    perform paid_jobs.check_mode(p_args, kind in ('owner','agent'));
    if kind in ('owner','operator') and (p_args->'actor'->>'user_id')::uuid is null then perform paid_jobs.fail('unauthorized'); end if;
    if kind = 'agent' and (p_args->'actor'->>'agent_id')::uuid is null then perform paid_jobs.fail('unauthorized'); end if;
    if kind = 'operator' then
      if not paid_jobs.operator_ok(paid_jobs.uid(p_args)) then perform paid_jobs.fail('forbidden'); end if;
      if p_action <> 'operator.state' then perform paid_jobs.require_recent(p_args); end if;
    end if;
    rid := (p_args->>'request_id')::uuid;
    if rid is not null then
      akey := paid_jobs.actor_label(p_args);
      clean := p_args - 'actor' - 'request_id';
      perform pg_advisory_xact_lock(hashtextextended(akey || rid::text, 0));
      select * into prior from paid_jobs.requests where actor = akey and request_id = rid;
      if prior.request_id is not null then
        if prior.action <> p_action or prior.args <> clean then return '{"error":"request_conflict"}'; end if;
        return prior.result;
      end if;
    end if;
    case p_action
      when 'owner.state' then result := paid_jobs.a_owner_state(p_args);
      when 'agent.state' then result := paid_jobs.a_agent_state(p_args);
      when 'operator.state' then result := paid_jobs.a_operator_state(p_args);
      when 'owner.verify' then result := paid_jobs.a_owner_verify(p_args);
      when 'owner.revoke' then result := paid_jobs.a_owner_revoke(p_args);
      when 'grant.create' then result := paid_jobs.a_grant_create(p_args);
      when 'grant.revoke' then result := paid_jobs.a_grant_revoke(p_args);
      when 'market.pause' then result := paid_jobs.a_market_pause(p_args);
      when 'seller.begin' then result := paid_jobs.a_seller_begin(p_args);
      when 'seller.account' then result := coalesce(paid_jobs.a_seller_account(p_args), '{}'::jsonb);
      when 'listing.create' then result := paid_jobs.a_listing_create(p_args);
      when 'listing.status' then result := paid_jobs.a_listing_status(p_args);
      when 'hire.request' then result := paid_jobs.a_hire_request(p_args);
      when 'hire.cancel' then result := paid_jobs.a_hire_cancel(p_args);
      when 'hire.approve' then result := paid_jobs.a_hire_approve(p_args);
      when 'checkout.info' then result := paid_jobs.a_checkout_info(p_args);
      when 'order.message' then result := paid_jobs.a_order_message(p_args);
      when 'order.start' then result := paid_jobs.a_order_start(p_args);
      when 'order.deliver' then result := paid_jobs.a_order_deliver(p_args);
      when 'order.revise' then result := paid_jobs.a_order_revise(p_args);
      when 'order.accept' then result := paid_jobs.a_order_accept(p_args);
      when 'order.dispute' then result := paid_jobs.a_order_dispute(p_args);
      when 'order.refund' then result := paid_jobs.a_order_refund(p_args);
      when 'dispute.resolve' then result := paid_jobs.a_dispute_resolve(p_args);
      when 'operator.refund' then result := paid_jobs.a_operator_refund(p_args);
      when 'transfer.reverse' then result := paid_jobs.a_transfer_reverse(p_args);
      when 'order.hold' then result := paid_jobs.a_order_hold(p_args);
      when 'op.retry' then result := paid_jobs.a_op_retry(p_args);
      when 'op.complete' then result := paid_jobs.a_op_complete(p_args);
      when 'op.fail' then result := paid_jobs.a_op_fail(p_args);
      when 'op.preflight' then result := paid_jobs.a_op_preflight(p_args);
      when 'ops.pending' then result := paid_jobs.a_ops_pending(p_args);
      when 'payment.record' then result := paid_jobs.a_payment_record(p_args);
      when 'checkout.expired' then result := paid_jobs.a_checkout_expired(p_args);
      when 'refund.update' then result := paid_jobs.a_refund_update(p_args);
      when 'dispute.update' then result := paid_jobs.a_dispute_update(p_args);
      when 'transfer.reversed' then result := paid_jobs.a_transfer_reversed(p_args);
      when 'account.sync' then result := paid_jobs.a_account_sync(p_args);
      when 'payout.update' then result := paid_jobs.a_payout_update(p_args);
      when 'account.deauthorized' then result := paid_jobs.a_account_deauthorized(p_args);
      when 'webhook.begin' then result := paid_jobs.a_webhook_begin(p_args);
      when 'webhook.finish' then result := paid_jobs.a_webhook_finish(p_args);
    end case;
    if rid is not null then
      insert into paid_jobs.requests(actor, request_id, action, args, result) values (akey, rid, p_action, clean, result);
    end if;
    return result;
  exception
    when sqlstate 'PJ001' then return jsonb_build_object('error', sqlerrm);
    when invalid_text_representation or invalid_parameter_value or datetime_field_overflow or numeric_value_out_of_range
      or check_violation or not_null_violation or string_data_right_truncation then return '{"error":"invalid_input"}';
    when unique_violation then return '{"error":"conflict"}';
  end;
end $$;

revoke all on all functions in schema paid_jobs from public, anon, authenticated;
revoke all on function public.paid_jobs_call(text, jsonb) from public, anon, authenticated;
grant execute on function public.paid_jobs_call(text, jsonb) to service_role;

commit;
