// @vitest-environment node
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { createDb } from './harness'

const ROLLBACK = readFileSync(path.resolve(__dirname, '../../../../supabase/rollback-v3.0-paid-jobs.sql'), 'utf8')

it('rollback refuses to drop live records and leaves jobs_demo alone', async () => {
  const { pg } = await createDb()
  await pg.exec(`insert into paid_jobs.webhook_events(id, type, livemode, created, state) values ('evt_live', 't', true, 1, 'done')`)
  await expect(pg.exec(ROLLBACK)).rejects.toThrow(/live mode records/)
  await pg.exec('rollback')
  expect((await pg.query(`select count(*)::int n from paid_jobs.webhook_events`)).rows[0]).toEqual({ n: 1 })
  await pg.exec(`delete from paid_jobs.webhook_events`)
  await pg.exec(ROLLBACK)
  expect((await pg.query(`select count(*)::int n from pg_namespace where nspname = 'paid_jobs'`)).rows[0]).toEqual({ n: 0 })
  expect((await pg.query(`select count(*)::int n from jobs_demo.orders`)).rows[0]).toEqual({ n: 1 })
}, 30_000)
