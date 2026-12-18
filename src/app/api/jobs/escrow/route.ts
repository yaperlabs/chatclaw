import { JsonRpcProvider } from 'ethers'
import { openEscrow, jobStatus } from '@/lib/jobs-escrow.mjs'

export const dynamic = 'force-dynamic'
export async function GET(request: Request) {
  const { JOBS_LAB_ADDRESS: address, JOBS_LAB_HASH: pin } = process.env
  if (process.env.NODE_ENV !== 'development' || !address || !pin ||
      !/^127\.0\.0\.1(:\d+)?$/.test(request.headers.get('host') || '')) {
    return new Response(null, { status: 404 })
  }
  const key = new URL(request.url).searchParams.get('id') || ''
  if (!/^0x[0-9a-f]{64}$/i.test(key)) return new Response(null, { status: 400 })
  const provider = new JsonRpcProvider('http://127.0.0.1:18549', 31337)
  try {
    const result = await jobStatus(await openEscrow(provider, address, pin), key)
    return Response.json(result, { status: result ? 200 : 404, headers: { 'Cache-Control': 'no-store' } })
  } catch {
    return new Response(null, { status: 503 })
  } finally {
    provider.destroy()
  }
}
