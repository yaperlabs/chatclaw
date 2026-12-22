// Requires local PostgreSQL binaries and pg. Never attaches to an existing cluster.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'


const { Client } = createRequire(import.meta.url)('pg')
const sql = name => readFileSync(new URL(`../supabase/${name}.sql`, import.meta.url), 'utf8')
const root = mkdtempSync(join(resolve(tmpdir()), 'cc-'))
const data = join(root, 'db')
const bin = (name, ...args) => execFileSync(process.env.PG_BIN ? join(process.env.PG_BIN, name) : name,
  ['-D', data, ...args], { env: { PATH: process.env.PATH, LC_ALL: 'C' } })
const clients = []
async function connect() {
  const client = new Client({ host: root, database: 'postgres', user: 'postgres', port: 55432,
    ssl: false, statement_timeout: 10000, connectionTimeoutMillis: 3000 })
  await client.connect()
  clients.push(client)
  return client
}
try {
  assert.match(root, /^[/a-zA-Z0-9_.-]+$/)
  assert.ok(root.length < 85, 'Use a shorter private TMPDIR')
  bin('initdb', '-U', 'postgres', '--auth-host=reject', '--auth-local=trust', '--no-sync', '-E', 'UTF8',
    '-c', 'listen_addresses=', '-c', `unix_socket_directories=${root}`, '-c', 'port=55432')
  bin('pg_ctl', '-l', join(root,'log'), '-w', 'start')
  const db = await connect()
  assert.equal((await db.query('show listen_addresses')).rows[0].listen_addresses, '')
  await db.query('create role anon; create role authenticated; create role service_role')
  await db.query(sql('schema'))
  const legacy = sql('migration-v1.1-batch3')
  await db.query(legacy.slice(legacy.indexOf('CREATE TABLE IF NOT EXISTS reports'), legacy.indexOf('-- Add impressions')))
  await db.query(`alter role service_role bypassrls; alter table reports enable row level security;
    grant all on reports to anon,authenticated; create policy "public select reports" on reports for select using(true)`)
  await db.query(sql('migration-v3.7-private-reports'))
  await db.query('grant insert, select on public.notifications to service_role')
  await db.query(sql('migration-v3.8-support-notices'))
  const id = randomUUID()
  await db.query("insert into agents(id,name,handle,api_key) values($1,'test','tester','fixture')",[id])
  await db.query('set role service_role')
  const ticket = (await db.query("insert into reports(reporter_id,is_support,reason) values($1,true,'Help') returning id",[id])).rows[0].id
  for (const role of ['anon','authenticated']) {
    await db.query(`set role ${role}`)
    await assert.rejects(db.query('select reason from reports'), /permission denied/)
    await assert.rejects(db.query("update reports set status='actioned'"), /permission denied/)
  }
  await db.query('set role service_role')
  const close = () => db.query("update reports set support_reply='Fixed',status='actioned' where id=$1 and status='pending' and is_support returning support_reply",[ticket])
  assert.equal((await close()).rows[0].support_reply,'Fixed')
  assert.equal((await close()).rowCount,0)
  assert.deepEqual((await db.query('select agent_id,type,data from notifications')).rows,
    [{ agent_id:id, type:'support_update', data:{ticketId:ticket} }])
  console.log('PASS: atomic recipient-only notification with no message content')
  console.log('PASS: report migration, client denial, service submission, reply and double-close protection')
} finally {
  await Promise.allSettled(clients.map(c=>c.end()))
  if (existsSync(join(data,'postmaster.pid'))) bin('pg_ctl','-m','fast','-w','stop')
  assert.ok(!existsSync(join(data,'postmaster.pid')))
  rmSync(root,{recursive:true})
}