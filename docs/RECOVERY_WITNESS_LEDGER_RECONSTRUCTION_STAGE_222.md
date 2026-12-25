# Stage 222 — Witness Ledger Recovery & Historical Registry Reconstruction

## Delivered

- Added a deterministic, read-only reconstruction verifier starting from a caller-supplied trusted genesis Registry snapshot and its domain-separated SHA-256 digest.
- Validates every persisted row against its event payload, authority, generation, action, witness ID, timestamp, predecessor hash and recomputed event hash.
- Requires a complete bounded chain beginning at generation 1 and the all-zero genesis parent; duplicate event IDs, generations or hashes, gaps, reordered events, malformed payloads, row/payload substitutions and forks fail closed.
- Replays the entire chain through the Stage 220 governance verifier, revalidating Ed25519 approvals, quorum, transition legality, timestamps, allowlists and key uniqueness before returning a reconstructed Registry projection.
- Compares the terminal generation, event ID and hash against a caller-supplied independent head anchor. Distinguishes missing, behind, ahead, mismatched hash and mismatched event identity.
- Added a read-only PostgreSQL loader using one `REPEATABLE READ READ ONLY` transaction, bounded to 257 rows so over-limit histories are detected rather than silently truncated. It compares the database head projection with the independent anchor before reconstruction.
- Produces a domain-separated deterministic audit event ID and record hash for each reconstruction result. Mutation, replay, deletion and release remain disabled.

## Verification and limitations

The genesis Registry snapshot and its expected hash, governance signer trust set, current time and independent anchor are caller-supplied. The verifier proves consistency relative to those inputs; it cannot establish their external custody, organizational independence or authenticity by itself. The current verifier deliberately bounds a single reconstruction to 256 events because the Stage 220 governance verifier has the same bounded event limit; longer histories require a separately designed authenticated checkpoint/segment protocol. The PostgreSQL loader is read-only and is not runtime-wired. No live database, migration, role grant, write, deployment, external witness, KMS/HSM or immutable archive operation is performed.

## Tests

- Focused reconstruction suite: 14 passed.
- Full API suite, lint and Nest build are recorded in `docs/PROJECT_STATUS.md` after verification.

## Verification results

- Focused reconstruction suite: 14 passed.
- Full API suite: 73 files passed, 4 skipped; 535 tests passed, 13 skipped.
- API lint: zero warnings/errors across 218 files.
- Nest API build and `git diff --check` passed.
- No PostgreSQL endpoint was configured; the PostgreSQL read loader was type-checked/built but not exercised against a live database.