// Read-only planner. Reconcile a confirmed transaction before rescanning from zero.
import assert from 'node:assert/strict'
import { AbiCoder, Contract, keccak256, zeroPadValue } from 'ethers'
import base from '../base.json' with { type: 'json' }
import pins from './base.json' with { type: 'json' }
const slot =
  '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc'
const coder = AbiCoder.defaultAbiCoder()
export const abi = [
  'function activeJobs() view returns (uint256)',
  'function checkUpkeep(bytes) view returns (bool,bytes)',
  'function performUpkeep(bytes)',
  'function jobs(bytes32) view returns(address owner,address agent,address seller,uint256,uint256 deadline,uint256,bytes32,bytes32,uint8 state)',
  ...['owner', 'treasury', 'arbiter', 'token'].map(
    (name) => `function ${name}() view returns(address)`,
  ),
]
export async function plan(rpc, config, from) {
  const { chainId, proxy, impl, proxyHash, implHash } = config
  assert.equal(Number(await rpc.send('eth_chainId', [])), chainId)
  if (chainId === 8453) {
    for (const k of ['proxy', 'impl', 'proxyHash', 'implHash'])
      assert.equal(config[k], pins[k])
  } else {
    assert.equal(chainId, 31337)
    assert.equal(new URL(rpc._getConnection().url).hostname, '127.0.0.1')
  }
  const block = await rpc.getBlock('latest')
  const blockTag = block.number
  const jobs = new Contract(proxy, abi, rpc)
  assert.equal(keccak256(await rpc.getCode(proxy, blockTag)), proxyHash)
  assert.equal(
    await rpc.getStorage(proxy, slot, blockTag),
    zeroPadValue(impl, 32),
  )
  assert.equal(keccak256(await rpc.getCode(impl, blockTag)), implHash)
  for (const k of ['owner', 'treasury', 'arbiter', 'token']) {
    assert.equal(
      await jobs[k]({ blockTag }),
      base[k === 'owner' ? 'treasury' : k],
    )
  }
  const active = await jobs.activeJobs({ blockTag })
  const result = {
    blockHash: block.hash,
    blockNumber: blockTag,
    active: active.toString(),
    status: 'idle',
  }
  if (
    implHash ===
    '0xb99dec2c67f2ecba65a5eaa0f48d1c4d3bfb9684d72e418d17ba6b56f1c4e1d1'
  ) {
    result.status = 'upgrade-required'
  } else {
    for (let offset = 0n; offset < active; offset += 100n) {
      const page = coder.encode(['uint256'], [offset])
      const [due, payload] = await jobs.checkUpkeep(page, { blockTag })
      if (!due) continue
      const [id, deadline] = coder.decode(['bytes32', 'uint256'], payload)
      const job = await jobs.jobs(id, { blockTag })
      assert.equal(job.deadline, deadline)
      assert(deadline < BigInt(block.timestamp) && [1n, 2n].includes(job.state))
      await jobs.performUpkeep.staticCall(payload, { from, blockTag })
      result.status = job.state === 2n ? 'seller-credit' : 'buyer-refund'
      result.id = id
      result.transaction = {
        chainId,
        from,
        to: proxy,
        value: 0n,
        data: jobs.interface.encodeFunctionData('performUpkeep', [payload]),
      }
      break
    }
  }
  assert.equal((await rpc.getBlock(blockTag)).hash, block.hash)
  assert.equal(Number(await rpc.send('eth_chainId', [])), chainId)
  return result
}
