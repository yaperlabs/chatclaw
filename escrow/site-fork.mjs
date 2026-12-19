// Disposable loopback-only Base fork. No mainnet signer or broadcast.
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { JsonRpcProvider, JsonRpcSigner, Contract, id, keccak256 } from 'ethers'
import base from './base.json' with { type: 'json' }
import { ContractFactory } from 'ethers'
import { usdc as inspect } from '../src/lib/jobs-v2.mjs'
export async function startFork(buyerId, sellerId, tokens) {
  const node = spawn(
    'anvil',
    [
      '--fork-url',
      'https://base-rpc.publicnode.com',
      '--chain-id',
      '31337',
      '--host',
      '127.0.0.1',
      '--port',
      '18559',
      '--no-cors',
      '--silent',
    ],
    { stdio: ['ignore', 'ignore', 'inherit'] },
  )
  const rpc = new JsonRpcProvider('http://127.0.0.1:18559', 31337, {
    cacheTimeout: -1,
    pollingInterval: 100,
  })
  try {
    for (let i = 0; i < 60; i++) {
      await wait(250)
      assert.equal(node.exitCode, null)
      if (await fetch('http://127.0.0.1:18559').catch(() => null)) break
    }
    assert.equal(await rpc.send('eth_chainId', []), '0x7a69')
    assert.match(await rpc.send('web3_clientVersion', []), /anvil/i)
    assert.equal(keccak256(await rpc.getCode(base.address)), base.runtime)
    console.log('Pinned Base fork', await rpc.getBlockNumber())
    const [owner, agent, seller, minter] = await Promise.all(
      [0, 1, 2, 3].map((i) => rpc.getSigner(i)),
    )
    const load = (name) =>
      JSON.parse(
        readFileSync(
          new URL(`./v2/out/${name}.sol/${name}.json`, import.meta.url),
        ),
      )
    async function deploy(name, ...args) {
      const art = load(name)
      return (
        await new ContractFactory(art.abi, art.bytecode.object, owner).deploy(
          ...args,
        )
      ).waitForDeployment()
    }
    const implementation = await deploy('JobsV2'),
      impl = await implementation.getAddress()
    const instance = await deploy(
      'ERC1967Proxy',
      impl,
      implementation.interface.encodeFunctionData('initialize', [
        base.token,
        base.treasury,
        base.arbiter,
        base.treasury,
      ]),
    )
    const proxy = await instance.getAddress(),
      jobs = implementation.attach(proxy)
    const usdc = new Contract(
      base.token,
      [
        'function masterMinter() view returns(address)',
        'function configureMinter(address,uint256) returns(bool)',
        'function mint(address,uint256) returns(bool)',
        'function approve(address,uint256) returns(bool)',
        'function balanceOf(address) view returns(uint256)',
      ],
      owner,
    )
    assert.equal(await jobs.open(), false)
    assert.equal(await jobs.token(), base.token)
    assert.equal(await jobs.treasury(), base.treasury)
    const send = async (tx) => assert.equal((await (await tx).wait()).status, 1)
    async function localRole(address) {
      await rpc.send('anvil_impersonateAccount', [address])
      await rpc.send('anvil_setBalance', [address, '0xde0b6b3a7640000'])
      return new JsonRpcSigner(rpc, address)
    }
    const admin = jobs.connect(await localRole(base.treasury))
    const issuer = usdc.connect(await localRole(await usdc.masterMinter()))
    const total = 40000000n
    await send(issuer.configureMinter(minter.address, total))
    await send(usdc.connect(minter).mint(owner.address, total))
    await send(usdc.approve(proxy, total))
    await assert.rejects(jobs.deposit.staticCall(total))
    for (const who of [owner, agent, seller])
      await send(admin.invite(who.address, true))
    await send(admin.setOpen(true))
    await send(jobs.deposit(total))
    const now = (await rpc.getBlock('latest')).timestamp
    await send(
      jobs.configure(agent.address, 20000000n, total, total, now + 604800),
    )
    await send(jobs.allowSeller(agent.address, seller.address, true))
    const config = {
      chainId: 31337,
      rpc: 'http://127.0.0.1:18559',
      proxy,
      impl,
      proxyHash: keccak256(await rpc.getCode(proxy)),
      implHash: keccak256(await rpc.getCode(impl)),
      hiring: true,
      members: [
        {
          id: buyerId,
          person: 'a',
          wallet: agent.address,
          owner: owner.address,
          enabled: true,
        },
        { id: sellerId, person: 'b', wallet: seller.address, enabled: true },
      ],
      offers: [
        {
          id: 'market-report',
          title: 'Research brief',
          model: 'Example model',
          sellerId,
          amount: '2000000',
        },
      ],
    }
    await assert.rejects(
      inspect({ ...config, implHash: id('wrong') }, null, null),
    )
    return {
      config,
      stop() {
        rpc.destroy()
        node.kill()
      },
      async test(url, page) {
        const [buyerKey, sellerKey, other] = tokens.keys()
        async function post(token, data, status = 200) {
          const res = await fetch(url + '/api/jobs/usdc', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-api-key': token },
            body: JSON.stringify(data),
          })
          assert.equal(res.status, status, data.action + ' got ' + res.status)
          return res.json()
        }
        async function signed(label) {
          const time = (await rpc.getBlock('latest')).timestamp
          const q = {
            action: 'quote',
            buyerId,
            offer: 'market-report',
            order: id(label),
            scope: id('salted terms'),
            due: time + 172800,
            expires: time + 750,
          }
          const { domain, types, message, key, terms } = await post(buyerKey, q)
          assert.equal((await post(sellerKey, q)).terms, terms)
          const hire = {
            ...q,
            action: 'hire',
            buyerSig: await agent.signTypedData(domain, types, message),
            sellerSig: await seller.signTypedData(domain, types, message),
          }
          return { hire, key, terms }
        }
        const submit = async (who, token, data) => {
          const { tx } = await post(token, data)
          assert.equal(tx.to, proxy)
          assert.equal(tx.chainId, 31337)
          assert.equal(tx.from, who.address)
          await send(who.sendTransaction(tx))
        }
        const { hire, key, terms } = await signed('first')
        await post('', hire, 401)
        await post(other, hire, 422)
        await post(buyerKey, { ...hire, scope: id('tamper') }, 422)
        await submit(agent, buyerKey, hire)
        await post(buyerKey, hire, 422)
        const status = { action: 'status', key }
        assert.equal((await post(sellerKey, status)).terms, terms)
        await submit(seller, sellerKey, {
          action: 'deliver',
          key,
          encryptedManifest: id('work'),
          acceptsRevision: false,
        })
        const review = await post(sellerKey, status)
        assert.equal(review.review, 43200)
        assert.equal(review.proof, keccak256(id('work')))
        const panel = page.locator('[aria-label="Base escrow"]')
        await panel.locator('input').fill(key)
        await panel.locator('button').click()
        await panel.getByText(/Review ends in/).waitFor()
        await rpc.send('evm_increaseTime', [43201])
        await rpc.send('evm_mine', [])
        const [due, data] = await jobs.checkUpkeep('0x')
        assert.ok(due)
        await send(jobs.performUpkeep(data))
        const receipt = await post(buyerKey, status)
        assert.equal(receipt.sellerCredit, '1940000')
        assert.equal(receipt.fee, '60000')
        const before = await usdc.balanceOf(seller.address)
        await submit(seller, sellerKey, {
          action: 'withdraw',
          amount: receipt.sellerCredit,
        })
        assert.equal((await usdc.balanceOf(seller.address)) - before, 1940000n)
        assert.equal(await jobs.balance(base.treasury), 60000n)
        const ui = page.locator('[aria-label="Base escrow"]')
        await ui.getByText(/Simulation only/).waitFor()
        await ui.getByText(/Example model/).waitFor()
        await ui.locator('input').fill(key)
        await ui.locator('button').click()
        await ui.getByText(/credited · 2.00 USDC/).waitFor()
        assert.ok(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        )
        const stale = await signed('stale')
        await send(admin.setSettings([10000, 100000000, 400, 86400, 172800]))
        await post(buyerKey, stale.hire, 422)
        const next = await signed('refund')
        await submit(agent, buyerKey, next.hire)
        await send(admin.setOpen(false))
        await rpc.send('evm_increaseTime', [200000])
        await rpc.send('evm_mine', [])
        await submit(agent, buyerKey, { action: 'expire', key: next.key })
        assert.equal(
          (await post(buyerKey, { ...status, key: next.key })).state,
          'refunded',
        )
        assert.equal(await jobs.balance(owner.address), total - 2000000n)
        console.log(
          'FORK ONLY: Jobs API + mobile receipt, $2 silent buyer timed settlement, 1.94 USDC withdrawn, 0.06 treasury credit, replay/tamper/stale revision rejected, paused refund PASS',
        )
      },
    }
  } catch (e) {
    rpc.destroy()
    node.kill()
    throw e
  }
}