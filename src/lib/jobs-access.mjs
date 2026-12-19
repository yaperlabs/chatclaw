'use strict'
import {
  AbiCoder,
  getAddress,
  ZeroAddress,
  id,
  keccak256,
  verifyTypedData,
} from 'ethers'
const types = {
  WalletProof: [
    'purpose',
    'origin',
    'agentId',
    'role',
    'agent',
    'wallet',
    'scope',
    'nonce',
    'expires',
  ].map((name) => ({
    name,
    type: ['agent', 'wallet'].includes(name)
      ? 'address'
      : name === 'scope'
        ? 'bytes32'
        : name === 'expires'
          ? 'uint256'
          : 'string',
  })),
}
export async function walletProof(c, db, m, { action, role, signature }) {
  if (!['agent', 'owner'].includes(role)) throw Error('role')
  const wallet = getAddress(role === 'owner' ? m.owner : m.wallet)
  if (
    wallet === ZeroAddress ||
    (role === 'owner' && c.members.some((x) => getAddress(x.wallet) === wallet))
  )
    throw Error('wallet')
  const { scope, domain, origin } = walletContext(c, m, role)
  async function rpc(op, nonce = null) {
    const { data, error } = await db.rpc('jobs_wallet_proof', {
      p_actor: m.id,
      p_kind: role,
      p_scope: scope,
      p_op: op,
      p_nonce: nonce,
    })
    if (error || !data) throw Error('proof unavailable')
    return data
  }
  const row = await rpc(action === 'walletChallenge' ? 'issue' : 'read')
  const status = ({ verifiedUntil }) => ({
    role,
    wallet,
    verifiedUntil,
    verified:
      Number.isSafeInteger(verifiedUntil) &&
      verifiedUntil > Math.floor(Date.now() / 1000),
  })
  if (action === 'walletStatus') return status(row)
  if (!row.nonce || !row.expires) throw Error('challenge expired')
  const message = {
    purpose: 'Verify wallet control only. No spending permission.',
    origin,
    agentId: m.id,
    role,
    agent: m.wallet,
    wallet,
    scope,
    nonce: row.nonce,
    expires: row.expires,
  }
  if (action === 'walletChallenge') return { domain, types, message }
  if (
    action !== 'verifyWallet' ||
    typeof signature !== 'string' ||
    verifyTypedData(domain, types, message, signature) !== wallet
  )
    throw Error('signature')
  return status(await rpc('consume', row.nonce))
}
export async function spending(j, opts, now, owner, agent, seller) {
  const bucket = async (period) =>
    j.spent(
      keccak256(
        AbiCoder.defaultAbiCoder().encode(
          ['address', 'address', 'uint256', 'uint256'],
          [owner, agent, period, Math.floor(now / period)],
        ),
      ),
      opts,
    )
  const [p, balance, day, month, approval] = await Promise.all([
    j.policy(owner, agent, opts),
    j.balance(owner, opts),
    bucket(86400),
    bucket(2592000),
    seller ? j.allowed(owner, agent, seller, opts) : null,
  ])
  const valid = p.version > 0n && p.until > BigInt(now)
  const left = (limit, used) =>
    String(valid && limit > used ? limit - used : 0n)
  return {
    owner,
    agent,
    chainTime: now,
    version: String(p.version),
    valid,
    until: Number(p.until),
    balance: String(balance),
    perJob: String(p.perJob),
    daily: String(p.daily),
    monthly: String(p.monthly),
    dailySpent: String(day),
    monthlySpent: String(month),
    dailyRemaining: left(p.daily, day),
    monthlyRemaining: left(p.monthly, month),
    ...(seller ? { seller, approved: valid && approval === p.version } : {}),
  }
}
export function walletContext(c, m, role) {
  const origin =
    c.chainId === 8453 ? 'https://chatclaw.com' : 'http://127.0.0.1'
  const domain = {
    name: 'ChatClaw Wallet Verification',
    version: '1',
    chainId: c.chainId,
    verifyingContract: c.proxy,
  }
  const scope = id(
    JSON.stringify([
      domain,
      origin,
      m.id,
      m.person,
      m.wallet,
      getAddress(m.owner ?? ZeroAddress),
      role,
    ]),
  )
  return { scope, domain, origin }
}
