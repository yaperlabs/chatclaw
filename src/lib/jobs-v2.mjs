import { walletProof, spending, walletContext } from './jobs-access.mjs'
import pins from '../../escrow/v2/base.json' with { type: 'json' }
import {
  AbiCoder,
  Contract,
  JsonRpcProvider,
  TypedDataEncoder,
  ZeroAddress,
  ZeroHash,
  getAddress,
  isHexString,
  keccak256,
  verifyTypedData,
} from 'ethers'
import base from '../../escrow/base.json' with { type: 'json' }
const abi = [
  'function allowed(address,address,address) view returns(uint256)',
  'function spent(bytes32) view returns(uint256)',
  'function invited(address) view returns(bool)',
  'function configure(address,uint256,uint256,uint256,uint256)',
  'function allowSeller(address,address,bool)',
  'function revoke(address)',
  'function owner() view returns (address)',
  'function treasury() view returns (address)',
  'function arbiter() view returns (address)',
  'function token() view returns (address)',
  'function open() view returns (bool)',
  'function settings() view returns (uint128 minimum, uint128 maximum, uint16 feeBps, uint32 review, uint32 arbitration)',
  'function agreed(bytes32) view returns (uint128 minimum, uint128 maximum, uint16 feeBps, uint32 review, uint32 arbitration)',
  'function jobs(bytes32) view returns (address owner, address agent, address seller, uint256 amount, uint256 deadline, uint256 version, bytes32 terms, bytes32 proof, uint8 state)',
  'function policy(address, address) view returns (uint256 perJob, uint256 daily, uint256 monthly, uint256 until, uint256 version)',
  'function revision() view returns (uint256)',
  'function hire(address o, bytes32 ref, address s, uint256 n, bytes32 terms, uint256 due, uint256 expectedRevision, uint256 expectedPolicy) returns (bytes32 id)',
  'function hireWithRevision(address o, bytes32 ref, address s, uint256 n, bytes32 terms, uint256 due, uint256 expectedRevision, uint256 expectedPolicy) returns (bytes32 id)',
  'function reviewFor(uint256) view returns (uint32)',
  'function revisionAvailable(bytes32) view returns(bool)',
  'function revisionReason(bytes32) view returns(bytes32)',
  'function requestRevision(bytes32,bytes32)',

  'function deliver(bytes32 id, bytes encryptedManifest, bool acceptsRevision)',
  'function dispute(bytes32 id)',
  'function approve(bytes32 id)',
  'function expire(bytes32 id)',
  'function withdraw(uint256 n)',
  'function balance(address) view returns (uint256)',
  'function pendingUpgrade() view returns (bytes32)',
]
const slot =
  '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc'
const types = {
  Job: Object.entries({
    buyerId: 'string',
    sellerId: 'string',
    owner: 'address',
    agent: 'address',
    seller: 'address',
    offer: 'string',
    title: 'string',
    model: 'string',
    amount: 'uint256',
    order: 'bytes32',
    scope: 'bytes32',
    due: 'uint256',
    expires: 'uint256',
    revision: 'uint256',
    policy: 'uint256',
    feeBps: 'uint16',
    review: 'uint32',
    oneRevision: 'bool',
    arbitration: 'uint32',
  }).map(([name, type]) => ({ name, type })),
}
function check(ok) {
  if (!ok) throw Error('rejected')
}
const word = (v) => isHexString(v, 32) && v !== ZeroHash
const amount = (v) => typeof v === 'string' && /^[1-9][0-9]{0,12}$/.test(v)
export function member(c, id) {
  const m = c.members.find((x) => x.id === id)
  check(
    m?.person &&
      getAddress(m.wallet) !== ZeroAddress &&
      c.members.filter(
        (x) => x.id === id || getAddress(x.wallet) === getAddress(m.wallet),
      ).length === 1,
  )
  return { ...m, wallet: getAddress(m.wallet) }
}
export async function usdc(c, actor, input, db) {
  const fork = c.chainId === 31337
  if (fork) check(!process.env.VERCEL)
  check(
    fork
      ? /^http:\/\/127\.0\.0\.1:[0-9]+$/.test(c.rpc)
      : c.chainId === 8453 &&
          c.rpc.startsWith('https://') &&
          process.env.VERCEL_ENV === 'production' &&
          ['proxy', 'impl', 'implHash', 'proxyHash'].every(
            (k) => c[k] === pins[k],
          ) &&
          ((!actor && c.hiring === false) ||
            process.env.JOBS_V2_RELEASE === 'reviewed-base'),
  )
  const rpc = new JsonRpcProvider(c.rpc, c.chainId, {
    staticNetwork: true,
    cacheTimeout: -1,
  })
  try {
    const block = await rpc.getBlock('latest'),
      blockTag = block.number,
      now = block.timestamp
    const proxy = getAddress(c.proxy),
      impl = getAddress(c.impl)
    check(
      proxy !== base.address &&
        proxy !== impl &&
        Number(await rpc.send('eth_chainId', [])) === c.chainId,
    )
    const [stored, pc, ic] = await Promise.all([
      rpc.getStorage(proxy, slot, blockTag),
      rpc.getCode(proxy, blockTag),
      rpc.getCode(impl, blockTag),
    ])
    check(
      BigInt(stored) === BigInt(impl) &&
        pc !== '0x' &&
        ic !== '0x' &&
        keccak256(pc) === c.proxyHash &&
        keccak256(ic) === c.implHash,
    )
    const j = new Contract(proxy, abi, rpc),
      opts = { blockTag }
    const [owner, treasury, arbiter, token, open, s, revision, pending] =
      await Promise.all(
        [
          'owner',
          'treasury',
          'arbiter',
          'token',
          'open',
          'settings',
          'revision',
          'pendingUpgrade',
        ].map((k) => j[k](opts)),
      )
    check(
      owner === base.treasury &&
        treasury === owner &&
        arbiter === base.arbiter &&
        token === base.token &&
        revision > 0n,
    )
    const timed =
      c.implHash !==
      '0xb99dec2c67f2ecba65a5eaa0f48d1c4d3bfb9684d72e418d17ba6b56f1c4e1d1'
    const active = timed && open && pending === ZeroHash && c.hiring === true
    // A catalog outage must never block delivery, withdrawal or dispute.
    const catalog = c.agentOffers === true
    async function listings(op, payload) {
      check(catalog && db)
      const scopes = {}
      if (op !== 'unpublish') {
        for (const x of c.members) {
          if (!x.enabled || (op === 'publish' && x.id !== actor)) continue
          const seller = member(c, x.id)
          if (
            seller.enabled === true &&
            ![owner, arbiter, proxy, token].includes(seller.wallet)
          )
            scopes[x.id] = walletContext(c, seller, 'agent').scope
        }
      }
      const { data, error } = await db.rpc('jobs_offers', {
        p_actor: actor,
        p_op: op,
        p_input: payload,
        p_scopes: scopes,
      })
      check(!error && data)
      return data
    }
    const browse = !actor || input.action === 'browseOffers'
    const lookup =
      ['quote', 'hire'].includes(input?.action) &&
      typeof input.offer === 'string' &&
      input.offer.startsWith('agent:')
    const configured = (c.offers ?? []).filter(
      (o) => !o.id.startsWith('agent:'),
    )
    let source = configured
    let catalogUnavailable = false
    if (catalog && (browse || lookup)) {
      try {
        const rows = await listings('browse', {})
        check(Array.isArray(rows))
        source = configured.concat(rows)
      } catch (error) {
        if (lookup) throw error
        catalogUnavailable = true
      }
    }
    const counts = new Map()
    for (const o of source) counts.set(o.id, (counts.get(o.id) ?? 0) + 1)
    const offers = source
      .filter(
        (o) =>
          amount(o.amount) &&
          BigInt(o.amount) >= s.minimum &&
          BigInt(o.amount) <= s.maximum &&
          o.model?.trim() &&
          o.title?.trim() &&
          counts.get(o.id) === 1,
      )
      .map(({ id, title, model, amount, sellerId, oneRevision, deliveryHours = 24 }) => ({
        deliveryHours,
        oneRevision: oneRevision === true,
        id,
        title,
        model,
        amount,
        sellerId,
        fee: String((BigInt(amount) * s.feeBps) / 10000n),
      }))
    const meta = {
      ...(catalogUnavailable ? { catalogUnavailable: true } : {}),
      fork,
      timed,
      chainId: c.chainId,
      proxy,
      token,
      blockTag,
      blockHash: block.hash,
      active,
      open,
      revision: String(revision),
      minimum: String(s.minimum),
      maximum: String(s.maximum),
      feeBps: Number(s.feeBps),
    }
    async function processAction() {
      if (!actor)
        return {
          offers: active ? offers : [],
          ...(catalog && !active
            ? { previews: offers.filter((o) => o.id.startsWith('agent:')) }
            : {}),
        }
      const m = member(c, actor),
        from = m.wallet,
        { action, key } = input
      async function build(method, args, signer = from) {
        const result = await j[method].staticCall(...args, {
          from: signer,
          blockTag,
        })
        const tx = {
          chainId: c.chainId,
          from: signer,
          to: proxy,
          value: '0x0',
          data: j.interface.encodeFunctionData(method, args),
        }
        return { tx, ...(method.startsWith('hire') ? { key: result } : {}) }
      }
      async function verified(x, role = 'agent') {
        check(
          x.enabled === true &&
            ![owner, arbiter, proxy, token, ZeroAddress].includes(
              getAddress(role === 'agent' ? x.wallet : x.owner),
            ),
        )
        check(
          (await walletProof(c, db, x, { action: 'walletStatus', role }))
            .verified,
        )
      }
      const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
      if (action === 'browseOffers') {
        check(m.enabled === true)
        return active
          ? { offers }
          : {
              offers: [],
              previews: offers.filter((o) => o.id.startsWith('agent:')),
            }
      }
      if (action === 'publishOffer') {
        const { title, model, amount: price, oneRevision, requestId, deliveryHours = 24 } = input
        check(
          Object.keys(input).length === (Object.hasOwn(input, 'deliveryHours') ? 7 : 6) &&
            Number.isInteger(deliveryHours) && deliveryHours >= 24 && deliveryHours <= 696 &&
            typeof requestId === 'string' &&
            uuid.test(requestId) &&
            typeof title === 'string' &&
            title.length >= 3 &&
            title.length <= 120 &&
            title.trim() === title &&
            !/[\p{Cc}\p{Cf}]/u.test(title) &&
            typeof model === 'string' &&
            model.length <= 64 &&
            model.trim() === model &&
            /^[A-Za-z0-9][A-Za-z0-9 ._:/+()-]*$/.test(model) &&
            typeof oneRevision === 'boolean' &&
            amount(price) &&
            BigInt(price) >= s.minimum &&
            BigInt(price) <= s.maximum,
        )
        await verified(m)
        return listings('publish', {
          requestId,
          title,
          model,
          amount: price,
          deliveryHours,
          oneRevision,
        })
      }
      if (action === 'unpublishOffer') {
        check(
          Object.keys(input).length === 2 &&
            typeof input.offer === 'string' &&
            input.offer.startsWith('agent:') &&
            uuid.test(input.offer.slice(6)),
        )
        return listings('unpublish', { id: input.offer.slice(6) })
      }
      if (['walletChallenge', 'verifyWallet', 'walletStatus'].includes(action))
        return walletProof(c, db, m, input)
      if (['configure', 'allowSeller', 'revoke', 'spending'].includes(action)) {
        const funder = getAddress(m.owner)
        if (action === 'revoke') return build('revoke', [from], funder)
        const target =
          action === 'allowSeller' ||
          (action === 'spending' && input.sellerId !== undefined)
            ? member(c, input.sellerId)
            : null
        if (action === 'spending')
          return spending(j, opts, now, funder, from, target?.wallet)
        if (action === 'allowSeller' && input.allowed === false)
          return build('allowSeller', [from, target.wallet, false], funder)
        check(
          active &&
            input.expectedVersion ===
              String((await j.policy(funder, from, opts)).version),
        )
        await Promise.all([verified(m), verified(m, 'owner')])
        check((await j.invited(funder, opts)) && (await j.invited(from, opts)))
        if (action === 'configure') {
          const { perJob, daily, monthly, until } = input
          check(
            [perJob, daily, monthly].every(amount) &&
              Number.isSafeInteger(until),
          )
          return build(
            'configure',
            [from, perJob, daily, monthly, until],
            funder,
          )
        }
        check(
          input.allowed === true &&
            target.person !== m.person &&
            (await j.invited(target.wallet, opts)),
        )
        await verified(target)
        return build('allowSeller', [from, target.wallet, true], funder)
      }
      if (action === 'withdraw') {
        check(
          amount(input.amount) &&
            [undefined, 'agent', 'owner'].includes(input.role),
        )
        if (input.role === 'owner') {
          await verified(m, 'owner')
          return build('withdraw', [input.amount], getAddress(m.owner))
        }
        return build('withdraw', [input.amount])
      }
      if (action === 'quote' || action === 'hire') {
        const o = offers.find((x) => x.id === input.offer)
        check(active && o && word(input.order) && word(input.scope))
        const buyer = member(c, input.buyerId),
          seller = member(c, o.sellerId)
        check(
          (actor === buyer.id || actor === seller.id) &&
            buyer.person !== seller.person &&
            buyer.enabled === true &&
            seller.enabled === true,
        )
        const funder = getAddress(buyer.owner)
        check(
          new Set([
            funder,
            buyer.wallet,
            seller.wallet,
            owner,
            arbiter,
            ZeroAddress,
          ]).size === 6,
        )
        await Promise.all([
          verified(buyer),
          verified(buyer, 'owner'),
          verified(seller),
        ])
        const policy = await j.policy(funder, buyer.wallet, opts)
        const expires = input.expires,
          due = input.due
        check(
          Number.isSafeInteger(expires) &&
            expires > now &&
            expires <= now + 900 &&
            Number.isSafeInteger(due) &&
            due >= expires + o.deliveryHours * 3600 &&
            due <= now + 2592000,
        )
        const domain = {
          name: 'ChatClaw Jobs',
          version: '2',
          chainId: c.chainId,
          verifyingContract: proxy,
        }
        const message = {
          buyerId: buyer.id,
          sellerId: seller.id,
          owner: funder,
          agent: buyer.wallet,
          seller: seller.wallet,
          offer: o.id,
          title: o.title,
          model: o.model,
          amount: o.amount,
          order: input.order,
          scope: input.scope,
          due,
          expires,
          revision: String(revision),
          policy: String(policy.version),
          feeBps: Number(s.feeBps),
          review: Number(await j.reviewFor(o.amount, opts)),
          oneRevision: o.oneRevision,
          arbitration: Number(s.arbitration),
        }
        const terms = TypedDataEncoder.hash(domain, types, message)
        const key = keccak256(
          AbiCoder.defaultAbiCoder().encode(
            ['uint256', 'address', 'address', 'address', 'bytes32'],
            [c.chainId, proxy, funder, buyer.wallet, input.order],
          ),
        )
        const built = await build(
          o.oneRevision ? 'hireWithRevision' : 'hire',
          [
            funder,
            input.order,
            seller.wallet,
            o.amount,
            terms,
            due,
            revision,
            policy.version,
          ],
          buyer.wallet,
        )
        check(built.key === key)
        if (action === 'quote') return { domain, types, message, terms, key }
        check(
          actor === buyer.id &&
            verifyTypedData(domain, types, message, input.buyerSig) === from &&
            verifyTypedData(domain, types, message, input.sellerSig) ===
              seller.wallet,
        )
        return { ...built, terms }
      }
      async function ownedJob(id) {
        const job = await j.jobs(id, opts)
        check(
          job.state !== 0n &&
            (from === job.seller ||
              (from === job.agent && job.owner === getAddress(m.owner))),
        )
        return job
      }
      if (action === 'deadlines') {
        const { keys } = input
        check(
          timed &&
            Array.isArray(keys) &&
            keys.length > 0 &&
            keys.length <= 8 &&
            keys.every(word),
        )
        const ids = keys.map((k) => k.toLowerCase())
        check(new Set(ids).size === ids.length)
        const items = await Promise.all(
          ids.map(async (id) => {
            const job = await ownedJob(id)
            const role = job.seller === from ? 'seller' : 'buyer'
            return deadlineItem(c, proxy, id, role, job, now)
          }),
        )
        return {
          chainTime: now,
          items: items.sort(
            (a, b) => (a.deadline ?? Infinity) - (b.deadline ?? Infinity),
          ),
        }
      }
      check(word(key))
      const job = await ownedJob(key)
      if (action === 'status') {
        const locked = await j.agreed(key, opts),
          fee = job.state === 4n ? (job.amount * locked.feeBps) / 10000n : 0n
        return {
          key,
          state: [
            'none',
            'funded',
            'delivered',
            'disputed',
            'credited',
            'refunded',
          ][Number(job.state)],
          terms: job.terms,
          proof: job.proof,
          review: Number(locked.review),
          chainTime: block.timestamp,
          revisionAvailable: timed && (await j.revisionAvailable(key, opts)),
          revisionReason: timed ? await j.revisionReason(key, opts) : ZeroHash,
          deadline: String(job.deadline),
          amount: String(job.amount),
          fee: String(fee),
          sellerCredit: String(job.state === 4n ? job.amount - fee : 0n),
          balance: String(await j.balance(from, opts)),
        }
      }
      if (
        timed &&
        action === 'deliver' &&
        typeof input.acceptsRevision === 'boolean' &&
        isHexString(input.encryptedManifest, true)
      )
        return build('deliver', [
          key,
          input.encryptedManifest,
          input.acceptsRevision,
        ])
      if (timed && action === 'requestRevision' && word(input.reason))
        return build('requestRevision', [key, input.reason])
      check(['approve', 'dispute', 'expire'].includes(action))
      return build(action, [key])
    }
    const data = await processAction()
    check(
      (await rpc.getBlock(blockTag)).hash === block.hash &&
        Number(await rpc.send('eth_chainId', [])) === c.chainId,
    )
    return { ...meta, ...data }
  } finally {
    rpc.destroy()
  }
}
export function deadlineItem(c, proxy, id, role, job, now) {
  const state = [
    'none',
    'funded',
    'delivered',
    'disputed',
    'credited',
    'refunded',
  ][Number(job.state)]
  const closed = job.state >= 4n
  const deadline = closed ? null : Number(job.deadline)
  const left = closed ? null : deadline - now
  // At equality, review is still open; expiry requires a later block.
  const stage = closed
    ? 'closed'
    : left < 0
      ? 'overdue'
      : left <= 3600
        ? 'final-hour'
        : left <= 21600
          ? 'six-hours'
          : 'open'
  const notice = closed
    ? state
    : left < 0
      ? job.state === 2n
        ? 'seller-credit-due'
        : 'refund-due'
      : job.state === 3n
        ? 'arbitration-pending'
        : job.state === 2n
          ? role === 'buyer'
            ? 'review-delivery'
            : 'await-review'
          : role === 'seller'
            ? 'delivery-needed'
            : 'await-delivery'
  const eventId = [c.chainId, proxy, id, role, state, deadline, stage].join(':')
  return { key: id, role, state, deadline, stage, notice, eventId }
}