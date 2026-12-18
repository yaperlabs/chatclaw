import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { JsonRpcProvider, ContractFactory, keccak256, id, ZeroHash } from 'ethers'
import { openEscrow, hireAgent, jobStatus } from '../src/lib/jobs-escrow.mjs'

const chain = spawn('anvil', ['--silent','--host','127.0.0.1','--port','18549','--chain-id','31337','--no-cors'], {stdio:'ignore'})
let web
const rpc = new JsonRpcProvider('http://127.0.0.1:18549',31337,{cacheTimeout:-1,pollingInterval:75})
function stop() { web?.kill(); chain.kill(); rpc.destroy() }
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
try {
  await delay(700)
  assert.equal(chain.exitCode,null)
  assert.equal(await rpc.send('eth_chainId',[]),'0x7a69')
  assert.equal(await rpc.getBlockNumber(),0)
  const [owner,agent,seller,fee,judge] = await Promise.all([0,1,2,3,4].map(i => rpc.getSigner(i)))
  async function deploy(name,...args) {
    const artifact = JSON.parse(readFileSync(new URL(`./out/${name}.sol/${name}.json`,import.meta.url)))
    const c = await new ContractFactory(artifact.abi,artifact.bytecode.object,owner).deploy(...args)
    assert.equal((await c.deploymentTransaction().wait()).status,1)
    return c
  }
  const token = await deploy('LocalUSD')
  const vault = await deploy('Jobs',token.target,fee.address,judge.address)
  const pin = keccak256(await rpc.getCode(vault.target))
  await assert.rejects(openEscrow(rpc,vault.target,ZeroHash),/Unexpected/)
  const jobs = await openEscrow(rpc,vault.target,pin)
  assert.equal(await vault.token(),token.target)
  assert.equal(await vault.arbiter(),judge.address)
  assert.equal(await vault.treasury(),fee.address)
  const send = async tx => assert.equal((await (await tx).wait()).status,1)
  const now = (await rpc.getBlock('latest')).timestamp
  assert.equal(await vault.open(),false)
  for (const account of [owner,agent,seller]) await send(vault.connect(fee).invite(account.address,true))
  await send(vault.connect(fee).setOpen(true))
  await send(token.approve(vault.target,100000000n))
  await send(vault.deposit(100000000n))
  await send(vault.configure(agent.address,30000000n,50000000n,90000000n,now+604800))
  await send(vault.allowSeller(agent.address,seller.address,true))
  const hire = order => hireAgent(jobs,agent,{owner:owner.address,order,seller:seller.address,units:20000000n,termsHash:id('local terms '+order),due:now+172800})
  const key = await hire('one')
  assert.equal((await jobStatus(jobs,key)).state,'Funded')
  await send(jobs.connect(seller).deliver(key,id('local delivery')))
  assert.equal((await jobStatus(jobs,key)).state,'Delivered')
  await send(jobs.connect(agent).approve(key))
  assert.equal(await jobs.balance(seller.address),19400000n)
  assert.equal(await jobs.balance(fee.address),600000n)
  await send(vault.connect(seller).withdraw(19400000n))
  assert.equal(await token.balanceOf(seller.address),19400000n)
  const other = await hire('two')
  await send(vault.revoke(agent.address))
  await rpc.send('evm_increaseTime',[172801]); await rpc.send('evm_mine',[])
  await send(vault.expire(other))
  assert.equal(await jobs.balance(owner.address),80000000n)
  assert.equal((await jobStatus(jobs,other)).state,'Refunded')
  console.log('Local deployment verified',vault.target,await jobStatus(jobs,key))
  if (process.argv.includes('--api')) {
    web = spawn(process.execPath,['node_modules/next/dist/bin/next','dev','-H','127.0.0.1','-p','3197'],{cwd:new URL('../',import.meta.url),env:{...process.env,JOBS_LAB_ADDRESS:vault.target,JOBS_LAB_HASH:pin},stdio:'inherit'})
    const get = ref => fetch('http://127.0.0.1:3197/api/jobs/escrow?id='+ref)
    for(let i=0;i<40;i++) { await delay(300); assert.equal(web.exitCode,null); if(await get('bad').catch(()=>null)) break }
    assert.equal((await get('bad')).status,400)
    assert.equal((await get(ZeroHash)).status,404)
    for(const ref of [key,other]) assert.deepEqual(await (await get(ref)).json(),await jobStatus(jobs,ref))
    console.log('Jobs API paid + refund + validation verified')
    const { chromium } = await import('playwright-core')
    const browser = await chromium.launch({channel:'chrome'})
    try {
      const page = await browser.newPage()
      page.setDefaultTimeout(8000)
      await page.goto('http://127.0.0.1:3197/jobs',{waitUntil:'domcontentloaded'})
      for (const [width,ref,state] of [[1440,key,'Paid'],[375,other,'Refunded']]) {
        await page.setViewportSize({width,height:850})
        await page.getByText('Check Base',{exact:true}).click()
        await page.getByText('Deposits locked on Base.',{exact:true}).waitFor({timeout:20000})
        assert(await page.locator('[aria-label="Base escrow"]').evaluate(el=>el.scrollWidth<=el.clientWidth))
        console.log(width,'Base locked')
        await page.getByLabel('Escrow job ID').fill(ref)
        await page.getByText('Check receipt',{exact:true}).click()
        const receipt = page.locator('output').filter({hasText:state})
        await receipt.waitFor()
        console.log(width,await receipt.textContent())
        assert(await page.locator('[aria-label="Local escrow"]').evaluate(el=>el.scrollWidth<=el.clientWidth))
      }
    } finally { await browser.close() }
  }
} finally { stop() }