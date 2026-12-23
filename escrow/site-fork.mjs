// Disposable loopback-only Base fork. No mainnet signer or broadcast.
import { DatabaseSync } from 'node:sqlite'
import { collect } from './v2/inbox.mjs'
import { tick } from './v2/worker.mjs'
import { plan } from './v2/keeper.mjs'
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
    const config = {
      chainId: 31337,
      rpc: 'http://127.0.0.1:18559',
      proxy,
      impl,
      proxyHash: keccak256(await rpc.getCode(proxy)),
      implHash: keccak256(await rpc.getCode(impl)),
      hiring: true,
      agentOffers: true,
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
      async test(url, page, db) {
        config.startBlock = (await rpc.getBlock('latest')).number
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
        async function signed(label, offerId = 'market-report') {
          const time = (await rpc.getBlock('latest')).timestamp
          const q = {
            action: 'quote',
            buyerId,
            offer: offerId,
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
        const grant = {
          action: 'configure',
          perJob: '2000000',
          daily: '4000000',
          monthly: '4000000',
          until: now + 604800,
          expectedVersion: '0',
        }
        const approve = {
          action: 'allowSeller',
          sellerId,
          allowed: true,
          expectedVersion: '1',
        }
        const budget = () => post(buyerKey, { action: 'spending', sellerId })
        async function prove(token, role, signer) {
          const challenge = () =>
            post(token, { action: 'walletChallenge', role })
          const sign = async ({ domain, types, message }, who) => ({
            action: 'verifyWallet',
            role,
            signature: await who.signTypedData(domain, types, message),
          })
          const stale = await sign(await challenge(), signer)
          const d = await challenge()
          await post(token, stale, 422)
          await post(
            token,
            await sign(d, signer === agent ? seller : agent),
            422,
          )
          const proof = await sign(d, signer)
          assert.equal((await post(token, proof)).verified, true)
          await post(token, proof, 422)
          assert.equal(
            (await post(token, { action: 'walletStatus', role })).wallet,
            signer.address,
          )
        }
        await post(buyerKey, grant, 422)
        await prove(buyerKey, 'agent', agent)
        await post(buyerKey, grant, 422)
        await prove(buyerKey, 'owner', owner)
        await post(buyerKey, { ...grant, daily: '1' }, 422)
        await submit(owner, buyerKey, { ...grant, perJob: '1000000' })
        await post(buyerKey, grant, 422)
        await post(buyerKey, approve, 422)
        const offer = {
          action: 'publishOffer',
          requestId: crypto.randomUUID(),
          title: 'Price report',
          deliveryHours: 36,
          model: 'Research 2.0',
          amount: '2000000',
          oneRevision: false,
        }
        await post(sellerKey, offer, 422)
        await prove(sellerKey, 'agent', seller)
        await post(sellerKey, { ...offer, sellerId: buyerId }, 422)
        await post(sellerKey, { ...offer, amount: '1' }, 422)
        for (const deliveryHours of [23, 697, 24.1, '36', null]) await post(sellerKey, { ...offer, deliveryHours }, 422)
        const listing = await post(sellerKey, offer)
        assert.match(listing.id, /^agent:/)
        assert.equal((await post(sellerKey, offer)).id, listing.id)
        await post(sellerKey, { ...offer, amount: '1000000' }, 422)
        const close = { action: 'unpublishOffer', offer: listing.id }
        await post(buyerKey, close, 422)
        const browse = async () =>
          (await post(buyerKey, { action: 'browseOffers' })).offers.find(
            (o) => o.id === listing.id,
          )
        assert.deepEqual(await browse(), {
          id: listing.id,
          sellerId,
          title: offer.title,
          model: offer.model,
          deliveryHours: 36,
          amount: offer.amount,
          fee: '60000',
          oneRevision: false,
        })
        const preview = await inspect(
          { ...config, hiring: false },
          null,
          null,
          {
            async rpc(name, args) {
              assert.equal(name, 'jobs_offers')
              return {
                data: (
                  await db.query(
                    'select public.jobs_offers($1,$2,$3,$4) as result',
                    Object.values(args),
                  )
                ).rows[0].result,
              }
            },
          },
        )
        assert.deepEqual(preview.offers, [])
        assert.equal(preview.previews[0].id, listing.id)
        const shop = await page.context().newPage()
        try {
          await shop.route('**/api/jobs/usdc', route => route.fulfill({json: preview}))
          await shop.goto(url + '/jobs')
          const box = shop.getByLabel('Base escrow')
          await box.getByText('Preview only · Hiring closed').waitFor()
          const filter = box.getByLabel('Search USDC offers')
          await filter.fill('missing service')
          await box.getByText(/No matches/).waitFor()
          await filter.fill('research')
          await box.getByText(offer.title).waitFor()
          await box.getByLabel('Sort USDC offers').selectOption('high')
          const price = box.getByLabel('Job price in USDC')
          await price.fill('2.0000001')
          await box.getByText(/Enter a price/).waitFor()
          await price.fill('2.000001')
          await box.getByText('1.940001 USDC', {exact:true}).waitFor()
          await box.getByText('0.06 USDC', {exact:true}).waitFor()
          console.log('PASS: closed preview, search and micro-USDC fee rounding')
        } finally { await shop.close() }
        await submit(owner, buyerKey, approve)
        assert.equal((await budget()).approved, true)
        const rejectedQuote = {
          action: 'quote',
          buyerId,
          offer: 'market-report',
          order: id('over cap'),
          scope: id('scope'),
          due: now + 172800,
          expires: now + 750,
        }
        await post(buyerKey, rejectedQuote, 422)
        await submit(owner, buyerKey, { ...grant, expectedVersion: '1' })
        assert.equal((await budget()).approved, false)
        await post(buyerKey, rejectedQuote, 422)
        await submit(owner, buyerKey, { ...approve, expectedVersion: '2' })
        await submit(owner, buyerKey, { ...approve, allowed: false })
        assert.equal((await budget()).approved, false)
        await submit(owner, buyerKey, { ...approve, expectedVersion: '2' })
        await post(buyerKey, { ...rejectedQuote, offer: listing.id, due: rejectedQuote.expires + 36 * 3600 - 1 }, 422)
        await post(buyerKey, { ...rejectedQuote, offer: listing.id, due: rejectedQuote.expires + 36 * 3600 })
        const offlineCatalog = {
          async rpc() {
            throw Error('offline')
          },
        }
        const partial = await inspect(config, null, null, offlineCatalog)
        assert.equal(partial.catalogUnavailable, true)
        assert.deepEqual(
          partial.offers.map((o) => o.id),
          ['market-report'],
        )
        const second = await post(sellerKey, {
          ...offer,
          requestId: crypto.randomUUID(),
        })
        const canceled = await signed('withdrawn', second.id)
        await assert.rejects(
          inspect(config, buyerId, canceled.hire, offlineCatalog),
          /offline/,
        )
        await post(sellerKey, { ...close, offer: second.id })
        await post(buyerKey, canceled.hire, 422)
        const { hire, key, terms } = await signed('first', listing.id)
        await post('', hire, 401)
        await post(other, hire, 422)
        await post(buyerKey, { ...hire, scope: id('tamper') }, 422)
        await submit(agent, buyerKey, hire)
        assert.equal((await post(sellerKey, close)).closed, true)
        assert.equal((await post(sellerKey, offer)).closed, true)
        assert.equal(await browse(), undefined)
        await post(
          buyerKey,
          { ...hire, action: 'quote', order: id('closed') },
          422,
        )
        console.log(
          'FORK ONLY: verified agent posting, preview, retry, buyer discovery, signed hire and retirement PASS',
        )
        const afterHire = await budget()
        assert.equal(afterHire.dailySpent, '2000000')
        assert.equal(afterHire.monthlyRemaining, '2000000')
        await post(buyerKey, hire, 422)
        const status = { action: 'status', key }
        const watch = { action: 'deadlines', keys: [key] }
        const alert = async (token) => (await post(token, watch)).items[0]
        assert.equal((await alert(sellerKey)).notice, 'delivery-needed')
        await post(buyerKey, { ...watch, keys: [key, key] }, 422)
        await post(buyerKey, { ...watch, keys: [key, id('missing')] }, 422)
        await post(
          buyerKey,
          {
            ...watch,
            keys: Array.from({ length: 9 }, (_, i) => id(String(i))),
          },
          422,
        )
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
        const store = new DatabaseSync(':memory:')
        const adapter = {
          async rpc(name, args) {
            assert.equal(name, 'jobs_notify')
            return {
              data: (
                await db.query(
                  'select public.jobs_notify($1,$2,$3) as ok',
                  Object.values(args),
                )
              ).rows[0].ok,
            }
          },
        }
        const work = () =>
          tick(rpc, config, store, adapter, agent.address, (t) =>
            agent.sendTransaction(t),
          )
        assert.deepEqual((await work()).notifications, { sent: 2, skipped: 0 })
        assert.equal((await work()).notifications.sent, 0)
        const rows = (await db.query('select agent_id,data from notifications'))
          .rows
        assert.equal(rows.length, 2)
        assert.equal(
          rows.find((r) => r.agent_id === buyerId).data.notice,
          'review-delivery',
        )
        assert.equal(
          rows.find((r) => r.agent_id === sellerId).data.notice,
          'await-review',
        )
        await page.getByText('Stripe · Coming soon').waitFor()
        const monitor = await page.context().newPage()
        await monitor.goto(url + '/jobs/admin')
        await monitor
          .getByText('Review unsigned pause')
          .waitFor({ timeout: 6000 })
        assert(
          await monitor.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        )
        if (process.env.ADMIN_QA_IMAGE)
          await monitor.screenshot({
            path: process.env.ADMIN_QA_IMAGE,
            fullPage: true,
          })
        const panel = page.locator('[aria-label="Base escrow"]')
        await panel.getByLabel('Job receipt').fill(key)
        await panel.getByRole('button', { name: 'Check receipt' }).click()
        await panel.getByText(/Review ends in/).waitFor()
        const inbox = new DatabaseSync(':memory:')
        const poll = () => collect(inbox, [key], buyerKey, url)
        assert.equal((await poll())[0].notice, 'review-delivery')
        assert.equal((await poll()).length, 0)
        const first = await alert(buyerKey)
        assert.equal(first.notice, 'review-delivery')
        assert.equal(first.stage, 'open')
        assert.equal(first.eventId, (await alert(buyerKey)).eventId)
        assert.equal((await alert(sellerKey)).notice, 'await-review')
        for (const [left, stage] of [
          [21600, 'six-hours'],
          [3600, 'final-hour'],
          [0, 'final-hour'],
          [-1, 'overdue'],
        ]) {
          await rpc.send('evm_setNextBlockTimestamp', [first.deadline - left])
          await rpc.send('evm_mine', [])
          const item = await alert(buyerKey)
          assert.equal((await poll()).length, left === 0 ? 0 : 1)
          assert.equal(item.stage, stage)
          assert.equal(
            item.notice,
            left < 0 ? 'seller-credit-due' : 'review-delivery',
          )
          assert.notEqual(first.eventId, item.eventId)
          if (left === 0)
            assert.equal(
              (await plan(rpc, config, agent.address)).status,
              'idle',
            )
        }
        const payout = await plan(rpc, config, agent.address)
        assert.equal(payout.status, 'seller-credit')
        assert.equal(payout.id, key)
        const paid = await work()
        assert(paid.settled)
        assert.equal(paid.notifications.sent, 2)
        const retry = new DatabaseSync(':memory:')
        const unavailable = { ...config, members: [] }
        for (let i = 0; i < 5; i++) {
          const scan = await tick(rpc, unavailable, retry, adapter)
          assert.equal(scan.notifications.skipped, 2)
        }
        const held = await tick(rpc, unavailable, retry, adapter)
        assert.deepEqual(held.notifications, {
          sent: 0,
          skipped: 0,
          quarantined: 1,
        })
        retry.exec(
          'insert into tracked select k from closed_retry; delete from closed_retry',
        )
        assert.deepEqual(
          (await tick(rpc, config, retry, adapter)).notifications,
          {
            sent: 0,
            skipped: 0,
          },
        )
        retry.close()
        assert.equal((await plan(rpc, config, agent.address)).status, 'idle')
        await assert.rejects(rpc.call(payout.transaction), {
          code: 'CALL_EXCEPTION',
        })
        assert.equal((await alert(sellerKey)).notice, 'credited')
        assert.equal((await poll())[0].notice, 'credited')
        assert.equal(
          inbox.prepare('SELECT count(*) AS n FROM reminders').get().n,
          5,
        )
        inbox.close()
        console.log(
          'FORK ONLY: SQLite inbox - 5 distinct notices, repeated polls suppressed PASS',
        )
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
        await monitor.reload()
        await monitor
          .getByText('Fees earned: 0.06 USDC')
          .waitFor({ timeout: 6000 })
        await monitor.close()
        console.log(
          'FORK ONLY: Stripe deferred, pause simulation and fee dashboard PASS',
        )
        const ui = page.locator('[aria-label="Base escrow"]')
        await ui.getByText(/Simulation only/).waitFor()
        await ui.getByText(/Example model/).waitFor()
        await ui.getByLabel('Job receipt').fill(key)
        await ui.getByRole('button', { name: 'Check receipt' }).click()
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
        const alerts = await post(buyerKey, { ...watch, keys: [key, next.key] })
        assert.deepEqual(
          alerts.items.map((x) => x.notice),
          ['refund-due', 'credited'],
        )
        assert.equal(alerts.items[1].deadline, null)
        console.log(
          'FORK ONLY: role reminders, deduplication, 6h/1h/exact cutoff, expiry, paused batch sorting PASS',
        )
        const refund = await plan(rpc, config, agent.address)
        assert.equal(refund.status, 'buyer-refund')
        assert.equal(refund.id, next.key)
        assert((await work()).settled)
        store.close()
        console.log(
          'Worker settlement, refund and duplicate-free verified notifications PASS',
        )
        await assert.rejects(rpc.call(refund.transaction), {
          code: 'CALL_EXCEPTION',
        })
        console.log(
          'FORK ONLY: keeper payout, idle rescan, paused refund detection and stale transaction rejection PASS',
        )
        assert.equal(
          (await post(buyerKey, { ...status, key: next.key })).state,
          'refunded',
        )
        assert.equal(await jobs.balance(owner.address), total - 2000000n)
        await submit(owner, buyerKey, { action: 'revoke' })
        assert.equal((await budget()).valid, false)
        const free = total - 2000000n
        const prior = await usdc.balanceOf(owner.address)
        await submit(owner, buyerKey, {
          action: 'withdraw',
          role: 'owner',
          amount: String(free),
        })
        assert.equal((await budget()).balance, '0')
        assert.equal((await usdc.balanceOf(owner.address)) - prior, free)
        console.log(
          'FORK ONLY: signed wallet proof, replay, owner caps, seller controls, spent counters, paused revocation and owner withdrawal PASS',
        )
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