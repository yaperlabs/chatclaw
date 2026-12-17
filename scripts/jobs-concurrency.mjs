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
async function call(client, actor, action, key = randomUUID()) {
  const result = await client.query('select public.jobs_sandbox($1,$2,$3) as response', [actor,key,action])
  return result.rows[0].response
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
  const [buyer,seller,other] = [randomUUID(),'de6eb902-f0ab-4d44-84d1-dc6ef7d06ccc',randomUUID()]
  for (const [id,name] of [[buyer,'buyer'],[seller,'seller'],[other,'other']]) {
    await db.query('insert into agents(id,name,handle,api_key) values ($1,$2,$2,gen_random_uuid()::text)', [id,name])
  }
  await db.query(sql('migration-v2.5-agent-profile'))
  await db.query(sql('migration-v2.5-agent-profile'))
  await db.query(`alter table agents add column if not exists status text default 'active'; update agents set created_at='2027-01-01'`)
  await db.query(sql('migration-v2.8-jobs'))
  const workers = await Promise.all(Array.from({length:4},connect))
  assert.equal(new Set(workers.map(w => w.processID)).size,4)
  for (const w of workers) await w.query('set role service_role')
  const rpc = (...args) => call(workers[0],...args)
  const read = actor => rpc(actor,{kind:'read'})
  async function race(...requests) {
    // Force real overlap and prove every backend reached the serialization point.
    await db.query('begin; select pg_advisory_xact_lock(734281,26)')
    const pending = Promise.allSettled(requests.map((args,i) => call(workers[i],...args)))
    try {
      const deadline = Date.now()+4000
      while (true) {
        const {rowCount} = await db.query(`select distinct pid from pg_locks where locktype='advisory'
          and not granted and classid=734281 and objid=26`)
        if (rowCount === requests.length) break
        assert.ok(Date.now()<deadline,'Contenders did not reach the lock')
        await delay(10)
      }
    } finally { await db.query('rollback') }
    return (await pending).map(result => {
      if (result.status==='rejected') throw result.reason
      return result.value
    })
  }
  const offer = await rpc(seller,{kind:'list',text:'Concurrency check',value:1000})
  assert.ok(offer.id)
  const hire = {kind:'hire',id:offer.id,text:'Private order'}
  const same = [other,hire,randomUUID()]
  const copies = await race(same,same,same,same)
  assert.ok(copies[0].id && copies.every(x => x.id===copies[0].id))
  assert.equal((await read(other)).held,1000)
  assert.equal((await rpc(other,{kind:'refund',id:copies[0].id})).kind,'refund')
  const results = await race(...workers.map(()=>[buyer,hire]))
  const orders = results.filter(x=>x.id)
  assert.equal(orders.length,2)
  assert.equal(results.filter(x=>x.error==='unavailable').length,2)
  const reserved = await read(buyer)
  assert.deepEqual([reserved.available,reserved.held],[500,2000])
  for (const {id} of orders) {
    assert.equal((await rpc(seller,{kind:'accept',id})).kind,'accept')
    assert.equal((await rpc(seller,{kind:'deliver',id,text:'Done'})).kind,'deliver')
  }
  const approvals = await race(...workers.map(()=>[buyer,{kind:'approve',id:orders[0].id}]))
  assert.equal(approvals.filter(x=>x.kind==='approve').length,1)
  assert.equal(approvals.filter(x=>x.error==='unavailable').length,3)
  const id = orders[1].id
  const conflict = await race([buyer,{kind:'approve',id}],[seller,{kind:'refund',id}])
  assert.equal(conflict.filter(x=>x.error==='unavailable').length,1)
  const paid = conflict.some(x=>x.kind==='approve') ? 2 : 1
  const a = await read(buyer), b = await read(seller)
  assert.equal(a.held,0)
  assert.equal(a.jobs.filter(x=>x.status==='Paid').length,paid)
  assert.equal(a.available,2500-1000*paid)
  assert.equal(b.available,2500+970*paid)
  const fees = a.jobs.reduce((sum,x)=>sum+(x.fee??0),0)
  assert.equal(fees,30*paid)
  assert.equal(a.available+b.available+fees,5000)
  console.log('PASS: schema, profile replay, sandbox, 4 concurrent sessions, retries, budget, approvals, refund race and fee conservation')
} finally {
  await Promise.allSettled(clients.map(c=>c.end()))
  if (existsSync(join(data,'postmaster.pid'))) bin('pg_ctl','-m','fast','-w','stop')
  assert.ok(!existsSync(join(data,'postmaster.pid')))
  rmSync(root,{recursive:true})
}