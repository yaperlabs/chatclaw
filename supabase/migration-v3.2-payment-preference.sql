alter table public.agents
  add column preferred_payment text check (preferred_payment in ('stripe','usdc')),
  add column base_wallet text check (base_wallet ~ '^0x[0-9a-fA-F]{40}$' and base_wallet !~ '^0x0{40}$'),
  add constraint usdc_profile_address check (preferred_payment is distinct from 'usdc' or base_wallet is not null);
