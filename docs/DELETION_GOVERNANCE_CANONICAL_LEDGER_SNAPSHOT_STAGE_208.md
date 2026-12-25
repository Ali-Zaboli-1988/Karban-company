# Stage 208 — Canonical Deletion Replay Ledger Snapshot

## Delivered

- Added a canonical snapshot reader for deletion_approval_replay_tombstones.
- Reads all rows in one PostgreSQL REPEATABLE READ READ ONLY transaction, commits the read transaction, and rolls back on failure.
- Uses explicit SQL ordering by deletion request, reservation timestamp and row ID.
- Formats PostgreSQL timestamps as UTC with six fractional digits before they enter JavaScript, preserving microsecond precision rather than relying on JavaScript Date millisecond precision.
- Canonical JSON uses a fixed versioned envelope and deterministic record property order. SHA-256 is domain-separated with KARBANCO:DELETION-REPLAY-LEDGER-SNAPSHOT:V1.
- Rejects malformed digests, invalid request versions and noncanonical timestamps.
- Every snapshot explicitly prohibits automatic mutation, replay, deletion and hold release.

## Verification

- Focused Stage 208 suite: 8 passed.
- Full API suite: 59 files passed, 1 skipped; 414 tests passed, 6 skipped.
- API lint: 0 warnings and 0 errors across 187 files. Nest API build and git diff --check passed.

## Limitations

- Tests use mocked PostgreSQL client responses; no live database or repeatable-read behavior was exercised against PostgreSQL in this session.
- No ledger rows are changed, no migration is required, and no snapshot is persisted or exported to an external witness in this stage.
- Snapshot hash is a deterministic digest of the rows visible to this database transaction. It does not independently prove that the database itself has not been rolled back; Stage 207's independent observation and later high-water/witness stages are needed for that.
- No production database, migration, deployment, replay, deletion or release was performed.