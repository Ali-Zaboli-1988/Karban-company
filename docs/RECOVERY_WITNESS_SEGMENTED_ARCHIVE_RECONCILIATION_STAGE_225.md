# Stage 225 — Cross-Store Recovery Reconciliation & Archive Rehydration

## Delivered

- Added `reconcileRecoveryWitnessSegmentedArchive()` as a read-only reconciliation engine for the Stage 221 lifecycle ledger, Stage 223 segmented checkpoint history and Stage 224 independent signed anchor chain.
- Verifies every anchor signature against an explicit active anchor trust set; enforces unique trusted anchor keys, anchor predecessor hashes, contiguous segment counts, monotonic generations/timestamps and exact per-segment checkpoint/event heads.
- Enforces anchor signing-key separation from checkpoint signers and event approval signers. Anchor keys are supplied through a separately managed trust set; they are not inferred from checkpoint keys.
- Reuses Stage 223 bounded governance replay and checkpoint verification to rehydrate the terminal Registry without writing to the ledger or archive.
- Compares every archived event row with the durable lifecycle ledger, including identity, authority, generation, witness, action, timestamp, predecessor hash and canonical event payload hash.
- Compares the archive, independent anchor and lifecycle-ledger head projections with the verified terminal history. Detects missing stores, archive/ledger lag, archive excess, anchor lag/ahead, signature/fork failures, altered ledger rows and stale head projections.
- Produces deterministic domain-separated audit event ID and audit record hash. All mutation, replay, deletion and release flags remain false.
- Added `RecoveryWitnessSegmentedArchiveReader`, which reads checkpoint rows, lifecycle events and both head projections from the archive primary and signed anchor rows/head from the independent anchor primary. It uses separate `REPEATABLE READ READ ONLY` transactions, verifies distinct PostgreSQL endpoints and rechecks primary status inside each snapshot. It never issues DML or repair operations.

## Consistency model

- PostgreSQL repeatable-read snapshots are internally consistent per endpoint, but there is no distributed snapshot across two independent PostgreSQL servers. The reconciliation therefore verifies cryptographic cross-links and all three persisted heads; it reports discrepancies rather than assuming simultaneous snapshots.
- The reader expects the Stage 221 lifecycle ledger and Stage 223 checkpoint archive to be present in the archive database, and the Stage 224 anchor schema on a separately operated PostgreSQL endpoint.
- Trust roots, authority contract, genesis Registry snapshot and current anchor signer public keys remain caller-supplied. A successful check is only as trustworthy as those independently provisioned inputs.

## Safety and operational limits

- No event replay into production, Registry write-back, archive repair, anchor repair, deletion, release, or migration is performed.
- No database endpoint or credentials were configured for this stage; database reads were not exercised against a live PostgreSQL service.
- No migration, role grant, runtime API/worker wiring, deployment, KMS/HSM integration, external WORM retention or backup/restore/failover exercise was performed.
- A successful reconciliation demonstrates consistency of the supplied/read records and trust roots; it cannot prove that a compromised database administrator did not rewrite an entire database together with its head projections, or that two endpoints are under separate ownership/physical failure domains.

## Tests

- Focused Stage 225 suite: 11 passed, including successful Registry rehydration, bad anchor signature, anchor-key reuse, ledger divergence, stale heads, read-only SQL and same-endpoint rejection.
- Full API suite: 77 files passed, 4 skipped; 574 tests passed, 13 skipped.
- API lint: zero warnings/errors across 226 files.
- Nest API build and `git diff --check` passed.
- No PostgreSQL endpoint or credentials were configured; the reader was validated with mocked primary/read-only clients, not a live database.