# Stage 206 — WAL, Replication, Failover and Backup/Restore Readiness Gate

## Delivered

- Added `apps/api/scripts/audit-deletion-replay-durability.mjs`, an opt-in, read-only PostgreSQL evidence collector and fail-closed readiness evaluator.
- The collector observes primary/standby role, `wal_level`, archive mode/command configuration, `synchronous_commit`, configured synchronous standby names, connected replication peers and `pg_stat_archiver` status.
- The CLI requires `KARBAN_READINESS_AUDIT_CONFIRM=READ_ONLY_AUDIT`, a `DATABASE_URL`, sets read-only transaction defaults, uses a dedicated application name, and issues only SELECT statements. It does not change PostgreSQL settings or perform writes.
- The gate always remains `NO_GO` until independent evidence is supplied through a separately governed future process: a witnessed failover drill, an independently verified backup/restore drill, and proof that permanent deletion replay tombstones survive restore without rollback/replay. SQL configuration alone cannot attest these operational guarantees.
- Every report explicitly keeps automatic mutation, replay, deletion and hold release disabled.
- Added unit tests for primary role, WAL/archive settings, synchronous standby, synchronous commit, archiver health, missing evidence and read-only query behavior.

## Existing CI evidence — scope boundary

The repository CI workflow already provisions PostgreSQL 17 and includes a CI-only encrypted `pg_dump` / AES-256-GCM authentication / restore into a separate CI database, then checks a probe row, migration count and public table inventory. This is useful automated test evidence for that CI run only. It is not evidence of production backup retention, off-site immutability, key recovery, point-in-time recovery, production failover, standby durability or permanent tombstone anti-rollback. A workflow definition in GitHub is not itself a successful CI run; the Actions run must complete successfully before claiming those CI checks passed.

## Verification and limitations

- Focused Stage 206 suite: 8 tests passed.
- Full API suite: 57 test files passed, 1 skipped; 399 tests passed, 6 skipped.
- API lint: 0 warnings and 0 errors across 183 files. Nest API build and `git diff --check` passed.
- No `DATABASE_URL` was supplied for an operational audit; no live PostgreSQL was queried. No failover, WAL archive retrieval, backup, restore or production operation was executed.
- The gate deliberately cannot report `GO` from configuration observations alone. Independent attestation and evidence verification require a later stage and an approved operational environment.