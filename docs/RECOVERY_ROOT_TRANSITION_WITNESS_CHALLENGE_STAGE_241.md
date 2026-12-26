# Stage 241 — Single-Use Root-Transition Witness Challenges

## Delivered

- Added `0007_single_use_root_transition_witness_challenges.sql` to the separately administered witness database. The challenge ledger binds authority, next witness generation, previous witness checkpoint hash, root-transition generation/hash, a 256-bit random nonce, issue/expiry timestamps and eventual checkpoint consumption.
- Challenge issue is serialized and rechecks the persisted witness head using the same authority-scoped advisory lock as checkpoint appends. It rejects stale witness heads, root-transition rollback, same-generation hash substitution, invalid nonces and lifetimes over five minutes.
- The SQL ledger permits only one transition from unconsumed to consumed; binding fields are immutable, and UPDATE/DELETE/TRUNCATE outside the exact consume transition are rejected. Public table/function privileges are revoked.
- Added `issueRootTransitionWitnessChallenge()` to the opt-in runtime service. It first verifies the complete root-transition chain against its independent configured terminal pin and verifies the persisted witness history against its independent configured generation/hash. It then issues a cryptographically random 256-bit challenge with a two-minute lifetime.
- Witness checkpoint append requires the challenge row to match all authority, witness-generation, predecessor, root-transition and nonce fields, and the signed checkpoint issue/expiry timestamps must exactly match the persisted challenge window. Consumption and checkpoint persistence occur in one transaction. A failed signature/quorum or append rolls the challenge consumption back.
- Exact persisted checkpoint retries continue to return `IDEMPOTENT_REPLAY` even after challenge expiry; the consumed challenge cannot authorize a different checkpoint.
- Witness checkpoints may advance to a later verified root-transition generation, but cannot move the root generation backwards or change the root hash without advancing generation.

## Verification

- Full API suite: 88 files passed / 7 skipped (668 tests passed / 26 skipped). The six PostgreSQL-backed witness-store integration tests are CI-only and skipped locally because Box has no PostgreSQL/Docker service.
- API lint: zero warnings/errors across 252 files; Web lint; API and Web production builds; CSP hash verification; service-worker cache verification; and `git diff --check` passed.
- GitHub Actions CI #51935236209 passed all 40 steps. The PostgreSQL 17 witness-store integration suite applied migrations 0006 and 0007 and passed all six Stage 241 integration tests. CI full API suite: 91 files passed / 4 skipped (682 tests passed / 12 skipped).

## Operational boundaries

- This is a persisted challenge lifecycle inside the existing dedicated witness store, not a public challenge API or independent witness service. Witness signatures are still produced by externally operated systems; KarbanCo does not load witness private keys.
- No automatic update of independently protected witness/root-transition high-water configuration, HTTP/gRPC/mTLS transport, scheduler, monitoring, expiry cleanup/compaction, production migration, production DB operation, role grant or deployment was performed.
- Runtime remains disabled by default. Before any future enablement, migration 0007 and deliberately scoped database privileges must be installed on the dedicated witness database; the external witness services, trusted roster and high-water custody remain separate prerequisites.
