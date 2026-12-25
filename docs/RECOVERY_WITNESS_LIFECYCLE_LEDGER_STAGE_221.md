# Stage 221 — Durable Recovery Witness Lifecycle Ledger

## Delivered

- Migration `0032_recovery_witness_lifecycle_ledger.sql` adds authority-scoped lifecycle event history and a mutable head projection.
- Event rows persist the complete governance event payload, action, witness identity, generation, parent hash, event hash and occurrence/recording timestamps.
- Unique constraints prevent duplicate event IDs, generations and event hashes within an authority. Foreign keys bind the head projection to a persisted event.
- UPDATE, DELETE and TRUNCATE are blocked on the event ledger. PUBLIC table/function privileges are revoked; no application-role grants are made.
- `RecoveryWitnessLifecyclePostgresLedger` verifies the full quorum-signed event batch before acquiring a DB connection, then uses a single transaction, per-authority advisory lock, expected generation/hash CAS, and atomic event/head appends.
- Exact complete-batch retries are idempotent only when every persisted event hash/payload and the current head match. Partial, forked or stale batches fail closed.
- Transaction writes require a primary, WAL/archive configuration, `synchronous_commit=remote_apply`, and a proven synchronous streaming standby.
- Ambiguous COMMIT acknowledgement destroys the connection. Read-only primary reconciliation returns `APPLIED`, `NOT_APPLIED`, or `CONFLICT`; the adapter never retries writes automatically.
- Dedicated PostgreSQL integration tests are gated by `KARBAN_WITNESS_LIFECYCLE_TEST_DATABASE_URL` and `_NAME`; the database name must end `_test`.

## Verification and limitations

This stage adds persistence primitives and a migration, but does not apply the migration, grant runtime roles, wire an API/worker, deploy, or run against a live database. No dedicated PostgreSQL endpoint/credentials are available in this task; integration tests remain gated/skipped. The adapter accepts caller-supplied governance inputs and verifies them, but it does not independently fetch a trusted historical registry snapshot or governance signer trust root from durable storage. The migration's table/function owner remains privileged; production ownership and grants require a separate reviewed migration. External KMS/HSM custody, key rotation ceremony, independent witness operations, backup/restore and failover validation remain outstanding.

## Test results

- Focused ledger adapter suite: 7 passed.
- Full API suite: 72 files passed, 4 skipped; 521 tests passed, 13 skipped.
- API lint: zero warnings/errors across 216 files.
- Nest API build and `git diff --check` passed.
- PostgreSQL integration suite: 2 tests skipped because the dedicated `_test` database endpoint/credentials are not configured.