# Stage 236 — Durable Recovery Governance Root-Key Transition Store

## Scope

Stage 236 adds a dedicated PostgreSQL persistence adapter and standalone migration for the Stage 234/235 signed root-key transition chain. The store is designed for a separately administered recovery-root trust-store endpoint, not the application database.

## Persistence and verification

- Migration `database/recovery-anchor-store/migrations/0005_recovery_root_key_transition_history.sql` creates an append-only transition ledger and a CAS-protected terminal-head projection.
- Each row binds authority, contiguous generation, predecessor hash, transition hash and the complete signed transition payload. SQL enforces authority/generation/parent binding, unique generations and hashes, advisory-lock serialization and exact-head compare-and-swap.
- The append function permits only genesis or the exact next generation. Identical replay is accepted only when both immutable payload and current head match; conflicting content, stale parents and forks fail closed.
- UPDATE, DELETE and TRUNCATE are blocked on transition history. Public table/function privileges are revoked. The append function is `SECURITY DEFINER` with a fixed search path; a deployment must grant only its EXECUTE privilege to a dedicated writer role, never broad table mutation privileges.
- `RecoveryRootKeyTransitionPostgresStore` verifies the full signed chain before writes, checks the existing persisted prefix/head under a transaction lock, and appends only the unpersisted suffix. Reads use a repeatable-read, read-only snapshot and revalidate every stored row and the independently supplied terminal generation/hash.
- Ambiguous COMMIT is surfaced as a dedicated error. The read-only reconciliation method checks the authoritative primary and never retries a write.
- CI provisions a dedicated PostgreSQL service and integration suite covering migration application, multi-step append, pool-restart recovery, exact replay, stale CAS/fork/tamper rejection, terminal-anchor mismatch and append-only enforcement.

## Security boundaries and limitations

- The initial root pin and expected terminal generation/hash remain independently provisioned; the database head is not itself an independent anti-rollback anchor. A database administrator capable of restoring an old snapshot can roll the store back unless an external witness/high-water source detects it.
- The adapter currently requires a complete genesis-based history (generation 0 / all-zero parent); compaction and partial-history bootstrap are not implemented.
- No live production database was accessed. Migration 0005 is not applied to any production or runtime database. The new writer is not Nest/runtime-wired, and no application role grant, endpoint, scheduler, KMS/HSM integration, root-key custody, deployment or automatic root advancement was added.
- The CI PostgreSQL service is ephemeral and test-only; it does not prove production replication, backup/restore, WORM retention, independent organizational ownership or failure-domain separation.

## Verification

- Stage 234/235 focused regression: 13 passed locally.
- Full API suite: 87 files passed / 6 skipped (645 passed / 20 skipped). The four Stage 236 PostgreSQL integration tests were skipped locally because Box has no PostgreSQL/Docker service; all four passed in GitHub Actions CI run #51879943520.
- API lint: zero warnings/errors across 248 files; Web lint and API/Web production builds passed; `git diff --check` passed.
- The four Stage 236 PostgreSQL integration tests are configured to run in GitHub Actions against an isolated ephemeral PostgreSQL 17 service; they passed in GitHub Actions CI run #51879943520 (89 test files passed, 4 skipped; 653 tests passed, 12 skipped).