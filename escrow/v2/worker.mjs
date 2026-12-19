import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, writeFileSync, renameSync } from 'node:fs'
import { homedir } from 'node:os'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { Contract, JsonRpcProvider, getAddress, id, ZeroAddress } from 'ethers'
import { plan, abi } from './keeper.mjs'
import { deadlineItem, member } from '../../src/lib/jobs-v2.mjs'
import { walletContext } from '../../src/lib/jobs-access.mjs'
import pins from './base.json' with { type: 'json' }

async function notify(rpc, c, local, db, jobs, head) {
  const block = await rpc.getBlock(head.blockNumber)
  assert.equal(block.hash, head.blockHash)
  assert(
    Number.isSafeInteger(c.startBlock) &&
      c.startBlock > 0 &&
      c.startBlock <= block.number,
  )
  local.exec(`create table if not exists cursor(n integer primary key,h text);
 create table if not exists tracked(k text primary key);
 create table if not exists closed_retry(k text primary key, attempts integer not null)`)
  const last = local.prepare('select * from cursor').get()
  let start = c.startBlock
  if (last && (await rpc.getBlock(last.n))?.hash === last.h) start = last.n + 1
  else local.exec('delete from tracked;delete from cursor;delete from closed_retry')
  for (let n = start; n <= block.number; n += 500) {
    const end = Math.min(n + 499, block.number)
    const hash = (await rpc.getBlock(end)).hash
    const logs = await rpc.getLogs({
      address: c.proxy,
      topics: [id('Changed(bytes32,uint8,uint256)')],
      fromBlock: n,
      toBlock: end,
    })
    assert.equal((await rpc.getBlock(end)).hash, hash)
    for (const log of logs)
      local
        .prepare('insert or ignore into tracked values(?)')
        .run(log.topics[1])
    local.exec('delete from cursor')
    local.prepare('insert into cursor values(?,?)').run(end, hash)
  }
  let sent = 0,
    skipped = 0
  for (const { k } of local.prepare('select k from tracked').all()) {
    const j = await jobs.jobs(k, { blockTag: block.number })
    assert(j.state > 0n)
    let complete = true
    for (const [role, address] of [
      ['buyer', j.agent],
      ['seller', j.seller],
    ]) {
      try {
        const m = member(
          c,
          c.members.find((x) => getAddress(x.wallet) === address)?.id,
        )
        assert(m.enabled === true && m.wallet === address)
        const { scope } = walletContext(c, m, 'agent')
        const item = deadlineItem(
          c,
          getAddress(c.proxy),
          k,
          role,
          j,
          block.timestamp,
        )
        const { data, error } = await db.rpc('jobs_notify', {
          p_actor: m.id,
          p_scope: scope,
          p_item: item,
        })
        assert(!error && typeof data === 'boolean')
        if (data) sent++
      } catch {
        complete = false
        skipped++
      }
    }
    // Never age out active jobs. Keep failed final notices for operator replay
    // without letting a missing wallet consume RPC calls forever.
    if (j.state < 4n) continue
    if (complete) {
      local.prepare('delete from closed_retry where k=?').run(k)
      local.prepare('delete from tracked where k=?').run(k)
    } else {
      local.prepare(`insert into closed_retry values(?,1)
        on conflict(k) do update set attempts=attempts+1`).run(k)
      local.prepare(`delete from tracked where k=? and k in
        (select k from closed_retry where attempts>=5)`).run(k)
    }
  }
  const { n } = local.prepare('select count(*) as n from closed_retry where attempts>=5').get()
  return n ? { sent, skipped, quarantined: n } : { sent, skipped }
}

// One state file per chain and proxy. No automatic retries of uncertain submissions.
export async function tick(rpc, c, local, db, from = ZeroAddress, submit) {
  const head = await plan(rpc, c, from)
  const { transaction, ...health } = head
  health.signing = false
  if (head.status === 'upgrade-required') return health
  const jobs = new Contract(c.proxy, abi, rpc)
  local.exec(
    'create table if not exists pending(slot integer primary key,k text,tx text)',
  )
  if (local.prepare('select * from pending').get())
    health.blocked = 'reconciliation-required'
  else if (transaction && submit) {
    // Only disposable loopback signers until production validation is available.
    assert.equal(c.chainId, 31337)
    local.prepare('insert into pending values(1,?,null)').run(head.id)
    const tx = await submit(transaction)
    local.prepare('update pending set tx=? where slot=1').run(tx.hash)
    const receipt = await tx.wait(1, 30000)
    assert.equal(receipt.status, 1)
    assert.equal(receipt.hash, tx.hash)
    assert.equal(receipt.to, getAddress(c.proxy))
    assert.equal(receipt.from, getAddress(from))
    assert.equal(
      (await rpc.getBlock(receipt.blockNumber)).hash,
      receipt.blockHash,
    )
    assert.equal(
      (await jobs.jobs(head.id, { blockTag: receipt.blockNumber })).state,
      head.status === 'seller-credit' ? 4n : 5n,
    )
    local.exec('delete from pending')
    health.settled = receipt.hash
  } else if (transaction) health.blocked = 'signer-disabled'
  if (db) {
    try {
      health.notifications = await notify(
        rpc,
        c,
        local,
        db,
        jobs,
        health.settled ? await plan(rpc, c, from) : head,
      )
    } catch {
      health.notifications = 'failed'
    }
  } else health.notifications = 'disabled'
  return health
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.umask(0o077)
  const dir = homedir() + '/.chatclaw-jobs'
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const local = new DatabaseSync(dir + '/base.sqlite')
  const rpc = new JsonRpcProvider('https://base-rpc.publicnode.com', 8453, {
    cacheTimeout: -1,
  })
  let result = { status: 'failed', signing: false }
  try {
    const cfg = process.env.JOBS_V2_CONFIG
      ? JSON.parse(process.env.JOBS_V2_CONFIG)
      : {}
    const db =
      process.env.JOBS_NOTICE_URL && process.env.JOBS_NOTICE_SERVICE_KEY
        ? (await import('@supabase/supabase-js')).createClient(
            process.env.JOBS_NOTICE_URL,
            process.env.JOBS_NOTICE_SERVICE_KEY,
            { auth: { persistSession: false, autoRefreshToken: false } },
          )
        : null
    result = await tick(
      rpc,
      { ...pins, members: cfg.members, startBlock: cfg.startBlock },
      local,
      db,
    )
  } catch {
    process.exitCode = 1
  } finally {
    rpc.destroy()
    local.close()
    const json = JSON.stringify({ ...result, at: new Date().toISOString() })
    writeFileSync(dir + '/health.tmp', json)
    renameSync(dir + '/health.tmp', dir + '/health.json')
    console.log(json)
  }
}
