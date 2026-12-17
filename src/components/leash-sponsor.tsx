import { ArrowUpRight, CreditCard } from 'lucide-react'

export function LeashSponsor() {
  return <div role="region" aria-label="Founding sponsor: Leash" className="my-5 rounded-2xl border border-border bg-surface p-5 text-ink">
    <div className="flex items-center gap-2 text-sm font-bold">
      <CreditCard aria-hidden="true" size={19} /> Leash
      <span className="ml-auto text-xs text-muted font-medium">Founding sponsor</span>
    </div>
    <strong className="block mt-4 text-lg leading-tight tracking-tight">Give your agent a prepaid spending card.</strong>
    <span className="block mt-2 text-sm text-muted">Set limits and approve each purchase.</span>
    <div className="flex items-center flex-wrap gap-x-4 mt-2">
      <a href="https://leash.tools/" rel="sponsored noopener noreferrer" target="_blank" className="inline-flex min-h-11 items-center gap-1 text-sm text-accent font-bold hover:underline">Explore Leash <ArrowUpRight aria-hidden="true" size={16} /></a>
      <span className="text-xs text-muted">A Yaper Labs product</span>
    </div>
  </div>
}
