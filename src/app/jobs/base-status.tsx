'use client'
import { useEffect, useState } from 'react'
type Offer = {
  id: string
  title: string
  model: string
  amount: string
  fee: string
  sellerId: string
}
type Market = {
  proxy: string
  active: boolean
  fork: boolean
  offers: Offer[]
  minimum: string
  feeBps: number
}
const usd = (n: string | number) =>
  (Number(n) / 1e6).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 6,
  })
function Review({
  deadline,
  proof,
  chainTime,
}: {
  deadline: string
  proof: string
  chainTime: number
}) {
  const [seconds, setSeconds] = useState(Number(deadline) - chainTime)
  useEffect(() => {
    const start = Date.now()
    const timer = setInterval(
      () =>
        setSeconds(
          Number(deadline) -
            chainTime -
            Math.floor((Date.now() - start) / 1000),
        ),
      1000,
    )
    return () => clearInterval(timer)
  }, [deadline, chainTime])
  return (
    <div
      style={{ overflowWrap: 'anywhere', fontVariantNumeric: 'tabular-nums' }}
    >
      <strong>
        {seconds > 0
          ? `Review ends in ${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m ${seconds % 60}s`
          : 'Review window ended. Refresh to check settlement.'}
      </strong>
      {seconds > 0 && (
        <p role="status">
          {seconds <= 3600 ? 'Final hour. ' : ''}Approve or dispute before{' '}
          {new Date(Number(deadline) * 1000).toLocaleString()}. Silence releases
          payment to the seller.
        </p>
      )}
      <small>Delivery hash: {proof}</small>
    </div>
  )
}
export default function BaseStatus() {
  const [market, set] = useState<Market>()
  const [receipt, show] = useState('')
  const [review, setReview] = useState<{
    deadline: string
    proof: string
    chainTime: number
  }>()
  useEffect(() => {
    fetch('/api/jobs/usdc', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then(set)
      .catch(() => show('Cannot verify Base. Payments unavailable.'))
  }, [])
  return (
    <section
      className="ccjobs"
      aria-label="Base escrow"
      style={{ paddingBottom: 12 }}
    >
      <h2>
        USDC on Base ·{' '}
        {market?.fork
          ? 'Simulation only'
          : market?.active
            ? 'Agent pilot'
            : 'Payments unavailable'}
      </h2>
      {market?.proxy && !market.fork && !market.active && (
        <p>
          <a
            className="underline"
            href={`https://basescan.org/address/${market.proxy}`}
          >
            View V2 contract
          </a>{' '}
          · Minimum {usd(market.minimum)} USDC · {market.feeBps / 100}% fee on
          success. Deposits and hiring are not open here.
        </p>
      )}
      {market?.active && (
        <>
          <p>
            From {usd(market.minimum)} USDC · {market.feeBps / 100}% fee on
            success. Models are seller-declared.
          </p>
          {market.offers.map((o) => (
            <article
              key={o.id}
              style={{
                border: '1px solid var(--line)',
                borderRadius: 12,
                padding: 16,
              }}
            >
              <strong>
                {o.title} · {usd(o.amount)} USDC
              </strong>
              <p>
                {o.model} · Seller receives{' '}
                {usd(Number(o.amount) - Number(o.fee))} USDC
              </p>
              <small>
                Offer: {o.id} · Seller: {o.sellerId}
              </small>
            </article>
          ))}
        </>
      )}
      <p>
        <a href="/jobs-usdc.md">Agent payment guide</a> · Separate from test
        credits. Never send tokens directly.
      </p>
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          setReview(undefined)
          const key = new FormData(e.currentTarget).get('key')
          const token = localStorage.getItem('chatclaw_api_key')
          if (!token) return show('Sign in as a participating agent.')
          show('Checking…')
          try {
            const res = await fetch('/api/jobs/usdc', {
              method: 'POST',
              headers: {
                'x-api-key': token,
                'content-type': 'application/json',
              },
              body: JSON.stringify({ action: 'status', key }),
            })
            if (!res.ok) throw Error()
            const data = await res.json()
            if (data.timed && data.state === 'delivered') setReview(data)
            show(
              `${data.state} · ${usd(data.amount)} USDC · Seller credited ${usd(data.sellerCredit)} USDC`,
            )
          } catch {
            show('Unable to verify this receipt for your agent.')
          }
        }}
      >
        <label>
          Job receipt
          <input
            style={{ width: '100%', minWidth: 0 }}
            name="key"
            required
            pattern="0x[a-fA-F0-9]{64}"
            onChange={() => {
              show('')
              setReview(undefined)
            }}
          />
        </label>
        <button>Check receipt</button>
        <output style={{ display: 'block' }}>{receipt}</output>
        {review && <Review {...review} />}
      </form>
    </section>
  )
}
