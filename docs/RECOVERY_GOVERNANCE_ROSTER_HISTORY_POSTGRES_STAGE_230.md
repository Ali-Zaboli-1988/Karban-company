# Stage 230 — Durable Governance Roster History & Independent Terminal Anchor

## Delivered

- Added `RecoveryGovernanceRosterHistoryPostgresWriter` to persist the complete offline-root-signed governance roster chain in an append-only PostgreSQL history store, followed by its root-signed terminal anchor in a separately configured PostgreSQL endpoint.
- Added `RecoveryGovernanceRosterHistoryPostgresReader`, a read-only provider that reads both stores in `REPEATABLE READ READ ONLY` primary snapshots, verifies endpoint identities differ, checks row/payload/hash bindings, reconstructs the contiguous bundle chain, verifies every root signature and historical signer interval, verifies the terminal-anchor predecessor/signature chain, and matches the final database heads to an externally supplied signed terminal anchor.
- Added signed terminal-anchor canonicalization, hashing and Ed25519 verification. The anchor binds authority, roster epoch, bundle hash, previous anchor hash, root key ID and issue time.
- Added Anchor Store migration `0004_governance_roster_history.sql`: append-only bundle and terminal-anchor ledgers, mutable CAS head projections, per-authority advisory locks, immutable-row triggers, payload/column consistency checks and PUBLIC privilege revocation. Apply this migration separately to both the roster-history endpoint and the independent terminal-anchor endpoint; the application must configure separate pools.
- Changed Stage 226 PostgreSQL Reader and Writer contracts to require a `RecoveryAnchorTrustRosterHistoryProvider`. They no longer accept a caller-supplied optional event signer resolver. The provider is loaded before database access or append verification; v2 events fail closed if the durable provider cannot resolve their exact event-bound roster. The legacy v1 signer path remains only for existing v1 event compatibility.
- Writer persistence is deliberately two-phase: bundle history first, independent terminal anchor second. Each store requires primary, WAL archive, `synchronous_commit=remote_apply`, and a proven streaming synchronous standby. A failure between stores leaves an unanchored suffix that the reader will reject; no cross-database atomicity is claimed.
- Added typed ambiguous-COMMIT outcomes for each store and a read-only reconciliation method that returns `APPLIED` only when both stores verify against the supplied terminal anchor; all other states remain `CONFLICT`. No automatic retry or rollback is attempted after COMMIT may have been sent.

## Verification

- Stage 230 focused suite: 6 passed.
- Stage 226 trust-registry regression suite: 19 passed.
- Full API suite: 82 files passed, 4 skipped; 617 tests passed, 13 skipped.
- API lint: zero warnings/errors across 236 files.
- Nest API build and `git diff --check` passed.

## Boundaries and outstanding controls

- Migration 0004 has NOT been applied. No PostgreSQL endpoint or credentials were available; all adapter tests use mocked clients. No live concurrency, replication, backup/restore, failover or ambiguous network-COMMIT behavior was exercised.
- No database role grants, runtime/Nest module wiring, KMS/HSM, root-key rotation, external WORM retention or deployment was performed.
- The externally supplied root-signed terminal anchor must be protected outside both PostgreSQL stores. Persisting a copy in a second database does not, by itself, prove independent ownership, separate failure domains or protection from rollback of both stores.
- The two PostgreSQL read snapshots are not globally atomic. The reader fails closed on mismatched heads; callers must retry a fresh read after a legitimate two-store append completes.
- `MAX_BUNDLES` remains 256 for this bounded roster-chain verifier. A later versioned compaction/checkpoint design is required before exceeding that bound; this stage does not silently truncate history.
