# Stage 214 — PostgreSQL High-Water Adapter

## Delivered

- Added `RecoveryHighWaterPostgresAdapter`, which runs the Stage 213 high-water transition in a single PostgreSQL transaction using a dedicated `PoolClient`.
- Requires the connected server to be the authoritative primary; requires replication-capable WAL, WAL archiving and a configured archive command, `synchronous_commit = remote_apply`, configured synchronous standby names, and at least one streaming synchronous standby.
- Sets and verifies transaction-local `synchronous_commit = remote_apply` before any high-water write.
- Acquires a per-authority transaction-scoped advisory lock before reading the current head/history. The append function also takes the same transaction lock and enforces the expected-generation/hash CAS and append-only insert.
- Verifies checkpoint signature and independent observation through the Stage 213 pure evaluator before calling the SQL append function.
- Added `RecoveryHighWaterCommitOutcomeUnknownError`. If the COMMIT acknowledgement is lost, the adapter destroys that connection, does not issue a blind ROLLBACK or retry, and surfaces the checkpoint identity/hash for reconciliation.
- Added read-only `reconcileAmbiguousCommit()`, which checks the authoritative primary's event and current head and returns `APPLIED`, `NOT_APPLIED`, or `CONFLICT`. It never retries a write.
- Added explicitly gated PostgreSQL integration tests requiring a database URL and expected database name ending in `_test`; tests cover concurrent idempotent writers and persistence after recreating the connection pool.

## Verification

- Full API suite: 65 files passed and 2 skipped; 463 tests passed and 8 skipped.
- Stage 214 adapter unit tests: 7 passed.
- Two PostgreSQL integration tests were skipped because no dedicated test database credentials/endpoint were configured in this environment.
- API lint: 0 warnings and 0 errors across 200 files. Nest API build and `git diff --check` passed.

## Operational boundary

- The adapter is a standalone, injectable-by-construction class and is not wired into an application endpoint, worker, or production service in this stage.
- No PostgreSQL endpoint, dedicated `_test` database, or `psql` client was available. No migration was applied, no live query/transaction was executed, and no real concurrent database or pool-recreation test was performed.
- The adapter intentionally refuses writes unless primary, synchronous replication, WAL archive configuration and `remote_apply` are observable. Configuration evidence is not a substitute for independent failover drills, backup/restore validation, replication topology review, or proof of standby durability.