# Stage 226 — Independent Anchor Signer Trust Registry & Key Lifecycle

## Delivered

- Added `evaluateRecoveryAnchorTrustRegistry()`, a bounded, read-only reconstruction of an authority-scoped anchor-key trust ledger.
- Trust events are canonicalized and domain-separated, Ed25519 signed by a configurable quorum of distinct active governance signer identities and public keys, and linked by a contiguous generation/hash chain.
- Supports `REGISTER`, `SUSPEND`, `REINSTATE`, `ROTATE` and terminal `REVOKE`. Rotation retires the prior key and registers a distinct new key. Revocation cannot be reversed. Duplicate key IDs and public-key fingerprints are rejected.
- Records historical active validity intervals. A previously suspended or revoked key can verify an anchor issued while that key was valid, but cannot authenticate a new anchor outside its registered active intervals.
- Added `RecoveryAnchorTrustPostgresReader`: reads the trust event ledger and head from the anchor-store primary in a `REPEATABLE READ READ ONLY` snapshot, verifies row/payload/hash binding, and compares the database head with an independently supplied generation/hash before reconstructing trust.
- Added `RecoveryAnchorTrustPostgresWriter`: verifies the complete quorum-signed event batch before acquiring a connection, requires primary/WAL archive/`remote_apply`/a streaming synchronous standby, and persists through the SQL append function with per-event CAS. Exact complete-batch replay is accepted only when every event and the final head match. Ambiguous COMMIT destroys the connection and returns an outcome-unknown error; no blind retry or rollback follows a COMMIT attempt. A read-only reconciliation method distinguishes `APPLIED`, `NOT_APPLIED` and `CONFLICT` by checking the exact final or prior history against the independent head anchor.
- Added migration `database/recovery-anchor-store/migrations/0002_anchor_signer_trust_registry.sql`, intentionally separate from the main application migration runner. It creates an append-only event ledger, head projection, immutability triggers, PUBLIC privilege revocation and an authority-scoped advisory-lock/CAS append function. The SQL function checks event payload/column binding and chain continuity; cryptographic quorum/transition validation remains the API's responsibility.
- Added `reconcileRecoveryWitnessSegmentedArchiveWithTrustRegistry()` and an end-to-end test. Stage 225 reconciliation now has an entry point that derives historical Anchor signer keys from the quorum-verified trust ledger and checks each anchor's issue time against its registered active interval.
- Deterministic audit identifiers and record hashes are emitted. Automatic mutation, replay, deletion and release remain disabled.

## Tests

- Focused trust-registry suite: 18 passed.
- Focused Stage 225 reconciliation suite: 12 passed, including trust-registry integration.
- Full API suite: 78 files passed, 4 skipped; 593 tests passed, 13 skipped.
- API lint: zero warnings/errors across 228 files.
- Nest API build and `git diff --check` passed.

## Safety and operational limits

- No live PostgreSQL endpoint or credentials were configured. The reader was tested with mocked primary/read-only clients only.
- Migration 0002 was not applied. No database role grants, live append, runtime API/worker wiring or deployment was performed.
- The writer is a standalone adapter, not yet wired into a production API/worker. Trusted governance-key distribution, KMS/HSM custody and automatic trust-ledger synchronization are not implemented.
- The external generation/hash supplied to the reader must come from a separately protected authority. A database head alone cannot detect a full-database rollback.
- Historical key validity proves the signed registry's declared intervals, not external timestamp quality or physical custody/organizational independence.