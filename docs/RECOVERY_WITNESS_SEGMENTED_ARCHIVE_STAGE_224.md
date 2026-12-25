# Stage 224 — Durable Segmented Checkpoint Archive & Independent Anchor Persistence

## Delivered

- Added migration `0033_recovery_witness_segment_checkpoint_archive.sql` for an authority-scoped append-only checkpoint archive and mutable head projection. The archive records the signed checkpoint payload, canonical segment boundaries, Registry start snapshot, checkpoint hash, generation interval and predecessor hash.
- Added an immutable-row trigger that rejects UPDATE, DELETE and TRUNCATE, unique constraints for checkpoint IDs, authority segment indexes, generation endpoints and hashes, plus a per-authority advisory-lock/CAS append function. The SQL function checks that the signed JSON payload fields match the indexed relational columns.
- Added a separate migration at `database/recovery-anchor-store/migrations/0001_independent_segmented_recovery_anchors.sql`. This migration is deliberately outside the normal application migration directory and must be installed only on a separately administered PostgreSQL endpoint.
- The independent anchor store keeps signed terminal anchors in an append-only ledger with its own head, uniqueness constraints, immutability triggers, predecessor hash chain, per-authority advisory lock and CAS append function.
- Added signed Ed25519 terminal anchors binding authority, segment count, generation, final event hash, final checkpoint hash, checkpoint ID, previous anchor hash, issue time and anchor signer key ID.
- Added `RecoveryWitnessSegmentedArchivePostgres`. It validates checkpoint signatures and event/segment/Registry binding before connecting, requires distinct PostgreSQL server address/port endpoints, and proves primary, WAL archive and synchronous `remote_apply` replication readiness independently on both endpoints.
- Persistence is deliberately ordered: commit checkpoint to archive first, then append its independently signed terminal anchor to the separate anchor store. It does not pretend two PostgreSQL databases can commit atomically.
- Ambiguous archive and anchor COMMIT acknowledgements have separate typed errors and read-only primary reconciliation methods. No blind retries or rollback are issued after a COMMIT attempt. An anchor can be retried only after reconciliation; exact already-persisted heads are verified and treated idempotently.
- Checkpoint and anchor signing keys must be distinct from each other and from trusted event approval keys. Signatures are verified before persistence and again during anchor reconciliation.

## Database migration handling

- Migration 0033 is a new application-database migration, but it was not applied in this stage.
- The independent anchor migration is not included in the normal app migration runner. It is intended for a separately operated PostgreSQL cluster and must not be applied to the same server as the archive endpoint.
- No database endpoint/credentials were configured. SQL was statically reviewed; no `psql`, live PostgreSQL integration, migration, role grant, deployment or runtime wiring was performed.
- No application role grants are included. Explicit grants require a separate least-privilege review.

## Failure model and limitations

- Archive and anchor commits are not distributed-transaction atomic. If archive commit succeeds and anchor commit fails or is ambiguous, the archive segment remains durable while the anchor is behind. Reconcile the anchor primary; do not replay the whole archive write blindly.
- Distinct network endpoints are checked by server address/port, but this alone does not prove separate ownership, administration, cloud account, physical failure domain or organizational independence.
- PostgreSQL append-only triggers and revoked PUBLIC privileges do not protect against a database superuser, compromised owner, storage administrator or malicious backup/restore operator. This is not WORM/object-lock storage and does not establish external timestamp provenance.
- Private keys remain caller-managed/in-memory; no KMS/HSM, rotation/revocation service, external witness quorum, backup/restore drill, failover exercise, monitoring or runtime integration is delivered.
- The archive stores segment checkpoint metadata and the start Registry snapshot; the lifecycle event payloads remain in the Stage 221 ledger. Full reconstruction still requires the corresponding durable event rows and the independently anchored chain.

## Tests

- Independent anchor signing suite: 5 passed.
- Segmented archive PostgreSQL adapter suite: 8 passed, including separate-endpoint enforcement, durability fail-closed, ambiguous archive/anchor COMMIT handling, read-only reconciliation and rejection of untrusted checkpoint signers.
- Focused adapter and anchor suites: 13 passed.
- Full API suite: 76 files passed, 4 skipped; 563 tests passed, 13 skipped.
- API lint: zero warnings/errors across 224 files.
- Nest API build and `git diff --check` passed.
- PostgreSQL CLI was not installed and no test database endpoint was configured; neither migration was applied or exercised against a live server.