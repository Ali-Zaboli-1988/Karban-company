# Stage 217 — Recovery Archive Integrity & Provenance

## Delivered

- Added a versioned, authority-scoped recovery archive manifest with a canonical domain-separated SHA-256 digest and Ed25519 signature.
- Binds archive identity, producer, creation time, payload byte count/hash, checkpoint count, generation range, chain-head hash, provenance history and archive signer key ID.
- Defines a bounded provenance history (maximum 64 records), requiring contiguous provenance generations, authority consistency, unique archive IDs, exact parent-provenance hash links and a configurable minimum provenance generation.
- Verifies the payload byte count and SHA-256 digest, then requires the payload bytes to equal the canonical serialized checkpoint payload supplied for chain verification. This prevents a valid manifest from being paired with a different checkpoint list.
- Reuses Stage 216 to verify checkpoint signatures, independent observations, chain continuity and exact High-Water anchor agreement.
- Rejects unexpected archive IDs, malformed manifests, oversized payloads (over 512 MiB), provenance tampering, untrusted archive signers, invalid signatures and checkpoint-chain mismatch.
- All decisions explicitly keep automatic mutation, replay, deletion and release disabled.

## Verification

- Focused Stage 217 suite: 6 passed.
- Full API suite: 68 files passed and 2 skipped; 488 tests passed and 8 skipped.
- API lint: 0 warnings and 0 errors across 206 files. Nest API build and `git diff --check` passed.

## Operational boundary

- This is a deterministic verifier and manifest-signing primitive, not a deployed archive repository. Payload, provenance history, trusted archive signer map, checkpoint chain and High-Water anchor are caller-supplied.
- The provenance chain proves only the supplied hash linkage; it does not establish trusted custody, external timestamps, independent organizational control, WORM/immutable retention, or completeness of records omitted before the first supplied provenance entry.
- No storage adapter, archive ingestion API, KMS/HSM, signer registry, live database, migration, runtime wiring, scheduled verification, repair or production deployment was implemented.