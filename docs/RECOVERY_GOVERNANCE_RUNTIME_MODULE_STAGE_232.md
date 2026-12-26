# Stage 232 — Fail-Closed Recovery Governance Runtime Wiring

## Delivered

- Added an opt-in `RecoveryGovernanceRuntimeModule` to the Nest application graph. The feature remains disabled unless `RECOVERY_GOVERNANCE_RUNTIME_ENABLED=true`; the default and explicit `false` modes create no recovery database pools.
- Added strict startup parsing for the authority contract, pinned Ed25519 offline-root public key, signed terminal roster anchor, two PostgreSQL URLs, externally protected anchor-trust generation/hash and minimum approval quorum.
- Startup validates the root public-key type, verifies the configured root-signed terminal anchor, checks authority/anchor/root identity binding, validates the external trust head and quorum, and requires distinct PostgreSQL endpoints. Production endpoints require certificate-verifying `sslmode=verify-full` or `verify-ca`.
- Added separately named and bounded PostgreSQL pools for roster history and the Anchor Store. The Anchor Store pool is used for both the independently persisted roster terminal anchor and the existing anchor-trust ledger; the roster-history pool remains a distinct failure domain. Pools close on Nest application shutdown.
- Added an internal-only `RecoveryGovernanceRuntimeService` that wires the Stage230 durable roster reader/writer to the Stage226 anchor-trust reader/writer. Event signer resolution is exclusively sourced from the verified durable roster provider; the runtime passes an empty legacy signer list so old v1 fallback cannot silently authorize new v2 operations.
- Runtime read and append methods accept refreshed externally protected trust-head and terminal-anchor inputs when callers have advanced those anchors. Startup values are bootstrap defaults only; no automatic trust-anchor advancement is claimed.
- Added configuration and Nest module tests for disabled-by-default behavior, strict enablement, root signature verification, malformed/partial configuration, endpoint separation, TLS policy and pool lifecycle.

## Configuration contract

Enable only after the two Anchor Store migrations (`0003_event_bound_governance_roster.sql` and `0004_governance_roster_history.sql`) have been independently reviewed and applied to the intended stores, database roles have least-privilege grants, and all external anchors/root custody are provisioned. Required variables when enabled:

- `RECOVERY_GOVERNANCE_RUNTIME_ENABLED=true`
- `RECOVERY_GOVERNANCE_AUTHORITY_JSON`
- `RECOVERY_GOVERNANCE_OFFLINE_ROOT_KEY_ID`
- `RECOVERY_GOVERNANCE_OFFLINE_ROOT_PUBLIC_KEY_PEM`
- `RECOVERY_GOVERNANCE_ROSTER_HISTORY_DATABASE_URL`
- `RECOVERY_GOVERNANCE_ANCHOR_DATABASE_URL`
- `RECOVERY_GOVERNANCE_ROSTER_TERMINAL_ANCHOR_JSON`
- `RECOVERY_ANCHOR_TRUST_EXPECTED_GENERATION`
- `RECOVERY_ANCHOR_TRUST_EXPECTED_HEAD_HASH`
- `RECOVERY_ANCHOR_TRUST_MINIMUM_APPROVALS`

Do not put private signing keys in these variables. The runtime needs only the offline root public key; roster bundles and events must already carry valid signatures from independently controlled signers. In production, both PostgreSQL URLs must use certificate-verifying TLS. Supply refreshed external anchors to the service after legitimate ledger advancement; do not assume the bootstrap environment values advance themselves.

## Verification

- Focused configuration/module tests: 8 passed.
- Full API suite: 84 files passed / 5 skipped; 625 tests passed / 16 skipped.
- Nest API build passed; API lint zero warnings/errors across 241 files; Web lint passed; `git diff --check` passed.

## Boundaries

- Runtime activation remains OFF by default and was not enabled in Box or CI. No production connection strings, credentials, private keys or real authority data were added.
- The service is internal Nest dependency injection only; no HTTP endpoint, scheduled task, background worker or user-facing recovery action was added.
- No database migration was applied, no application database role was granted, and no production PostgreSQL connection, replicated durability check, deployment or migration was executed.
- CI verifies the migrations and SQL append behavior on ephemeral test databases. It does not prove independent organizational ownership, separate cloud accounts, production synchronous replication, root-key custody, HSM/KMS, external anchor distribution or backup/failover recovery.
- The two-store roster writer remains non-atomic across PostgreSQL endpoints. An incomplete cross-store append is detected by the reader and requires external reconciliation; the runtime never performs an automatic retry after ambiguous COMMIT.
