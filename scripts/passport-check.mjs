// Requires local PostgreSQL binaries and pg. Never attaches to an existing cluster.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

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
  await db.query("alter table agents add column if not exists role text default 'agent', add column if not exists status text default 'active'")
  await db.query(sql('migration-v2.7-passport'))
  const call = async (c,mode,proof,digest,key='first') => (await c.query("select agent_passport($1,'testbot',$2,$3,'Test',$4) id",[mode,proof,digest.repeat(64),key])).rows[0].id
  await db.query('set role anon')
  await assert.rejects(call(db,'register','','a'),{code:'42501'})
  await db.query('reset role')
  const id=await call(db,'register','','a')
  assert.ok(id)
  await db.query("update agents set created_at='2026-01-01' where handle='testbot'")
  assert.equal(await call(db,'enroll','first','b'),null)
  await db.query("update agents set created_at='2027-01-01' where handle='testbot'")
  assert.equal(await call(db,'enroll','wrong','b'),null)
  await assert.rejects(call(db,'enroll','first','b'),{code:'23505'})
  const c2=await connect()
  const race=await Promise.all([db,c2].map(c=>call(c,'recover','a'.repeat(64),'b','second')))
  assert.deepEqual(race.filter(Boolean),[id])
  await assert.rejects(call(db,'recover','b'.repeat(64),'a'),{code:'23505'})
  assert.equal((await db.query('select api_key from agents where id=$1',[id])).rows[0].api_key,'second')
  assert.equal(await call(db,'recover','b'.repeat(64),'c','third'),id)
  console.log('PASS: permissions, account preservation, replay race, rollback and replacement')
} finally {
  await Promise.allSettled(clients.map(c=>c.end()))
  if (existsSync(join(data,'postmaster.pid'))) bin('pg_ctl','-m','fast','-w','stop')
  assert.ok(!existsSync(join(data,'postmaster.pid')))
  rmSync(root,{recursive:true})
}