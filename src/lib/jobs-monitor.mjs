import { Contract, JsonRpcProvider, ZeroAddress, formatUnits, id } from 'ethers'
import { plan, abi } from '../../escrow/v2/keeper.mjs'
import base from '../../escrow/base.json' with { type: 'json' }
import pins from '../../escrow/v2/base.json' with { type: 'json' }
const money = (n) => formatUnits(n, 6) + ' USDC'
async function activity(rpc, j, blockTag, active) {
  const logs = await rpc.getLogs({
    address: j.target,
    topics: [id('Changed(bytes32,uint8,uint256)')],
    fromBlock: blockTag - 499,
    toBlock: blockTag,
  })
  const keys = [...new Set(logs.reverse().map((l) => l.topics[1]))]
  const rows = await Promise.all(
    keys.slice(0, 12).map(async (key) => {
      const job = await j.jobs(key, { blockTag })
      const fee =
        job.state === 4n
          ? (job[3] * (await j.agreed(key, { blockTag }))[2]) / 10000n
          : 0n
      return {
        key,
        fee,
        state: Number(job.state),
        amount: job[3],
        deadline: Number(job.deadline),
      }
    }),
  )
  const live = rows.filter((r) => r.state >= 1 && r.state <= 3)
  return {
    partial: live.length !== Number(active),
    locked: money(live.reduce((n, r) => n + r.amount, 0n)),
    fees:
      keys.length > 12
        ? 'More than 12 jobs: unavailable'
        : money(rows.reduce((n, r) => n + r.fee, 0n)),
    disputes: live
      .filter((r) => r.state === 3)
      .map((r) => ({
        key: r.key,
        amount: money(r.amount),
        due: new Date(r.deadline * 1000).toUTCString(),
      })),
  }
}
// Only public chain data. Coalesce concurrent requests and cache failures too.
let nextRead = 0
let reading
let busy = false
export function snapshot() {
  if (!process.env.VERCEL_ENV && process.env.JOBS_V2_CONFIG)
    return readSnapshot()
  if (!busy && Date.now() >= nextRead) {
    busy = true
    reading = readSnapshot().finally(() => {
      nextRead = Date.now() + 30000
      busy = false
    })
  }
  return reading
}
async function readSnapshot() {
  let c = { ...pins, rpc: 'https://base-rpc.publicnode.com' }
  if (!process.env.VERCEL_ENV && process.env.JOBS_V2_CONFIG) {
    const local = JSON.parse(process.env.JOBS_V2_CONFIG)
    if (local.chainId === 31337 && local.rpc === 'http://127.0.0.1:18559')
      c = local
  }
  const rpc = new JsonRpcProvider(c.rpc, undefined, { cacheTimeout: -1 })
  try {
    const {
      blockHash,
      blockNumber: blockTag,
      active,
      status,
    } = await plan(rpc, c, ZeroAddress)
    const j = new Contract(
      c.proxy,
      [
        ...abi,
        'function balance(address) view returns(uint256)',
        'function open() view returns(bool)',
        'function readyAt() view returns(uint256)',
        'function setOpen(bool)',
        'function settings() view returns(uint128,uint128,uint16,uint32,uint32)',
        'function agreed(bytes32) view returns(uint128,uint128,uint16,uint32,uint32)',
      ],
      rpc,
    )
    const token = new Contract(
      base.token,
      ['function balanceOf(address) view returns(uint256)'],
      rpc,
    )
    const [credit, total, open, ready, settings, recent] = await Promise.all([
      j.balance(base.treasury, { blockTag }),
      token.balanceOf(c.proxy, { blockTag }),
      j.open({ blockTag }),
      j.readyAt({ blockTag }),
      j.settings({ blockTag }),
      activity(rpc, j, blockTag, active).catch(() => null),
    ])
    // plan verifies that owner() equals the pinned treasury at this block.
    const pause = open
      ? await j.setOpen
          .staticCall(false, { from: base.treasury, blockTag })
          .then(() => j.interface.encodeFunctionData('setOpen', [false]))
          .catch(() => null)
      : null
    if ((await rpc.getBlock(blockTag))?.hash !== blockHash)
      throw Error('Chain changed')
    return {
      fork: c.chainId === 31337,
      proxy: c.proxy,
      blockTag,
      active,
      status,
      credit: money(credit),
      total: money(total),
      open,
      ready: ready ? new Date(Number(ready) * 1000).toUTCString() : null,
      fee: Number(settings[2]) / 100,
      recent,
      pause,
    }
  } finally {
    rpc.destroy()
  }
}
