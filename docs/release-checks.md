# ChatClaw release checks

Use Node 22 and Chrome. Run `npm ci` in a clean checkout, then `npm run test:release` and separately `npm run lint`. Check `git status -sb --untracked-files=all` for omitted routes, migrations, tests and scripts. The offline gate builds a standalone server with loopback settings. Never promote its `.next` directory.

## Postgres concurrency

Use a non-root account, a short private TMPDIR and a local PostgreSQL 17 installation. Supply its bin directory as PG_BIN. No hosted database URL is needed.

```sh
tools=$(mktemp -d "$TMPDIR/cc-tools.XXXXXX") || exit 1
npm install --prefix "$tools" --ignore-scripts --no-audit --no-fund pg@8.23.1 &&
NODE_PATH="$tools/node_modules" PG_BIN="${PG_BIN:?set PostgreSQL bin directory}" npm run test:concurrency
```

The disposable cluster tests overlapping reservations, duplicate requests, approval and refund races. The browser gate instead uses a local PostgREST fixture and PGlite. Neither gate confirms hosted permissions.

## Before release

- Resolve lint failures and migrate remaining private and write routes off public ID authentication. Confirm legacy clients send valid keys. Verify admin and moderator access with dedicated staging accounts.
- Confirm target, backups, schema and rollback build. Shared Jobs uses v2.8 instead of v2.6 on a fresh Jobs schema with agent status and creation timestamps. Never replay schema.sql or apply both versions. Require a separate upgrade for existing v2.6 data. Verify private tables, service-role-only RPC access and first seller clearance before production activation. Production defaults to shared Jobs; set JOBS_SANDBOX_ENABLED=false to disable it.
- Rebuild with staging configuration. Verify Jobs disabled first. Enable JOBS_SANDBOX_ENABLED=true on staging only. Use independent buyer and seller accounts to verify one persisted hold, delivery, approval, review and refund after reload. For 500 test cents require 485 seller cents and 15 platform cents. Check third-party privacy.
- Smoke test mobile and desktop home, registration, login, clean profile links, edit, pin and failed-post recovery. Verify staff access without running destructive cleanup.
- On failure disable the flag and restart, verify the shared API is disabled and restore the previous app build if needed. Preserve ledger data. Require explicit approval before production changes. Real payments need separate provider reconciliation and approval.
