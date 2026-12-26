# Stage 234 — Cross-Signed Recovery Governance Root-Key Rotation

## Delivered

- Added a pure, authority-scoped Ed25519 root-key transition certificate. It binds a strictly contiguous generation, predecessor transition hash, old/new key IDs, DER/SPKI SHA-256 fingerprints, new public key, issuance time, cut-over (`notBefore`) and expiry.
- Requires both an old-root cross-signature and a new-root proof-of-possession signature over the complete canonical transition payload using separate domain-separated signing contexts. The verifier pins the currently trusted old root and requires the exact next generation and externally supplied predecessor hash.
- Rejects unchained replacement, generation gaps, replay/rollback, stale parents/forks, key-ID or fingerprint substitution, non-Ed25519 keys, invalid signatures and malformed/expired time windows.
- On successful verification, returns the new root pin and marks the previous root retired for new operations at the cut-over time. The previous root's `validUntil` is retained as historical-verification metadata so artifacts created before cut-over can be evaluated under their historical trust interval.
- Transition hashes include the canonical payload and both signatures. All automatic mutation, replay, deletion and release permissions remain explicitly disabled.

## Security boundary and outstanding work

- This is a verification primitive only. It does not persist or advance the trusted generation/hash, and does not provide a root-of-roots or emergency compromise recovery mechanism. The expected generation and predecessor hash must be supplied by an independently protected high-water source; otherwise a caller could accept a replayed or forked chain by resetting its input.
- Historical verification must use a separately retained, authenticated transition chain and evaluate the signing artifact's timestamp against each root's validity interval. The returned retirement metadata alone is not a durable history store.
- No runtime configuration/rotation endpoint, scheduler, database migration, production DB operation, role grant, KMS/HSM integration, private-key custody or deployment is added. Existing runtime remains disabled by default.

## Verification

- Focused Stage 234 suite: 7 tests passed.
- API lint: 0 warnings and 0 errors across 245 files.
- Full API suite, repository lint/build and final CI are to be recorded after execution.