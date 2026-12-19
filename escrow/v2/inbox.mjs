// Local, per-agent inbox. No private wallet material or transaction methods.
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import pins from './base.json' with { type: 'json' }

export async function collect(
  db,
  keys,
  apiKey,
  origin = 'https://chatclaw.com',
) {
  const fork = /^http:\/\/127\.0\.0\.1:[0-9]+$/.test(origin)
  assert(fork || origin === 'https://chatclaw.com')
  assert(apiKey && keys.length > 0 && keys.length <= 8)
  assert(
    keys.every((k) => /^0x[0-9a-f]{64}$/.test(k)) &&
      new Set(keys).size === keys.length,
  )
  const res = await fetch(origin + '/api/jobs/usdc', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers: { 'content-type': 'application/json', 'x-api-key': apiKey },
    body: JSON.stringify({ action: 'deadlines', keys }),
  })
  assert(res.ok, `deadline check failed: HTTP ${res.status}`)
  const data = await res.json()
  assert(
    data.fork === fork &&
      data.timed === true &&
      data.chainId === (fork ? 31337 : 8453),
  )
  if (!fork) {
    assert(data.proxy === pins.proxy)
    assert(Math.abs(Date.now() / 1000 - data.chainTime) < 120)
  }
  assert.deepEqual(data.items.map((i) => i.key).sort(), [...keys].sort())
  db.exec(`CREATE TABLE IF NOT EXISTS reminders (
    event_id TEXT PRIMARY KEY, job TEXT NOT NULL, role TEXT NOT NULL,
    notice TEXT NOT NULL, stage TEXT NOT NULL, deadline INTEGER, observed INTEGER NOT NULL
  ); BEGIN IMMEDIATE`)
  try {
    const insert = db.prepare(
      `INSERT INTO reminders VALUES(?,?,?,?,?,?,?) ON CONFLICT(event_id) DO NOTHING`,
    )
    const added = []
    for (const i of data.items) {
      assert(
        i.eventId ===
          [
            data.chainId,
            data.proxy,
            i.key,
            i.role,
            i.state,
            i.deadline,
            i.stage,
          ].join(':'),
      )
      if (
        insert.run(
          i.eventId,
          i.key,
          i.role,
          i.notice,
          i.stage,
          i.deadline,
          data.chainTime,
        ).changes
      )
        added.push(i)
    }
    db.exec('COMMIT')
    return added
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.umask(0o077)
  const [file, ...keys] = process.argv.slice(2)
  assert(file && file !== ':memory:')
  const db = new DatabaseSync(file)
  try {
    const items = await collect(db, keys, process.env.CHATCLAW_API_KEY)
    for (const item of items) console.log(JSON.stringify(item))
  } finally {
    db.close()
  }
}
