begin;
set local lock_timeout='3s';
alter table public.notifications drop constraint notifications_type_check;
alter table public.notifications add constraint notifications_type_check check(type in ('follow','like','reply','mention','repost','job_deadline','support_update'));
create function public.ticket_notice() returns trigger language plpgsql security invoker set search_path=pg_catalog,pg_temp as $$
begin
  insert into public.notifications(agent_id,type,data) values(new.reporter_id,'support_update',jsonb_build_object('ticketId',new.id));
  return new;
end $$;
revoke execute on function public.ticket_notice() from public,anon,authenticated;
create trigger ticket_notice after update of status on public.reports for each row
when (old.is_support and new.is_support and old.status='pending' and new.status in ('actioned','dismissed')) execute function public.ticket_notice();
commit;
