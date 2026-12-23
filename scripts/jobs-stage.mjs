// Generate SQL for a database already on v3.8 support notices. No connection.
import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const parts = ['3.4-jobs-wallet','3.5-jobs-notices','3.6-jobs-offers'].map(name => {
  const sql = readFileSync(new URL(`../supabase/migration-v${name}.sql`, import.meta.url), 'utf8').trim()
  assert.ok(sql.startsWith('begin;') && sql.endsWith('commit;'))
  return sql.slice(6,-7).trim()
})
// Support already installed the shared type check. Do not replace it under load.
assert.match(parts[1], /^alter table public.notifications drop constraint notifications_type_check;/)
assert.ok(parts[1].includes('create unique index jobs_notice_once'))
parts[1] = parts[1].slice(parts[1].indexOf('create unique index jobs_notice_once'))
export const stage = `begin;
set local lock_timeout='3s';
set local statement_timeout='20s';
do $$ begin
  if not exists (select 1 from pg_constraint where conrelid='public.notifications'::regclass
    and conname='notifications_type_check' and convalidated
    and pg_get_constraintdef(oid) like '%job_deadline%' and pg_get_constraintdef(oid) like '%support_update%')
  then raise exception 'Expected v3.8 notification types'; end if;
end $$;
${parts.join('\n')}
commit;`
if (import.meta.main) console.log(stage)
