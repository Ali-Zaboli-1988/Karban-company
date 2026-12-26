# Stage 243 — Caller-Driven Witness Challenge Archive Runtime Integration

## Delivered

- Connected the Stage 242 challenge-archive PostgreSQL adapter to the existing opt-in Recovery Governance runtime. The archive uses the already dedicated witness PostgreSQL pool; no fifth database endpoint or pool is introduced.
- Added `archiveExpiredRootTransitionWitnessChallenges()` as an internal service method. It is caller-driven and requires the independently protected archive generation/hash plus an explicit cutoff and optional bounded batch size.
- Before archive access, the method verifies the complete root-transition chain against the configured external root-transition high-water pin, then reads and verifies the complete persisted witness checkpoint history against the configured witness generation/hash.
- The witness terminal root-transition pin may not be ahead of the independently verified root chain; equal generations must have the exact same hash. The archive store then verifies the complete existing archive history and every archived item/source-row binding against the caller-supplied external archive generation/hash before appending.
- Archive writes remain bounded to 1–500 entries. Invalid archive anchors, malformed/future cutoffs, invalid batch sizes, root-chain mismatch and witness-head mismatch fail closed before archive append. The adapter's transactional compare-and-swap remains the final concurrency guard.
- Added runtime tests for successful no-op path, archive high-water forwarding, mismatched witness head rejection, malformed external archive pins, invalid cutoff/batch limits, and disabled-runtime refusal.

## Verification in Box

- Focused runtime/protocol tests: 19 passed (12 runtime-module tests plus 7 archive-protocol tests).
- Full API suite: 89 files passed / 7 skipped (679 tests passed / 30 skipped).
- API lint: zero warnings/errors across 255 files; Web lint; API and Web production builds; CSP hash verification; service-worker cache verification; and `git diff --check` passed.
- The 10 PostgreSQL witness-store integration tests remain CI-only because this Box has no PostgreSQL/Docker service. GitHub Actions CI #51941254400 passed all 40 steps; all 10 witness-store PostgreSQL integration tests passed against the isolated PostgreSQL 17 service. CI full API suite: 92 files passed / 4 skipped (697 passed / 12 skipped).

## Operational boundaries

- Runtime remains disabled by default. No HTTP/gRPC endpoint, scheduler, background job, automatic archive execution or automatic external high-water advancement was added.
- The caller must retrieve and protect the archive terminal generation/hash independently, outside the witness database, and supply it on every call. The method never treats the database's own head as its independent anchor.
- The archive remains in the same dedicated witness database. This is not off-site/WORM storage or a separate administrative failure domain.
- Source challenge rows are retained. No deletion, cleanup, partitioning, compaction, live database migration, production role grant, production DB operation or deployment occurred.
