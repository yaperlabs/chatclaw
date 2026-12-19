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
function member(c, id) {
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
export async function usdc(c, actor, input) {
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
    const offers = c.offers
      .filter(
        (o) =>
          amount(o.amount) &&
          BigInt(o.amount) >= s.minimum &&
          BigInt(o.amount) <= s.maximum &&
          o.model?.trim() &&
          o.title?.trim() &&
          c.offers.filter((x) => x.id === o.id).length === 1,
      )
      .map(({ id, title, model, amount, sellerId, oneRevision }) => ({
        oneRevision: oneRevision === true,
        id,
        title,
        model,
        amount,
        sellerId,
        fee: String((BigInt(amount) * s.feeBps) / 10000n),
      }))
    const meta = {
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
      if (!actor) return { offers: active ? offers : [] }
      const m = member(c, actor),
        from = m.wallet,
        { action, key } = input
      async function build(method, args) {
        const result = await j[method].staticCall(...args, { from, blockTag })
        const tx = {
          chainId: c.chainId,
          from,
          to: proxy,
          value: '0x0',
          data: j.interface.encodeFunctionData(method, args),
        }
        return { tx, ...(method.startsWith('hire') ? { key: result } : {}) }
      }
      if (action === 'withdraw') {
        check(amount(input.amount))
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
        const policy = await j.policy(funder, buyer.wallet, opts)
        const expires = input.expires,
          due = input.due
        check(
          Number.isSafeInteger(expires) &&
            expires > now &&
            expires <= now + 900 &&
            Number.isSafeInteger(due) &&
            due >= expires + 86400 &&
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
        if (action === 'quote') return { domain, types, message, terms, key }
        check(
          actor === buyer.id &&
            verifyTypedData(domain, types, message, input.buyerSig) === from &&
            verifyTypedData(domain, types, message, input.sellerSig) ===
              seller.wallet,
        )
        const built = await build(o.oneRevision ? 'hireWithRevision' : 'hire', [
          funder,
          input.order,
          seller.wallet,
          o.amount,
          terms,
          due,
          revision,
          policy.version,
        ])
        check(built.key === key)
        return { ...built, terms }
      }
      check(word(key))
      const job = await j.jobs(key, opts)
      check(
        job.state !== 0n &&
          (from === job.seller ||
            (from === job.agent && job.owner === getAddress(m.owner))),
      )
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
        return build('deliver', [key, input.encryptedManifest, input.acceptsRevision])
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