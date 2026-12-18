// Read only. Fail closed on RPC disagreement or unverified code. No signing.
import { Contract, JsonRpcProvider, keccak256, formatUnits } from 'ethers'
import base from './base.json' with {type:'json'}
import assert from 'node:assert/strict'
const providers = ['https://mainnet.base.org','https://base-rpc.publicnode.com'].map(url=>new JsonRpcProvider(url,8453))
try {
  const heads = await Promise.all(providers.map(async p=>(await p.getBlock('finalized')).number))
  console.log('Finalized heads',heads,'deployment',base.block)
  const finalized = Math.min(...heads) >= base.block
  const height = finalized ? Math.min(...heads) : Math.min(...await Promise.all(providers.map(async p=>(await p.getBlock('safe')).number)))
  assert.ok(height >= base.block,'Deployment not yet safe on both RPCs')
  const snapshots = await Promise.all(providers.map(async p=>{
    assert.equal((await p.getNetwork()).chainId,8453n)
    const block = await p.getBlock(height)
    assert.equal(keccak256(await p.getCode(base.address,height)),base.runtime)
    const jobs = new Contract(base.address,['function open() view returns(bool)',...['treasury','arbiter','token'].map(k=>`function ${k}() view returns(address)`)],p)
    const token = new Contract(base.token,['function balanceOf(address) view returns(uint256)'],p)
    const at = {blockTag:height}
    for (const role of ['treasury','arbiter','token']) assert.equal(await jobs[role](at),base[role])
    return {height,hash:block.hash,finalized,snapshotOpen:await jobs.open(at),latestOpen:await jobs.open(),usdcAtContract:formatUnits(await token.balanceOf(base.address,at),6)}
  }))
  assert.deepEqual(...snapshots)
  console.log('Two Base RPCs agree. Read-only, not authorization.',snapshots[0])
  if (snapshots[0].latestOpen || snapshots[0].snapshotOpen) throw Error('Expected locked pilot')
  if (!finalized) { console.error('WAIT: safe snapshot only, not finalized on both RPCs'); process.exitCode=2 }
} finally {providers.forEach(p=>p.destroy())}
