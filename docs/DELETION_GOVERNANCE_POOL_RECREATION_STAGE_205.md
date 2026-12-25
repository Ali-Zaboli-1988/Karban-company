# Stage 205 — Tombstone Persistence Across Connection Pool Recreation

## Delivered

- Extended the opt-in PostgreSQL integration suite to insert a permanent replay tombstone, close the original `pg` connection pool, construct a fresh pool from the same explicitly configured test database URL, and read the tombstone again.
- The test also verifies the recreated pool is connected to the same database name captured during the fail-closed Stage 204 preflight.
- The assertion checks both reservation ID and approval hash, not merely row count.
- No deletion, update, truncation, cleanup, migration or schema mutation is performed. The inserted tombstone remains permanent; use a fresh disposable `_test` database for clean reruns.

## Verification and limitations

- The Stage 205 integration test is opt-in under the existing `KARBAN_REPLAY_TEST_*` guard. No disposable PostgreSQL endpoint was configured in this session, so the PostgreSQL integration tests were skipped and pool-recreation durability was not empirically demonstrated.
- Unit/API suite, lint, build and diff-check results are recorded in `docs/PROJECT_STATUS.md` after execution on this exact worktree.
- Recreating a client pool is not equivalent to PostgreSQL server restart, primary failover, WAL recovery or backup/restore. Those remain separate, unproven infrastructure properties.
- No production database, deployment or runtime API/worker integration was changed.