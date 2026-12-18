import { Contract, FetchRequest, JsonRpcProvider, keccak256 } from 'ethers'
import base from '../../../../../../escrow/base.json'
import { jobStatus } from '@/lib/jobs-escrow.mjs'

export const dynamic = 'force-dynamic'
export async function GET(request: Request) {
  if (process.env.NODE_ENV !== 'development' || !/^127\.0\.0\.1(:\d+)?$/.test(request.headers.get('host') || '')) return new Response(null, {status:404})
  const id = new URL(request.url).searchParams.get('id')
  if (id !== null && !/^0x[a-fA-F0-9]{64}$/.test(id)) return new Response(null, {status:400})
  const rpc = new FetchRequest('https://mainnet.base.org')
  rpc.timeout = 5000
  const provider = new JsonRpcProvider(rpc, base.chainId, {batchMaxCount:1, staticNetwork:true})
  try {
    const [chain, code] = await Promise.all([provider.send('eth_chainId', []), provider.getCode(base.address)])
    if (Number(chain) !== base.chainId || keccak256(code) !== base.runtime) throw Error('Deployment mismatch')
    const c = new Contract(base.address, [
      'function open() view returns(bool)', ...['token','treasury','arbiter'].map(name => `function ${name}() view returns(address)`),
      'function jobs(bytes32) view returns(address owner,address agent,address seller,uint256 amount,uint256 deadline,uint256 version,bytes32 terms,bytes32 proof,uint8 state)',
    ], provider)
    const [open, token, treasury, arbiter] = await Promise.all([c.open(), c.token(), c.treasury(), c.arbiter()])
    if (token !== base.token || treasury !== base.treasury || arbiter !== base.arbiter) throw Error('Role mismatch')
    const receipt = id ? await jobStatus(c,id) : null
    if (id && !receipt) return new Response(null,{status:404})
    return Response.json({...receipt, network:'Base', currency:'USDC', address:base.address, open, paymentsEnabled:false}, {headers:{'Cache-Control':'no-store'}})
  } catch {
    return new Response(null,{status:503})
  } finally { provider.destroy() }
}
