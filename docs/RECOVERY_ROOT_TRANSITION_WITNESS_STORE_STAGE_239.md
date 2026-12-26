# Stage 239 — Independent Recovery Root-Transition Witness Store

## Delivered

- Added `RecoveryRootTransitionWitnessPostgresStore`, a persistence adapter for Stage 238 quorum-signed witness checkpoints.
- Before a write, the adapter verifies the Ed25519 witness quorum, trusted roster/key validity, authority, exact expected witness generation and parent hash, exact externally supplied root-transition generation/hash, challenge nonce, canonical checkpoint hash and bounded validity window.
- Appends are serialized per authority and use a strict next-generation/parent compare-and-swap. The persisted root-transition generation cannot move backwards; a same-generation checkpoint must retain the same root-transition hash. A challenge nonce is unique per authority. An exact replay is reconciled against the immutable persisted head and payload before freshness checks, so a retry after the checkpoint TTL can return `IDEMPOTENT_REPLAY` without reopening or advancing state.
- Added repeatable-read head/history inspection. Reads validate contiguous witness generations, predecessor links, canonical checkpoint hashes, payload/column bindings, monotonic root-transition pins and exact terminal-head agreement. Attestation hashing serializes each signed attestation with an explicit field order, so PostgreSQL JSONB key normalization cannot change the canonical checkpoint hash during reload or idempotent replay.
- Added migration `0006_independent_root_transition_witness_checkpoints.sql`: append-only checkpoint ledger, CAS head projection, immutable UPDATE/DELETE/TRUNCATE triggers, unique checkpoint hashes and challenge nonces, payload consistency checks, a fixed-search-path `SECURITY DEFINER` append function and revoked PUBLIC privileges.
- GitHub Actions now provisions a fourth dedicated ephemeral PostgreSQL 17 endpoint for witness-store integration tests, distinct from the primary application DB and the three existing governance stores.
- Added PostgreSQL integration coverage for endpoint separation, migration application, quorum-approved persistence, pool recreation, exact replay both within and after the TTL, stale-generation rejection, tampered quorum rejection and append-only enforcement.

## Verification

- Stage 238 verifier regression: 16 passed, including a regression proving attestation hashes are invariant to JSON object property order. The first live CI PostgreSQL run exposed JSONB key-order normalization in the attestation hash; the canonical serializer was corrected to emit an explicit field order. The two affected PostgreSQL integration cases are pending a fresh CI run.
- Stage 239 PostgreSQL integration tests: 3 skipped locally because the Box does not provide the dedicated PostgreSQL service; these run in GitHub Actions CI.
- API lint: zero warnings/errors across 252 files.
- Nest API production build passed.

## Explicit limitations

- This stage delivers a durable store adapter and CI-only integration environment, **not** a separately deployed witness service or public/private network transport. No HTTP/gRPC endpoint, mTLS listener/client, operator onboarding, witness roster provisioning, challenge issuance service, monitoring, backup/failover or distributed consensus is configured.
- The trusted witness roster, quorum policy, expected witness head, expected root-transition head and challenge nonce remain independently supplied by the caller. A production deployment must obtain these from separately administered and protected sources; neither this DB nor the root-transition DB may be treated as its own independent anti-rollback authority.
- Migration 0006 is not applied to any production database. No production credentials, role grants, witness private keys, KMS/HSM, live DB, runtime enablement or deployment were used.
- The store is not wired into the application runtime. Automatic mutation, replay, deletion and release remain disabled.
