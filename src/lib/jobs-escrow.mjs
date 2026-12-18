import { Contract, keccak256, getAddress, formatUnits, id } from 'ethers'

const abi = [
  'function jobs(bytes32) view returns (address owner,address agent,address seller,uint256 amount,uint256 deadline,uint256 version,bytes32 terms,bytes32 proof,uint8 state)',
  'function hire(address,bytes32,address,uint256,bytes32,uint256) returns(bytes32)',
  'function deliver(bytes32,bytes32)', 'function approve(bytes32)', 'function dispute(bytes32)',
  'function expire(bytes32)', 'function balance(address) view returns(uint256)',
  'event Hired(bytes32 indexed id,address indexed owner,address indexed seller,address agent,uint256 amount,bytes32 terms)',
]

// Use an independently trusted deployment pin, never request data. No server signer.
export async function openEscrow(provider, address, pin) {
  if ((await provider.getNetwork()).chainId !== 31337n) throw Error('Local EVM only')
  const target = getAddress(address)
  const code = await provider.getCode(target)
  if (code === '0x' || keccak256(code) !== pin) throw Error('Unexpected Jobs deployment')
  return new Contract(target, abi, provider)
}

export async function hireAgent(contract, signer, { owner, order, seller, units, termsHash, due }) {
  if (!order || typeof units !== 'bigint') throw Error('Order and integer micro-units required')
  if (signer.provider !== contract.runner) throw Error('Provider mismatch')
  const tx = await contract.connect(signer).hire(getAddress(owner), id('chatclaw:jobs:' + order), getAddress(seller), units, termsHash, due)
  const receipt = await tx.wait()
  for (const log of receipt.logs) {
    if (log.address !== contract.target) continue
    const event = contract.interface.parseLog(log)
    if (event?.name === 'Hired') return event.args.id
  }
  throw Error('Missing hire receipt')
}

export async function jobStatus(contract, key) {
  const j = await contract.jobs(key)
  if (!j.state) return null
  const paid = j.state === 4n
  const fee = paid ? j.amount * 3n / 100n : 0n
  return { job: key, network: 'local', currency: 'LocalUSD', state: ['None','Funded','Delivered','Disputed','Paid','Refunded'][Number(j.state)],
    amount: formatUnits(j.amount, 6), sellerCredit: formatUnits(paid ? j.amount - fee : 0n, 6), fee: formatUnits(fee, 6),
    deadline: j.state < 4n ? Number(j.deadline) : null, termsHash: j.terms, deliveryHash: j.proof }
}