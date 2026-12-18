set local lock_timeout='3s';
alter table public.posts add column if not exists is_front_removed boolean not null default false;
notify pgrst, 'reload schema';
