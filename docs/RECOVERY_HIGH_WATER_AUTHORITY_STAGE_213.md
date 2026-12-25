# Stage 213 — Independent Recovery High-Water Authority

## Delivered

- Added a pure high-water transition evaluator bound to the existing Ed25519 recovery checkpoint verifier and caller-supplied independent observation.
- Requires exact authority scope, contiguous `current generation + 1`, exact current parent hash, and compare-and-swap on the expected `(generation, checkpoint hash)` pair.
- Detects duplicate checkpoint IDs, generations and hashes, stale generations, forks, malformed history and head/history disagreement.
- Allows idempotent retry only when the exact same checkpoint ID, generation and hash are already the current head; replay of an older event or reuse of an ID with different content is rejected.
- Added migration `0030_recovery_high_water_authority.sql`: authority-scoped immutable event ledger, mutable head projection, unique constraints, append-only trigger, per-authority transaction advisory lock and CAS-enforcing append function. The SQL function returns `ADVANCED` or `IDEMPOTENT_REPLAY`; conflicts and malformed transitions raise errors.
- The migration grants no application role access and revokes PUBLIC access to the append function. Runtime integration requires a separately reviewed explicit EXECUTE grant.

## Verification

- Focused Stage 213 suite: 8 passed.
- Full API suite: 64 files passed and 1 skipped; 456 tests passed and 6 skipped.
- API lint: 0 warnings and 0 errors across 197 files. Nest API build and `git diff --check` passed.

## Operational boundary

- The TypeScript evaluator is pure policy code. The SQL migration was reviewed statically but was not applied or executed; no PostgreSQL endpoint or `psql` client was available in this Box session.
- No runtime adapter, connection pool integration, production database operation, migration execution, role grant, failover/replication validation or deployment was performed.
- The database append function serializes writes and enforces CAS/append-only history, but checkpoint cryptographic verification remains the responsibility of the caller before invoking it. The function is not a substitute for external independent witness infrastructure or durable backup/failover guarantees.