# Stage 227 — Offline-Root-Signed Governance Signer Trust Bundle

## Delivered

- Added `verifyRecoveryGovernanceSignerBundle()`, a pure fail-closed verifier for an authority-scoped governance signer roster signed by a separately pinned Ed25519 offline root.
- The signed canonical payload binds the authority, monotonically anchored bundle epoch, previous bundle hash, issuance and expiry, root key ID, signer identities, public keys, status and validity intervals.
- Verification requires the caller's independently protected expected epoch and parent hash. A valid signature alone is not accepted as proof that the bundle is the newest authorized bundle.
- Enforces a maximum 24-hour bundle lifetime, bounded clock skew, two or more active signers, authority allowlisting, unique signer IDs and public-key fingerprints, Ed25519 key types, and valid active/retired/revoked intervals.
- Returns current active signers separately from historical retired/revoked keys. It does not silently promote historical keys to current approvers.
- All decisions explicitly keep automatic mutation, replay, deletion and release disabled.

## Tests

- Focused Stage 227 suite: 7 passed.
- Coverage includes valid root-signed roster, payload tampering, root pin mismatch, epoch rollback, parent hash mismatch, expiry and excessive lifetime, duplicate IDs/keys, unauthorized signers, malformed validity intervals, insufficient active quorum and future issuance.

## Trust and operational boundaries

- The offline root public key must be pinned out-of-band; its private key must remain offline or in a separately administered HSM. This code does not generate, store, rotate or distribute that root key.
- The expected epoch and previous bundle hash must come from an independently protected monotonic source. Supplying both from the same rollbackable database defeats rollback detection.
- This stage provides a signed trust-bundle verification primitive. It does not yet replace the caller-supplied signer configuration in the Stage 226 PostgreSQL reader/writer, and it does not automatically synchronize or persist bundles.
- Historical signer output is deliberately separate. Stage 226's existing evaluator currently accepts one active signer set for its full event history; a subsequent compatibility stage must bind per-event signer-roster epochs or signed historical trust proofs before retired keys can safely verify old governance approvals without authorizing new ones.
- No KMS/HSM integration, external root ceremony, durable epoch store, database migration, production role grant, API/worker runtime wiring, live database operation or deployment was performed.
