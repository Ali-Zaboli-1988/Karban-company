# Stage 204 — Opt-in PostgreSQL Replay Tombstone Integration Fixture

## Delivered

- Added an opt-in PostgreSQL integration suite for the Stage 202 permanent tombstone SQL function.
- Covers eight concurrent identical reservations (exactly one winner), same-request nonce reuse with a different approval, approval-hash reuse, and visibility of a committed tombstone after clients finish.
- The suite uses a dedicated environment variable namespace and refuses to run unless all three values are supplied: `KARBAN_REPLAY_TEST_DATABASE_URL`, `KARBAN_REPLAY_TEST_DATABASE_NAME`, and `KARBAN_REPLAY_TEST_DELETION_REQUEST_ID`.
- It verifies `current_database()` exactly matches the explicitly expected database name, the name ends in `_test`, the supplied deletion request exists, and the Stage 202 SQL function is installed.
- The suite never applies migrations, creates or deletes deletion requests, truncates tables, or removes tombstones. Test tombstones are permanent by design; each run adds rows to the dedicated test database.
- When the opt-in variables are absent, Vitest skips this integration suite. If only some are set, setup fails closed.

## Required operator preparation

1. Provision a disposable, dedicated PostgreSQL database whose name ends in `_test`.
2. Apply the repository migrations to that database using the separately reviewed migration procedure.
3. Seed one dedicated deletion request and provide its UUID.
4. Run only the integration spec with all three `KARBAN_REPLAY_TEST_*` variables set. Do not point these variables at development, staging or production data.
5. Treat the resulting tombstones as permanent test evidence; provision a fresh disposable database for a clean rerun.

## Verification Evidence

- Exact Stage 204 worktree: full API suite 56 files passed and 1 file skipped; 391 tests passed and 5 skipped (including the 4 opt-in PostgreSQL cases and 1 existing Redis integration case).
- API lint: 0 warnings and 0 errors across 182 files. Nest API build and `git diff --check` passed.
- The PostgreSQL cases were intentionally not run because no dedicated disposable test database was configured.

## Limits

- No PostgreSQL URL or disposable database was available in this implementation session; therefore all four live integration cases were skipped by the opt-in guard and were not executed.
- This fixture does not prove primary failover, synchronous standby application, WAL archival, backup/restore, or process-restart durability across infrastructure failure.
- It does not wire a production repository, API endpoint or worker. No production migration or deployment was performed.
