# Stage 203 — Ambiguous Deletion Approval COMMIT Reconciliation

## Delivered

- Added a fail-closed reconciliation contract for a tombstone INSERT whose COMMIT acknowledgement was lost or became ambiguous.
- Both unique identities — `(deletion_request_id, nonce_hash)` and `approval_hash` — must be checked in one consistent snapshot from the authoritative writable primary.
- `committed` requires both lookups to return the exact same reservation, request, approval, version and hashes.
- `not_committed` is permitted only when both lookups are absent, the snapshot is consistent and primary-sourced, and the original transaction is independently known to have ended. An absent row while the original transaction may still be in flight is `unresolved`, never `not_committed`.
- Replica reads, inconsistent snapshots, unknown transaction outcome, read errors and malformed reader evidence fail closed as `unresolved` or `invalid_input`. Conflicting rows are `conflict`.
- Every outcome explicitly disables retry, replay, release, deletion and automatic mutation. The reconciler never retries an INSERT.

## Security boundary and limitations

- The injected reader must obtain trustworthy transaction-resolution evidence and perform both key lookups under one consistent snapshot on the writable primary. The pure contract cannot establish that evidence by itself.
- `not_committed` is evidence for a separately controlled caller decision, not permission for automatic retry. The caller must preserve the original approval and nonce identity and apply its own audited retry policy, if any.
- No PostgreSQL adapter, transaction management, API/worker wiring, persistent read, migration or deployment was added.
- This stage does not prove synchronous standby application, WAL durability across failover, or backup/restore correctness; those remain separate infrastructure guarantees.

## Verification

- Focused reconciliation suite: 10 tests.
- Full API suite, lint and Nest build results are recorded in `docs/PROJECT_STATUS.md` after execution on the exact GitHub worktree.
