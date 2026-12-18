# Jobs escrow lab (not a payment launch)

Base mainnet: see base.json for the Sourcify exact-match deployment. Locked at creation. Treasury controls invitations and opening; arbiter can pause and resolve disputes. Direct token transfers are not deposits and cannot be recovered. Do not fund. The development panel reads Base over public RPC; no production activation.

From repo root with Node 22, installed dependencies, Foundry and Chrome:

```
(cd escrow && forge test)
NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321 NEXT_PUBLIC_SUPABASE_ANON_KEY=offline JOBS_SANDBOX_ENABLED=false node escrow/rehearse.mjs --api
```

Uses temporary local unlocked accounts, never supply keys. Loopback ports 18549 and 3197. The Jobs receipt lookup is read only, development only. No updates to credit or Stripe orders. The helper pins deployment bytecode including immutable addresses. The test token is not USDC.

Owner deposits and configures each agent separately, then allows specific sellers. Gross spend uses fixed epoch days and 30-day periods, not rolling windows. Caps can be spent on both sides of a boundary; refunds do not reset them. Revocation and reconfiguration invalidate prior agent approvals but do not cancel funded orders. Owner can still review. Seller commits a delivery hash; it does not prove quality. Buyer reviews within three days; anyone can call expire to escalate missed reviews. Disputes have a 14-day decision window then anyone can trigger buyer refund. Missed delivery can be refunded after deadline. No automatic timer transactions. Approved work credits seller less 3% rounded down fee. Withdrawals are separate.

## Pilot checks (Node 22, from repo root)

- `node escrow/readiness.mjs`: two read-only Base endpoints compare code, roles, token, lock and USDC holdings. Exit 2 means the deployment has not finalized on both endpoints. Never treat a safe snapshot as finalized. Exit 0 only confirms the locked baseline.
- `node escrow/fork.mjs`: requires `forge build` in escrow first. Disposable Anvil fork on port 18551, chain 31337. Simulated issuer, admin and arbiter roles only on the fork. No private keys, live tokens or production invitations. Run on an isolated host.
- `pilot.mjs`: trusted roster Maps must come from independently verified account records, never the quote. Agent and seller sign the same typed quote. Use immutable IDs, a unique random bytes32 order per purchase, and a salted hash of agreed terms. Integers are decimal strings, amount in millionths, times in UTC seconds. Owner authority comes from on-chain policy. This is an offline client, not an enforcement layer: the contract itself does not verify signatures, roster, quote expiry or expected policy version. Only authorize trusted agent wallets. Never sign a stale preflight result.
- Persist the verified intent and order before submission. Reconcile by deterministic key at finalized state after uncertain submissions; missing does not mean failed. Stop on mismatch or reorg. Do not recreate an order with a different ID or switch rails. Confirm delivery contents independently before approval. No automatic signing or customer funds in these scripts.

Before production: independent audit, separate verified multisigs and gas signer, canonical token pin and freeze risk review, signed wallet-to-agent identity and immutable price/terms, invite enforcement, cross-rail uniqueness and replay protection across signers, finality/reorg handling, seller evidence and appeal rules, monitoring and timeout keeper, incident and legal review. Do not remove the chain guard to launch. No mainnet signing in the app. The deployed roles are immutable; changing them requires a new deployment.