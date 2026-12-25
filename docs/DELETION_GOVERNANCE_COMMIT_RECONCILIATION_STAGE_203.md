# Stage 203 — Ambiguous Deletion Approval COMMIT Reconciliation

## Delivered

- Added a reconciliation contract for a tombstone INSERT whose COMMIT acknowledgement was lost or became ambiguous.
- The reconciler queries both unique identities: `(deletion_request_id, nonce_hash)` and `approval_hash`.
- It confirms `committed` only when both lookups return the exact same reservation, request, approval, version and hashes.
- It reports `not_committed` only when both lookups return no row; one-sided results or identity mismatches are `conflict`; read failures are `unresolved`.
- Invalid input fails closed. Every outcome explicitly disables retry, replay, release, deletion and automatic mutation.

## Security boundary and limitations

- The reader is injected and must query the authoritative primary with a consistent read path. A lagging replica is not suitable for reconciliation.
- The contract never retries an INSERT. A `not_committed` result is evidence for a separately controlled caller decision, not permission for automatic retry.
- No PostgreSQL adapter, transaction management, API/worker wiring, persistent read, migration or deployment was added.
- This stage does not prove synchronous standby application or failover durability; those are separate infrastructure guarantees.

## Verification

- 56 API test files passed; 389 tests passed and 1 skipped.
- API lint reported zero warnings/errors; Nest API build and `git diff --check` passed.
