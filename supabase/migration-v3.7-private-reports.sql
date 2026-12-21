begin;
alter table public.reports enable row level security;
drop policy if exists "public select reports" on public.reports;
revoke all on public.reports from public, anon, authenticated;
alter table public.reports add column if not exists is_support boolean not null default false,
  add column if not exists support_reply text check (length(support_reply) between 1 and 2000);
grant select, insert, update on public.reports to service_role;
do $$ begin
  if exists (select 1 from (values ('anon'), ('authenticated')) roles(r)
    where has_any_column_privilege(r,'public.reports','SELECT,INSERT,UPDATE,REFERENCES')
    or has_table_privilege(r,'public.reports','DELETE,TRUNCATE,TRIGGER')) then
    raise exception 'Unexpected client report grants';
  end if;
end $$;
commit;
