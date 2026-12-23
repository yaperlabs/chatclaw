// Read-only Base upgrade gate. No private keys, transaction submission or signing.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AbiCoder, Interface, Contract, JsonRpcProvider, ZeroHash, getBytes, keccak256, zeroPadValue } from 'ethers'
import pins from './base.json' with { type: 'json' }
const root = import.meta.dirname
const baseline = '9d595fb7775678cd46f8eb7b2d56d9f8b021f0e6'
function build(ref) {
  const cwd = mkdtempSync(join(tmpdir(), 'jobs-check-'))
  try {
    const input = execFileSync('git',['archive',ref,'src','foundry.toml','package-lock.json'],{cwd:root})
    execFileSync('tar',['-xf','-'],{cwd,input})
    symlinkSync(join(root,'node_modules'),join(cwd,'node_modules'),'dir')
    const layout = JSON.parse(execFileSync('forge',['inspect','JobsV2','storageLayout','--json'],{cwd}))
    execFileSync('forge',['build','--offline','--root',cwd],{cwd})
    const artifact = JSON.parse(readFileSync(join(cwd,'out/JobsV2.sol/JobsV2.json')))
    const field = ({label,slot,offset,type}) => ({label,slot,offset,type:describe(type)})
    function describe(id) {
      const {label,encoding,numberOfBytes,key,value,base,members} = layout.types[id]
      return {label,encoding,numberOfBytes,key:key && describe(key),value:value && describe(value),base:base && describe(base),members:members?.map(field)}
    }
    return {fields:layout.storage.map(field),artifact}
  } finally { rmSync(cwd,{recursive:true,force:true}) }
}
function compatible(old,next) {
  assert.ok(old.length && next.length >= old.length)
  const byName = new Map(next.map(f=>[f.label,f]))
  assert.equal(byName.size,next.length)
  for (const f of old) assert.deepEqual(byName.get(f.label),f)
  let end = 0n
  for (const f of [...next].sort((a,b)=>BigInt(a.slot)===BigInt(b.slot)?a.offset-b.offset:BigInt(a.slot)<BigInt(b.slot)?-1:1)) {
    const start = BigInt(f.slot)*32n + BigInt(f.offset)
    assert.ok(start>=end,`Overlapping field ${f.label}`)
    end = start + BigInt(f.type.numberOfBytes)
  }
}
const old = build(baseline), next = build('HEAD')
compatible(old.fields,next.fields)
const bad = structuredClone(next.fields)
bad.find(f=>f.label==='settings').type.members[0].offset++
assert.throws(()=>compatible(old.fields,bad))
assert.throws(()=>compatible(old.fields,[...next.fields,{...next.fields[0],label:'collision'}]))
console.log('Storage compatible:',old.fields.length,'preserved;',next.fields.length-old.fields.length,'added. Negative checks passed.')
const target = '0xd99b3464EEE93C319993C5f40244985cE33C125c'
const treasury = '0x373DFbdE11EB02B1605bC7eB1E25a6bb7Abd38b2'
const arbiter = '0xF7A27e282EF3817905A59411663d8931A187f604'
const token = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'
const ready = 1798054845n, deadline = ready + 7n*86400n
function runtimeHash(artifact,address) {
  const runtime = getBytes(artifact.deployedBytecode.object)
  const refs = Object.values(artifact.deployedBytecode.immutableReferences)
  assert.equal(refs.length,1)
  for (const {start,length} of refs[0]) runtime.set(getBytes(zeroPadValue(address,length)),start)
  return keccak256(runtime)
}
assert.equal(runtimeHash(old.artifact,pins.impl),pins.implHash)
const targetHash = runtimeHash(next.artifact,target)
assert.equal(targetHash,'0xa05fd7ab12b86b58605261d36cb4811e74faa1e0d3999c6e1939fa3e613eb19a')
const data = new Interface(next.artifact.abi).encodeFunctionData('upgradeToAndCall',[target,'0x'])
const proposal = keccak256(AbiCoder.defaultAbiCoder().encode(['bytes32','bytes'],[targetHash,data]))
function phase(r) {
  assert.equal(r.open,false)
  assert.equal(r.activeJobs,0n)
  if (r.impl === BigInt(target)) {
    assert.equal(r.pendingUpgrade,ZeroHash)
    assert.equal(r.readyAt,0n)
    assert.equal(r.revision,2n)
    return 'upgraded-closed'
  }
  assert.equal(r.impl,BigInt(pins.impl))
  assert.equal(r.revision,1n)
  assert.equal(r.pendingUpgrade,proposal)
  assert.equal(r.readyAt,ready)
  assert.ok(r.time<=deadline,'Upgrade expired')
  return r.time<ready?'scheduled':'ready'
}
const fixture = {impl:BigInt(pins.impl),revision:1n,pendingUpgrade:proposal,readyAt:ready,open:false,activeJobs:0n,time:ready}
assert.equal(phase({...fixture,time:ready-1n}),'scheduled')
assert.equal(phase(fixture),'ready')
assert.equal(phase({...fixture,time:deadline}),'ready')
for (const delta of [{time:deadline+1n},{pendingUpgrade:ZeroHash},{open:true},{activeJobs:1n},{impl:BigInt(target)}])
  assert.throws(()=>phase({...fixture,...delta}))
assert.equal(phase({...fixture,impl:BigInt(target),revision:2n,pendingUpgrade:ZeroHash,readyAt:0n}),'upgraded-closed')
const providers = ['https://mainnet.base.org','https://base-rpc.publicnode.com'].map(url=>new JsonRpcProvider(url,undefined,{batchMaxCount:1}))
try {
  const blockTag = Math.min(...await Promise.all(providers.map(p=>p.getBlockNumber()))) - 5
  const reports = await Promise.all(providers.map(async p=>{
    assert.equal(Number((await p.getNetwork()).chainId),pins.chainId)
    const proxy = new Contract(pins.proxy,next.artifact.abi,p)
    const block = await p.getBlock(blockTag)
    assert.ok(Math.abs(Date.now()/1000-block.timestamp)<120,'Stale Base block')
    for (const [address,hash] of [[pins.proxy,pins.proxyHash],[pins.impl,pins.implHash],[target,targetHash]])
      assert.equal(keccak256(await p.getCode(address,blockTag)),hash)
    const impl = BigInt(await p.getStorage(pins.proxy,'0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc',blockTag))
    const names = ['pendingUpgrade','readyAt','activeJobs','open','revision','owner','treasury','arbiter','token']
    const r = Object.fromEntries(await Promise.all(names.map(async name=>[name,await proxy[name]({blockTag})])))
    assert.deepEqual([r.owner,r.treasury,r.arbiter,r.token],[treasury,treasury,arbiter,token])
    const report = {...r,impl,blockTag,hash:block.hash,time:BigInt(block.timestamp)}
    report.phase = phase(report)
    if (report.phase==='ready') assert.equal(await p.call({from:treasury,to:pins.proxy,data,value:0n,blockTag}),'0x')
    if (report.phase==='upgraded-closed') assert.equal(await proxy.reviewFor(2000000n,{blockTag}),43200n)
    assert.equal((await p.getBlock(blockTag)).hash,block.hash)
    return report
  }))
  assert.deepEqual(...reports)
  console.log('Two RPCs agree:',reports[0])
  console.log('Owner window UTC:',...[ready,deadline].map(t=>new Date(Number(t)*1000).toISOString()))
} finally { providers.forEach(p=>p.destroy()) }
