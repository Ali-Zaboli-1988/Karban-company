# Stage 207 — External Anti-Rollback Recovery Checkpoint Verifier

## Delivered

- Added a pure Ed25519 recovery-checkpoint verifier using a domain-separated canonical JSON payload (`KARBANCO:RECOVERY-CHECKPOINT:V1`).
- The signed payload binds checkpoint ID, authority, monotonically assigned generation, parent hash, ledger hash, timestamp and key ID.
- Verification requires an active trusted signer whose authority matches the checkpoint and a separately supplied independent observation.
- The independent observation must have a valid observation ID/source, matching authority and generation, a valid timestamp, and an exact SHA-256 checkpoint hash match.
- Any invalid signature, untrusted signer, altered checkpoint, missing observation or mismatched observation fails closed.
- All outcomes explicitly prohibit automatic mutation, replay, deletion and hold release.

## Verification

- Focused Stage 207 tests: 7 passed.
- Full API suite: 58 files passed, 1 skipped; 406 tests passed, 6 skipped.
- API lint: 0 warnings and 0 errors across 185 files. Nest API build and `git diff --check` passed.

## Limitations

- The trusted signer map and independent observation are caller-supplied inputs. This module does not establish that the observation really came from an independently administered witness, nor does it persist or retrieve observations.
- No KMS/HSM, key lifecycle/revocation history, external immutable store, witness service, checkpoint exporter, database integration or runtime API/worker wiring was added.
- A single checkpoint verification does not establish continuity of an entire checkpoint chain; parent-chain continuity and independent high-water anchoring are subsequent controls.
- No live PostgreSQL, backup/restore, failover, replay, deletion, migration or deployment was performed.