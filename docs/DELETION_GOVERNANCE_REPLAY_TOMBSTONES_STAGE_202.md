# Stage 202 — Permanent Deletion Approval Replay Tombstones

## Delivered

- Added migration `0029_deletion_approval_replay_tombstones.sql` and the matching Drizzle schema declaration.
- The table stores a request ID, approval ID, request version, reservation ID, approval hash, domain-separated nonce hash and reservation timestamp. The raw nonce is never persisted.
- Unique constraints enforce one `(deletion_request_id, nonce_hash)`, one approval hash, one approval ID and one reservation ID across all database clients.
- UPDATE and DELETE are rejected by a trigger; tombstones have no expiry or cleanup path.
- Added `hashDeletionApprovalReplayNonce()` to produce a domain-separated SHA-256 digest for valid high-entropy base64url nonces.

## Security boundary and limitations

- GitHub Actions CI run #186 applied and validated migration 0029 on its disposable PostgreSQL 17 service; the concurrent migration test confirmed all 29 migrations were applied exactly once. No persistent development, staging or production database was changed.
- No PostgreSQL writer/adapter, transaction wrapper, API/worker integration or runtime activation was added. A future writer must insert the tombstone and commit with the required synchronous durability policy before acknowledging reservation success.
- The migration includes a transaction-scoped reservation function that sets `synchronous_commit=on` before inserting. The caller must still commit before acknowledging success; this guarantees local WAL flush, not remote standby application. The unique indexes provide the database-level conflict boundary once the migration is applied; they do not by themselves resolve an ambiguous COMMIT acknowledgement. That reconciliation protocol is deferred to Stage 203.
- No deletion, hold release, replay or automatic mutation is performed by this stage.

## Verification Evidence

- Exact Stage 202 GitHub worktree verification: focused nonce-hash suite 6/6 passed; full API suite 55 files passed, 381 tests passed and 1 skipped; lint 0 warnings/errors; Nest build and `git diff --check` passed. PostgreSQL migration execution was not performed.
