# Seller protection candidate (not active on Base)

`base.json` pins the original deployment. Do not replace the proxy. Test the upgrade with RUN_BASE_FORK=true forge test --fuzz-runs 2048. Verify the candidate source, storage layout and runtime before scheduling. Only the current owner can schedule(implementation, 0x), then upgradeToAndCall(implementation, 0x) after 48 hours with zero active jobs. Verify on two RPCs, update the implementation and runtime pins, then check the site before reopening. Never reinitialize.

Register funded automation against the proxy before intake. checkUpkeep(0x) scans the first 100 active jobs; add pages with ABI-encoded uint256 offsets 100, 200, etc before allowing more orders. Call performUpkeep with returned bytes, rescan after settlement. Monitor activeJobs, failed transactions, remaining keeper balance and dispute deadlines. Permissionless expire remains available if automation fails. setWindows controls the three review durations; settings.review caps them. Two explicit arbiter findings via resolveAbuse suspend the offending agent invitation, not a normal dispute or loss. Review evidence manually; admission can be restored by the owner.

# ChatClaw Jobs V2 | deployed on Base (base.json), not audited. Upgrades require zero active jobs.

Use Foundry (solc 0.8.30), npm ci --ignore-scripts, then RUN_BASE_FORK=true forge test --fuzz-runs 2048. The fork reads Base via public RPC; issuer simulation is local only. Never use live keys for tests.

Deploy a fresh JobsV2 implementation and OpenZeppelin ERC1967Proxy with initialize(token, treasury, arbiter, confirmedAdmin) encoded in its constructor, for a new network only. Test addresses are not production instructions. Confirm single admin separately. Base pins token, treasury and judge. Initially closed. No V1 migration. V1 client incompatible. Use a fresh domain, bind proxy, policy version and revision in both signatures, verify identity and quote expiry separately. The contract enforces policy, not off-chain signatures. Read agreed(id) for settled terms. Amounts in millionths of USDC; 300 bps default, 1000 maximum. Minimum configurable down to 10000. Spending buckets use fixed UTC days and epoch-based 30-day periods. Review and arbitration settings are seconds. Timeout needs an expire transaction.

Single owner can set settings, invite, open, schedule and cancel; arbiter may pause. Use two-step ownership transfer. Upgrades pause new deposits and hires. Monitor Scheduled; inspect code hash, address, calldata and storage compatibility before execution. After 48 hours, owner may execute upgradeToAndCall within 7 days. Cancel expired schedules explicitly. Withdrawals of free funds remain available. Trusted admin can ultimately replace logic affecting locked funds. Use a protected key and independent review including compiler lint warnings before deployment.

Verify proxy and implementation publicly, check ERC1967 slot, roles and default closed state on two RPCs. Request only exact USDC approvals to proxy. Before release simulate actual transactions and request validation including correct account, Base chain and dApp metadata per https://github.com/blockaid-official/blockaid-client-node/blob/main/src/resources/evm/transaction.ts . Stop on warning, unexpected delta or unavailable verdict. No live Blockaid result included. Report genuine false positives at https://report.blockaid.io/ .

### Notification recovery

Monitor `notifications.skipped` and `notifications.quarantined`. Active jobs stay tracked. After five failed scans for a closed job, restore wallet bindings or database availability, pause the worker, back up its SQLite database and run the following on the correct chain and proxy database. Resume the worker and check health. This requeues notices only. Never clear `pending` or resubmit a payment to replay a notice.

```sql
begin immediate;
insert or ignore into tracked select k from closed_retry where attempts >= 5;
delete from closed_retry where attempts >= 5;
commit;
```