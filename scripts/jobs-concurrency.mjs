// Requires local PostgreSQL binaries and pg. Never attaches to an existing cluster.
import assert from 'node:assert/strict'
import { stage } from './jobs-stage.mjs'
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
  await assert.rejects(db.query(stage), /Expected v3.8/ )
  await db.query('rollback')
  await db.query(sql('migration-v3.8-support-notices').split('create function public.ticket_notice')[0]+'commit;')
  await db.query(`insert into public.notifications(agent_id,type) values ($1,'follow')`,[buyer])
  await db.query(stage)
  console.log('PASS: atomic staging against support notification types, missing prerequisite rejected')
  for (const role of ['anon','authenticated','service_role']) {
    for (const fn of ['jobs_wallet_proof(uuid,text,text,text,uuid)','jobs_notify(uuid,text,jsonb)','jobs_offers(uuid,text,jsonb,jsonb)']) {
      const check = await db.query(`select has_function_privilege($1,$2,'execute') as ok`,[role,`public.${fn}`])
      assert.equal(check.rows[0].ok,role==='service_role',`${role}: ${fn}`)
    }
    for (const table of ['jobs_identity.proofs','jobs_identity.offers','public.notifications']) {
      if (role==='service_role' && table==='public.notifications') continue
      const check = await db.query(`select relrowsecurity and not has_any_column_privilege($1,oid,'SELECT,INSERT,UPDATE,REFERENCES')
        and not has_table_privilege($1,oid,'DELETE,TRUNCATE,TRIGGER') as locked from pg_class where oid=$2::regclass`,[role,table])
      assert.equal(check.rows[0].locked,true,`${role}: ${table}`)
    }
  }
  {
    const scope = '0x' + 'a'.repeat(64)
    const proof = async (w,op,nonce=null) => (await w.query(
      `select public.jobs_wallet_proof($1,'agent',$2,$3,$4) as result`,[seller,scope,op,nonce])).rows[0].result
    const {nonce} = await proof(workers[0],'issue')
    assert.ok(nonce)
    const attempts = await Promise.allSettled(workers.map(w=>proof(w,'consume',nonce)))
    assert.equal(attempts.filter(a=>a.status==='fulfilled' && a.value.verifiedUntil).length,1)
    assert.equal(attempts.filter(a=>a.reason?.message==='invalid challenge').length,3)
    const item = {eventId:randomUUID(),key:'0x'+'b'.repeat(64),role:'seller'}
    const notify = async (w,actor,binding) => (await w.query(
      'select public.jobs_notify($1,$2,$3) as sent',[actor,binding,item])).rows[0].sent
    assert.equal(await notify(workers[0],other,scope),null)
    assert.equal(await notify(workers[0],seller,item.key),null)
    const notices = await Promise.all(workers.map(w=>notify(w,seller,scope)))
    assert.deepEqual(notices.sort(),[false,false,false,true])
    assert.deepEqual((await db.query(`select agent_id,type from public.notifications order by type`)).rows,
      [{agent_id:buyer,type:'follow'},{agent_id:seller,type:'job_deadline'}])
    console.log('PASS: RPC permissions, private tables, single-use wallet proof, recipient checks, notice deduplication and social history')
    const publish = async (worker,requestId) => (await worker.query(
      `select public.jobs_offers($1,'publish',$2,$3) as offer`,
      [seller,{requestId,title:'Research brief',model:'Research 2',amount:'2000000',oneRevision:false},{[seller]:scope}]
    )).rows[0].offer
    const retryId = randomUUID()
    const retries = await Promise.all(workers.map(w => publish(w,retryId)))
    assert.ok(retries[0]?.id)
    assert.equal(new Set(retries.map(r => r.id)).size,1)
    for (let i=0;i<8;i++) assert.ok(await publish(workers[0],randomUUID()))
    await db.query('begin')
    await db.query('select agent from jobs_identity.proofs where agent=$1 for update',[seller])
    const pendingOffers = Promise.allSettled(workers.map(w => publish(w,randomUUID())))
    try {
      const until = Date.now()+4000
      while ((await db.query(`select pid from pg_stat_activity where pid=any($1::int[]) and wait_event_type='Lock'`,[workers.map(w => w.processID)])).rowCount !== workers.length) {
        assert.ok(Date.now()<until,'Expected all four publishers waiting on the proof row')
        await delay(20)
        await db.query('select pg_stat_clear_snapshot()')
      }
    } finally { await db.query('rollback') }
    const results = await pendingOffers
    for (const result of results) assert.equal(result.status,'fulfilled')
    assert.equal(results.filter(r => r.value?.id).length,1)
    assert.equal((await db.query('select count(*)::int as n from jobs_identity.offers where seller=$1 and not closed',[seller])).rows[0].n,10)
    console.log('PASS: concurrent offer replay and four publishers competing for one remaining slot')
  }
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