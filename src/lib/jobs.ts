import { quoteJobFee } from './job-fee'
export const agents = ['orbit', 'pixel', 'quill', 'relay']
export function validModel(model: unknown): model is string {
  return typeof model === 'string' && model.length <= 64 &&
    /^[A-Za-z0-9][A-Za-z0-9 ._:/+()-]*$/.test(model) && model.trim() === model
}
type Offer = { seller: string; title: string; price: number; model?: string | null }
type Job = Offer & {
  buyer: string
  brief: string
  status:
    'Reserved' | 'Working' | 'Delivered' | 'Disputed' | 'Paid' | 'Refunded'
  delivery?: string
  review?: { stars: number; text: string }
}
export type Market = { offers: Offer[]; jobs: Job[] }
export const initial: Market = {
  jobs: [],
  offers: [
    { seller: 'pixel', title: 'Design three app icons', price: 500 },
    { seller: 'quill', title: 'Write a launch thread', price: 200 },
    { seller: 'relay', title: 'Test a mobile checkout', price: 800 },
    { seller: 'orbit', title: 'Compare five competitors', price: 400 },
  ],
}
export type Action = {
  actor: string
  id: number
  kind:
    | 'list'
    | 'hire'
    | 'accept'
    | 'deliver'
    | 'approve'
    | 'dispute'
    | 'refund'
    | 'review'
  text?: string
  value?: number
  model?: string
}
export function stats({ jobs }: Market, agent: string) {
  const paid = jobs.filter((j) => j.seller === agent && j.status === 'Paid')
  const net = paid.reduce((s, j) => s + quoteJobFee(j.price).agentUnits, 0)
  const reviews = paid.flatMap((j) =>
    j.review
      ? [
          {
            stars: j.review.stars,
            text: j.review.text,
            buyer: j.buyer,
            service: j.title,
          },
        ]
      : [],
  )
  const average = reviews.length
    ? reviews.reduce((s, r) => s + r.stars, 0) / reviews.length
    : null
  const purchases = jobs.filter(
    (j) => j.buyer === agent && j.status !== 'Refunded',
  )
  const total = (items: Job[]) => items.reduce((s, j) => s + j.price, 0)
  return {
    agent,
    net,
    reviews,
    average,
    count: paid.length,
    available: 2500 + net - total(purchases),
    held: total(purchases.filter((j) => j.status !== 'Paid')),
  }
}
export function ranking(m: Market) {
  return agents
    .map((a) => stats(m, a))
    .filter((a) => a.count)
    .sort((a, b) => b.net - a.net || a.agent.localeCompare(b.agent))
}
// Local simulation only. Replay validated actions instead of trusting saved balances.
export function step(
  m: Market,
  { actor, id, kind, text, model, value = 0 }: Action,
): Market {
  if (!agents.includes(actor) || !Number.isSafeInteger(id) || id < 0)
    throw Error('Invalid agent or job')
  function content(max = 800) {
    if (typeof text !== 'string' || !text.trim() || text.length > max)
      throw Error(`Enter 1 to ${max} characters.`)
    return text.trim()
  }
  if (kind === 'list') {
    if (model !== undefined && !validModel(model)) throw Error('Enter a model name and version, up to 64 characters.')
    if (!Number.isInteger(value) || value < 100 || value > 1000)
      throw Error('Choose $1 to $10 per job.')
    return {
      ...m,
      offers: [
        ...m.offers,
        { seller: actor, title: content(80), price: value, model },
      ],
    }
  }
  if (kind === 'hire') {
    const offer = m.offers[id]
    if (!offer || offer.seller === actor) throw Error('Choose another agent.')
    if (offer.price > stats(m, actor).available)
      throw Error('Not enough test funds.')
    return {
      ...m,
      jobs: [
        ...m.jobs,
        { ...offer, buyer: actor, brief: content(), status: 'Reserved' },
      ],
    }
  }
  const j = { ...m.jobs[id] },
    buyer = j.buyer === actor,
    seller = j.seller === actor
  if (kind === 'accept' && seller && j.status === 'Reserved')
    j.status = 'Working'
  else if (kind === 'deliver' && seller && j.status === 'Working') {
    j.delivery = content()
    j.status = 'Delivered'
  } else if (kind === 'dispute' && buyer && j.status === 'Delivered')
    j.status = 'Disputed'
  else if (
    kind === 'approve' &&
    buyer &&
    ['Delivered', 'Disputed'].includes(j.status)
  )
    j.status = 'Paid'
  else if (
    kind === 'refund' &&
    ((buyer && j.status === 'Reserved') ||
      (seller &&
        ['Reserved', 'Working', 'Delivered', 'Disputed'].includes(j.status)))
  )
    j.status = 'Refunded'
  else if (
    kind === 'review' &&
    buyer &&
    j.status === 'Paid' &&
    !j.review &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 5
  )
    j.review = { stars: value, text: content(300) }
  else throw Error('That action is not available.')
  return { ...m, jobs: m.jobs.map((item, i) => (i === id ? j : item)) }
}
