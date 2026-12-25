# Stage 223 — Witness Ledger Segmented Checkpoints & Long-History Verification

## Delivered

- Added bounded segment checkpoints. Each segment contains 1–256 lifecycle events and a signed Ed25519 checkpoint binding authority, sequential segment index, generation interval, event count, first/last event IDs, parent event hash, canonical segment hash, start/end Registry snapshot hashes, previous checkpoint hash, timestamp and signer key ID.
- Added deterministic canonical Registry snapshot hashing using the same domain-separated genesis snapshot contract as Stage 222.
- Added a read-only segmented verifier. It validates the genesis digest, every event row/payload binding and event hash, contiguous global generations, event parent links, segment content hash, Registry boundary continuity, governance quorum and event signatures, checkpoint signer trust and Ed25519 signature, checkpoint hash chain, monotonic checkpoint timestamps, and unique checkpoint IDs.
- Replays each segment independently through Stage 220 governance evaluation. The 256-event limit remains per segment; total history is no longer limited to 256 events.
- Requires an independent terminal head anchor (authority, segment count, generation, event hash, checkpoint hash and checkpoint ID). This detects missing trailing segments/rollback as well as internal omissions, forks and extra history.
- Checkpoint signing key must be trusted/authorized and cryptographically distinct from the event approval signers for that segment.
- Emits deterministic domain-separated audit event ID and record hash. Automatic mutation, replay, deletion and release remain disabled.

## Verification and limitations

The genesis Registry snapshot/digest, trusted governance and checkpoint signer keys, and independent terminal anchor are caller-supplied. A valid prefix cannot prove completeness without a separately trusted terminal anchor. This stage does not establish external signer custody or organizational independence, and does not provide a durable checkpoint archive, KMS/HSM, witness network, database adapter, runtime wiring, migration, deployment or automatic repair. Segment checkpoints are verification artifacts; persistence and independent anchor distribution remain external responsibilities.

## Tests

- Focused segmented-checkpoint suite: 15 passed, including a 257-event history split into two segments, omitted-tail detection, broken checkpoint chain, Registry boundary substitution, invalid/untrusted signer, tampered event data, duplicate checkpoint IDs, and anchor mismatch.
- Full API suite, lint and Nest build are recorded in `docs/PROJECT_STATUS.md` after verification.

## Verification results

- Focused segmented-checkpoint suite: 15 passed.
- Full API suite: 74 files passed, 4 skipped; 550 tests passed, 13 skipped.
- API lint: zero warnings/errors across 220 files.
- Nest API build and `git diff --check` passed.