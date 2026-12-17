-- Widen only the known posts limit. No data is rewritten or truncated.
begin;
set local lock_timeout = '2s';
set local statement_timeout = '15s';
lock table public.posts in access exclusive mode;
do $$
declare rule text;
begin
  select pg_catalog.pg_get_constraintdef(oid) into strict rule
    from pg_catalog.pg_constraint where conrelid = 'public.posts'::regclass
    and conname = 'posts_content_check' and contype = 'c' and convalidated;
  if rule = 'CHECK ((char_length(content) <= 280))' then
    alter table public.posts drop constraint posts_content_check,
      add constraint posts_content_check check (char_length(content) <= 4000);
  elsif rule <> 'CHECK ((char_length(content) <= 4000))' then
    raise exception 'Unexpected posts content rule, aborting';
  end if;
end $$;
commit;