// Offline pilot quotes. A trusted roster is required independently of the signatures.
import { AbiCoder, Contract, TypedDataEncoder, getAddress, id, keccak256, verifyTypedData, ZeroHash, ZeroAddress } from 'ethers'
import base from './base.json' with { type: 'json' }

const fields = Object.entries({ buyerId:'string', sellerId:'string', owner:'address', agent:'address',
  seller:'address', order:'bytes32', scope:'bytes32', amount:'uint256', due:'uint256',
  version:'uint256', validUntil:'uint256' }).map(([name,type]) => ({name,type}))
const types = { PilotQuote: fields }
const abi = [
  'function open() view returns(bool)', 'function invited(address) view returns(bool)',
  'function policy(address,address) view returns(uint256,uint256,uint256,uint256,uint256)',
  'function hire(address,bytes32,address,uint256,bytes32,uint256) returns(bytes32)',
  'function jobs(bytes32) view returns(address,address,address,uint256,uint256,uint256,bytes32,bytes32,uint8)',
  'function deliver(bytes32,bytes32)', 'function approve(bytes32)', 'function dispute(bytes32)',
]
const coder = AbiCoder.defaultAbiCoder()
export function pilot(chainId = 8453n) {
  if (![8453n,31337n].includes(chainId)) throw Error('Wrong network')
  const domain = {name:'ChatClaw Jobs pilot',version:'1',chainId,verifyingContract:base.address}
  function verify(input, signatures, roster, now) {
    const q = { ...input }
    if (!Number.isSafeInteger(now) || now < 1) throw Error('Invalid clock')
    for (const {name,type} of fields) {
      const v = q[name]
      if (typeof v !== 'string') throw Error('Expected canonical strings')
      if (type === 'address' && (getAddress(v) !== v || [ZeroAddress,base.address,base.token,base.treasury,base.arbiter].includes(v))) throw Error('Invalid wallet')
      if (type === 'uint256' && !/^[1-9][0-9]{0,19}$/.test(v)) throw Error('Invalid integer')
      if (type === 'bytes32' && (!/^0x[a-f0-9]{64}$/.test(v) || v === ZeroHash)) throw Error('Invalid hash')
      if (type === 'string' && !/^[a-z0-9-]{1,64}$/.test(v)) throw Error('Invalid identity')
    }
    if (Object.keys(q).length !== fields.length) throw Error('Extra fields')
    if (q.buyerId === q.sellerId || new Set([q.owner,q.agent,q.seller]).size !== 3 ||
        roster.get(q.buyerId)?.owner !== q.owner || roster.get(q.buyerId)?.agent !== q.agent ||
        roster.get(q.sellerId)?.seller !== q.seller) throw Error('Unverified identity')
    if (BigInt(q.amount) < 10000000n || BigInt(q.amount) > 100000000n || BigInt(q.validUntil) <= BigInt(now) ||
        BigInt(q.due) < BigInt(q.validUntil)+86400n || BigInt(q.due) > BigInt(now)+2592000n) throw Error('Quote outside limits')
    for (const role of ['agent','seller']) {
      if (verifyTypedData(domain,types,q,signatures[role]) !== q[role]) throw Error('Wrong signer')
    }
    const terms = TypedDataEncoder.hash(domain,types,q)
    const ref = id('chatclaw:pilot:' + q.order)
    const key = keccak256(coder.encode(['uint256','address','address','address','bytes32'],[chainId,base.address,q.owner,q.agent,ref]))
    return { key, terms, ref, q }
  }
  async function preflight(provider, input, signatures, roster) {
    const block = await provider.getBlock('latest')
    if ((await provider.getNetwork()).chainId !== chainId || keccak256(await provider.getCode(base.address,block.number)) !== base.runtime) throw Error('Unexpected deployment')
    const {key,terms,ref,q} = verify(input,signatures,roster,block.timestamp)
    const vault = new Contract(base.address,abi,provider)
    const at = {blockTag:block.number}
    if (!await vault.open(at)) throw Error('Pilot locked')
    const policy = await vault.policy(q.owner,q.agent,at)
    if (policy[4] !== BigInt(q.version) || policy[3] < BigInt(q.validUntil)) throw Error('Policy changed or expiring')
    const args = [q.owner,ref,q.seller,q.amount,terms,q.due]
    if (await vault.hire.staticCall(...args,{...at,from:q.agent}) !== key) throw Error('Unexpected order')
    return { key, terms, block:block.number, request: {chainId,from:q.agent,to:base.address,value:0n,data:vault.interface.encodeFunctionData('hire',args)} }
  }
  // Reconcile the original signed intent, even after the quote has expired.
  // The caller must retain the verified intent; a matching receipt is not finality.
  async function reconcile(provider, intent, blockTag = 'finalized') {
    const {key,terms,q} = intent
    const block = await provider.getBlock(blockTag)
    if (!block || (await provider.getNetwork()).chainId !== chainId ||
        keccak256(await provider.getCode(base.address,block.number)) !== base.runtime) throw Error('Unexpected deployment')
    const vault = new Contract(base.address,abi,provider)
    const [owner,agent,seller,amount,deadline,version,hash,proof,state] = await vault.jobs(key,{blockTag:block.number})
    if (state === 0n) return null
    if (owner !== q.owner || agent !== q.agent || seller !== q.seller || amount !== BigInt(q.amount) ||
        version !== BigInt(q.version) || hash !== terms || (state === 1n && deadline !== BigInt(q.due))) throw Error('Receipt mismatch')
    if ((await provider.getBlock(block.number))?.hash !== block.hash) throw Error('Chain changed')
    return {key,block:block.number,blockHash:block.hash,proof,deadline:Number(deadline),
      state:['None','Funded','Delivered','Disputed','Paid','Refunded'][Number(state)]}
  }
  return { verify, preflight, reconcile, typedData: () => structuredClone({domain,types}) }
}
