# Stage 219 — Recovery Archive Witness Persistence & Append-Only Ledger

## Delivered

- Added migration `0031_recovery_archive_witness_receipts.sql` with authority-scoped receipt ledger and mutable head projection.
- The receipt ledger binds witness/key, archive identity/generation, manifest and payload digests, witness generation, predecessor hash, receipt hash, observation/retention timestamps and Ed25519 signature.
- Enforces unique authority-scoped generations, receipt IDs, receipt hashes and one receipt per witness/archive. Foreign keys bind the head projection to an actual ledger event.
- Adds UPDATE, DELETE and TRUNCATE guards for the receipt ledger; PUBLIC table/function privileges are revoked. Runtime-role grants are intentionally excluded.
- Adds a per-authority advisory-lock append function with contiguous generation and parent-hash validation, expected-head compare-and-swap and exact-current-head idempotency.
- Added a PostgreSQL adapter that invokes Stage 218 receipt verification itself before connecting, checks primary/WAL/archive/synchronous-standby readiness, sets and verifies transaction-local `synchronous_commit=remote_apply`, and appends an entire verified batch in one transaction.
- Concurrent identical batch retries are recognized only when every receipt ID/generation/hash exactly matches the persisted batch and the current head matches its final receipt. Partial or conflicting persistence fails closed.
- On ambiguous COMMIT acknowledgement loss, the adapter destroys the connection and raises a typed outcome-unknown error. A separate read-only primary reconciliation checks the exact authority/archive/generation range and final head; it never retries writes.
- Tightened Stage 218 witness verification so the signing key supplied for a witness must fingerprint-match the active registry entry's key.
- All decisions retain mutation/replay/deletion/release disabled.

## Verification

- Focused adapter suite: 8 passed.
- Focused witness verifier suite: 7 passed.
- Full API suite: 70 files passed and 3 skipped; 503 tests passed and 11 skipped.
- API lint: zero warnings and errors across 211 files. Nest API build and `git diff --check` passed.
- Three PostgreSQL integration tests are gated and skipped because no dedicated `_test` database endpoint/credentials were provided. They cover concurrent duplicate batches, persistence after pool recreation, and UPDATE/DELETE append-only guards.

## Operational boundary

- Migration 0031 was created and statically reviewed but NOT applied to any database. No live PostgreSQL append, concurrency test, retention enforcement, role grant, deployment or runtime endpoint integration occurred.
- The integration suite requires `KARBAN_ARCHIVE_WITNESS_TEST_DATABASE_URL` and `KARBAN_ARCHIVE_WITNESS_TEST_DATABASE_NAME`, with a dedicated database name ending `_test`, Stage 0031 applied, and synchronous replication/WAL/archive configuration satisfying the adapter's fail-closed durability probe.
- The ledger is append-only at the database trigger/privilege layer, not a claim of external WORM or protection from privileged database administrators. KMS/HSM, external witness services, key lifecycle and actual storage retention enforcement remain separate work.