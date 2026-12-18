// Disposable loopback-only Base fork. No mainnet signer or broadcast.
import {spawn} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {setTimeout as wait} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {JsonRpcProvider, JsonRpcSigner, Contract, id, keccak256} from 'ethers'
import base from './base.json' with {type:'json'}
import {pilot} from './pilot.mjs'

const node = spawn('anvil',['--fork-url','https://base-rpc.publicnode.com','--chain-id','31337','--host','127.0.0.1','--port','18551','--no-cors','--silent'],{stdio:['ignore','ignore','inherit']})
const rpc = new JsonRpcProvider('http://127.0.0.1:18551',31337,{cacheTimeout:-1,pollingInterval:100})
try {
  for (let i=0;i<60;i++) {
    await wait(250)
    assert.equal(node.exitCode,null)
    if (await fetch('http://127.0.0.1:18551').catch(()=>null)) break
  }
  assert.equal(await rpc.send('eth_chainId',[]),'0x7a69')
  assert.match(await rpc.send('web3_clientVersion',[]),/anvil/i)
  assert.equal(keccak256(await rpc.getCode(base.address)),base.runtime)
  console.log('Pinned Base fork', await rpc.getBlockNumber())
  const [owner,agent,seller,minter] = await Promise.all([0,1,2,3].map(i=>rpc.getSigner(i)))
  const jobs = new Contract(base.address,JSON.parse(readFileSync(new URL('./out/Jobs.sol/Jobs.json',import.meta.url))).abi,owner)
  const usdc = new Contract(base.token,['function masterMinter() view returns(address)','function configureMinter(address,uint256) returns(bool)','function mint(address,uint256) returns(bool)','function approve(address,uint256) returns(bool)','function balanceOf(address) view returns(uint256)'],owner)
  assert.equal(await jobs.open(),false)
  assert.equal(await jobs.token(),base.token)
  assert.equal(await jobs.treasury(),base.treasury)
  const send = async tx => assert.equal((await (await tx).wait()).status,1)
  async function localRole(address) {
    await rpc.send('anvil_impersonateAccount',[address])
    await rpc.send('anvil_setBalance',[address,'0xde0b6b3a7640000'])
    return new JsonRpcSigner(rpc,address)
  }
  const admin = jobs.connect(await localRole(base.treasury))
  const issuer = usdc.connect(await localRole(await usdc.masterMinter()))
  const total = 40000000n
  await send(issuer.configureMinter(minter.address,total))
  await send(usdc.connect(minter).mint(owner.address,total))
  await send(usdc.approve(base.address,total))
  await assert.rejects(jobs.deposit.staticCall(total),/closed/)
  for (const who of [owner,agent,seller]) await send(admin.invite(who.address,true))
  await send(admin.setOpen(true))
  await send(jobs.deposit(total))
  const now = (await rpc.getBlock('latest')).timestamp
  await send(jobs.configure(agent.address,20000000n,total,total,now+604800))
  await send(jobs.allowSeller(agent.address,seller.address,true))
  const client = pilot(31337n)
  const roster = new Map([['buyer',{owner:owner.address,agent:agent.address}],['vendor',{seller:seller.address}]])
  async function hire(order) {
    const quote = {buyerId:'buyer',sellerId:'vendor',owner:owner.address,agent:agent.address,seller:seller.address,
      order:id(order),scope:id('fork scope'),amount:'20000000',due:String(now+172800),validUntil:String(now+3600),version:'1'}
    const {domain,types} = client.typedData()
    const sig = {agent:await agent.signTypedData(domain,types,quote),seller:await seller.signTypedData(domain,types,quote)}
    assert.throws(()=>client.verify({...quote,scope:id('different')},sig,roster,now),/Wrong signer/)
    assert.throws(()=>client.verify(quote,sig,new Map(),now),/identity/)
    assert.throws(()=>client.verify(quote,sig,roster,now+3600),/limits/)
    assert.throws(()=>pilot().verify(quote,sig,roster,now),/Wrong signer/)
    const {key,request,terms} = await client.preflight(rpc,quote,sig,roster)
    const intent = client.verify(quote,sig,roster,now)
    assert.equal(await client.reconcile(rpc,intent,'latest'),null)
    await send(agent.sendTransaction(request))
    assert.equal((await client.reconcile(rpc,intent,'latest')).state,'Funded')
    await assert.rejects(client.reconcile(rpc,{...intent,terms:id('wrong')},'latest'),/mismatch/)
    assert.equal((await jobs.jobs(key)).terms,terms)
    await assert.rejects(client.preflight(rpc,quote,sig,roster),e=>e.code==='CALL_EXCEPTION')
    return key
  }
  const first = await hire('one')
  const second = await hire('two')
  await send(jobs.connect(seller).deliver(first,id('fork delivery')))
  await send(jobs.connect(agent).approve(first))
  assert.equal(await jobs.balance(base.treasury),600000n)
  const before = await usdc.balanceOf(seller.address)
  await send(jobs.connect(seller).withdraw(19400000n))
  assert.equal(await usdc.balanceOf(seller.address)-before,19400000n)
  await send(jobs.connect(await localRole(base.arbiter)).setOpen(false))
  assert.equal(await jobs.open(),false)
  await rpc.send('evm_increaseTime',[172801])
  await rpc.send('evm_mine',[])
  await send(jobs.expire(second))
  await send(jobs.withdraw(20000000n))
  assert.equal((await jobs.jobs(second)).state,5n)
  assert.equal(await usdc.balanceOf(base.address),600000n)
  console.log('FORK ONLY: dual signatures, roster, tamper, expiry, chain separation, duplicate rejection, seller withdrawal 19.40, fee 0.60, paused refund 20 PASS')
} finally {rpc.destroy();node.kill()}
