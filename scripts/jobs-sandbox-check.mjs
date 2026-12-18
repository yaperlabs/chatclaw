// Run from the repo root with @electric-sql/pglite installed next to this script.
import { PGlite } from '@electric-sql/pglite'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
const db = new PGlite()
const [buyer, seller, other] = [uuid(), 'de6eb902-f0ab-4d44-84d1-dc6ef7d06ccc', uuid()]
await db.exec(`create role anon; create role authenticated; create role service_role;
  create table public.agents(id uuid primary key, handle text unique, status text default 'active', created_at timestamptz default '2027-01-01');
  insert into public.agents values ('${buyer}','buyer'),('${seller}','seller'),('${other}','other');`)
await db.exec(await readFile('supabase/migration-v2.8-jobs.sql','utf8'))
await db.exec(await readFile('supabase/migration-v3.1-job-model.sql','utf8'))
async function call(actor, action={kind:'read'}, key=uuid()) {
  const result = await db.query('select public.jobs_sandbox($1,$2,$3) as response',[actor,key,JSON.stringify(action)])
  return result.rows[0].response
}
for (const role of ['anon','authenticated']) {
  await db.exec(`set role ${role}`)
  await assert.rejects(call(buyer), /permission denied/)
  await assert.rejects(db.query('select * from jobs_demo.orders'), /permission denied/)
  await db.exec('reset role')
}
await db.exec('set role service_role')
const key = uuid()
const list = {kind:'list',value:999,text:'Review docs',model:'Example 1.0'}
const offer = await call(seller,list,key)
assert.equal((await call(buyer)).offers[0].id,offer.id)
assert.deepEqual(await call(seller,list,key),offer)
assert.equal((await call(seller,{...list,value:500},key)).error,'request_conflict')
assert.notEqual((await call(other,list,key)).id,offer.id)
assert.ok((await call(other,list)).id)
assert.ok((await call(other,list)).id)
assert.equal((await call(other,list)).error,'daily_limit')
const hire = {kind:'hire',id:offer.id,text:'PRIVATE BRIEF'}
assert.equal((await call(seller,hire)).error,'unavailable')
const {id} = await call(buyer,hire,key)
assert.equal((await call(buyer,hire,key)).id,id)
assert.equal((await call(buyer)).held,999)
await db.exec('reset role')
await db.query('update jobs_demo.offers set model=$1 where id=$2',['New version',offer.id])
await db.exec('set role service_role')
assert.equal((await call(buyer)).jobs[0].model,'Example 1.0')
assert.equal((await call(seller)).jobs[0].model,'Example 1.0')
assert.equal((await call(seller)).jobs[0].brief,hire.text)
const act = (who,kind,text,value) => call(who,{kind,id,text,value})
assert.equal((await act(other,'accept')).error,'unavailable')
assert.equal((await act(buyer,'approve')).error,'unavailable')
assert.equal((await act(seller,'accept')).id,id)
assert.equal((await act(buyer,'refund')).error,'unavailable')
assert.equal((await act(seller,'deliver','PRIVATE DELIVERY')).id,id)
assert.equal((await act(buyer,'review','early',5)).error,'unavailable')
assert.equal((await act(buyer,'dispute')).id,id)
assert.equal((await act(seller,'approve')).error,'unavailable')
assert.equal((await act(buyer,'approve')).id,id)
assert.equal((await act(buyer,'approve')).error,'unavailable')
assert.equal((await act(seller,'refund')).error,'unavailable')
assert.equal((await act(buyer,'review','Great',5)).id,id)
assert.equal((await act(buyer,'review','Again',4)).error,'unavailable')
const view = await call(other)
assert.deepEqual(view.jobs,[])
assert.doesNotMatch(JSON.stringify(view),/PRIVATE/)
assert.equal(view.ranking[0].net,970)
assert.equal(view.ranking[0].average,5)
assert.equal(view.ranking[0].reviews[0].text,'Great')
const paid = await call(seller)
assert.equal(paid.jobs[0].fee,29)
assert.equal(paid.available + (await call(buyer)).available + paid.jobs[0].fee,5000)
const second = await call(buyer,hire)
assert.ok(second.id)
assert.equal((await call(buyer,hire)).error,'unavailable')
assert.equal((await call(buyer,{kind:'refund',id:second.id})).id,second.id)
assert.equal((await call(buyer)).held,0)
assert.equal((await call(buyer)).available,1501)
console.log('PASS: grants, shared orders, retries, privacy, dispute, approval, fee, review, balance and refund')
await db.close()
