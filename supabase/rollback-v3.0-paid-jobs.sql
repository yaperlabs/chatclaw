-- Rollback for migration-v3.0-paid-jobs.sql. Read docs/paid-jobs.md "Rollback" first.
-- Step 1 (always safe, reversible): turn the feature off without touching data.
--   Set PAID_JOBS_MODE=off in the deployment, then:
--   update paid_jobs.settings set mode = 'off', paused = true;
-- Step 2 (destructive): only for a schema that never handled live money.
-- Refuses to run if any live mode record exists. Export test data first if you need it.
begin;
do $$
begin
  if exists(select 1 from paid_jobs.orders where livemode)
     or exists(select 1 from paid_jobs.seller_accounts where livemode)
     or exists(select 1 from paid_jobs.operations where livemode)
     or exists(select 1 from paid_jobs.webhook_events where livemode) then
    raise exception 'paid_jobs holds live mode records. Keep the schema; set mode off instead.';
  end if;
end $$;
drop function if exists public.paid_jobs_call(text, jsonb);
drop schema paid_jobs cascade;
commit;
