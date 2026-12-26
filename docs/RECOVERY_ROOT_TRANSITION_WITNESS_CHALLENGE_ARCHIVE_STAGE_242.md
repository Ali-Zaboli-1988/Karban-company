# Stage 242 — Root-Transition Witness Challenge Archive Ledger

## Delivered

- Added a deterministic, domain-separated SHA-256 archive-bundle format for expired witness challenges. Each entry preserves the exact authority, nonce, witness/root-transition pins, issue/expiry times, consume result and original database-recorded timestamp.
- Archive batches are strictly chained by per-authority generation and previous archive hash. The verifier requires the exact next generation, independently supplied parent hash, matching authority/cutoff, sorted unique nonces, a bounded batch (1–500 entries), expired challenges only, valid challenge lifetimes and internally consistent consume fields.
- Added migration `0008_recovery_root_transition_witness_challenge_archives.sql` with append-only batch and item ledgers, per-authority archive head, unique source-challenge membership, source-row foreign keys, exact source-row comparisons and a serialized compare-and-swap append function. PUBLIC table/function privileges are revoked.
- Added `RecoveryRootTransitionWitnessChallengeArchivePostgresStore`: `archiveExpiredChallenges()` copies up to 500 expired, not-yet-archived source challenges per call into an immutable archive batch. Multiple batches form a contiguous hash chain. Empty selections return `NOOP` without advancing the chain.
- `loadHistory()` revalidates every archive hash, batch parent/generation, archive item, original source challenge row and terminal head against caller-supplied external archive generation/hash. A restored or stale database snapshot therefore cannot silently become the expected archive head.
- Added protocol unit tests and PostgreSQL integration coverage for archive persistence, paginated batches, chain continuity, no-op selection, external high-water mismatch, retained source rows and append-only enforcement.

## Verification in Box

- Full API suite: 89 files passed / 7 skipped (675 tests passed / 30 skipped).
- Focused protocol/runtime suite: 38 passed; 10 PostgreSQL integration tests are skipped locally because this Box has no PostgreSQL/Docker service.
- API lint: zero warnings/errors across 255 files; Web lint; API and Web production builds; CSP hash verification; service-worker cache verification; and `git diff --check` passed.
- GitHub Actions CI #51938880922 passed all 40 steps. The PostgreSQL 17 witness-store integration suite applied migrations 0006, 0007 and 0008 in order and passed all 10 integration tests. CI full API suite: 92 files passed / 4 skipped (693 tests passed / 12 skipped).

## Operational boundaries

- This stage creates an immutable archive copy inside the existing dedicated witness database. It does **not** delete, expire-clean, partition or compact the source challenge table. Source deletion and compaction remain explicitly false in protocol decisions.
- The archive chain is not itself an independently administered WORM backup or signed external attestation. Its terminal generation/hash must be held independently and later anchored by the external witness/high-water process. Database replication, off-site export, backup/restore, retention schedules and expiry cleanup remain separate work.
- No runtime endpoint, scheduler, automatic archive job, database role grant, production migration, live DB operation or deployment was added. Runtime remains disabled by default. Migration 0008 has not been applied to a live/production database.
