# Stage 228 — Signed Governance Bundle to Anchor Trust Registry Bridge

## Delivered

- Added `evaluateRecoveryAnchorTrustRegistryWithSignedBundle()` as the entry point joining the Stage 227 offline-root-signed governance signer bundle to the Stage 226 Anchor Trust Registry evaluator.
- The bridge verifies the authority, pinned offline root, signature, bundle epoch, parent hash, validity window and signer roster before evaluating any anchor trust events.
- Registry approval signatures are checked using only the currently ACTIVE keys from the verified signed bundle. Caller-supplied governance signer arrays are no longer needed at this bridge entry point.
- Rejects approvals by identities absent from the signed active roster.
- Explicitly rejects approvals by RETIRED/REVOKED identities while the persisted anchor-trust event schema lacks a signed signer-roster epoch. This is intentionally fail-closed: a key's historical validity cannot be inferred merely from its presence in the current bundle.
- Preserves the registry evaluator's immutable decision flags: automatic mutation, replay, deletion and release remain disabled.

## Tests

- Focused Stage 228 suite: 5 passed.
- Covers valid empty registry, valid event signed by current roster, historical retired-key rejection, tampered bundle rejection before evaluation and unknown approval identity rejection.

## Compatibility and trust boundaries

- This bridge is a pure evaluation entry point; it does not change the Stage 226 PostgreSQL reader/writer or replace their existing runtime configuration.
- The existing event format has no signed roster epoch or roster-bundle hash. Consequently, this stage cannot safely verify old approvals made by keys that are now retired. Such histories are rejected rather than silently trusting a caller-supplied historical key set.
- Next compatibility work must version anchor-trust events to bind the exact signed roster epoch/hash used for each event, and verify the complete signed roster history against an independent epoch/hash anchor. Historical signer verification must also enforce the signer's exact validity interval at event time.
- No database migration, production role grant, live database operation, KMS/HSM integration, runtime wiring or deployment was performed.
