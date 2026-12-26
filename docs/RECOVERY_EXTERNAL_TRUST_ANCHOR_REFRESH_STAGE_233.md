# Stage 233 — External Recovery Trust Anchor Refresh & Anti-Rollback Verification

## Delivered

- Added a versioned external trust-anchor envelope signed by a separately pinned Ed25519 publisher key. The envelope binds the authority, contiguous refresh generation, predecessor envelope hash, the offline-root-signed roster terminal anchor, the anchor-trust registry generation/head hash, and a bounded issue/expiry window.
- Added canonical domain-separated signing and hashing functions. The nested roster terminal anchor is independently verified against the pinned offline root; the outer envelope is verified against the separately pinned publisher key.
- Enforced exact next-generation progression, exact externally supplied predecessor hash, authority and key pinning, Ed25519 key type, 24-hour maximum validity, bounded clock skew, and consistent zero/nonzero registry-head semantics.
- The verifier returns a deterministic envelope hash and nested terminal-anchor hash. It never mutates either database, advances a head, retries a write, or authorizes deletion/release.
- Added seven focused tests covering valid refresh, generation gaps, stale parent, signature/payload tampering, expiry, nested-root signature failure, publisher pin/key failure, and hash binding.

## Verification

- Focused suite: 7 passed.
- Full API suite: 85 files passed / 5 skipped; 632 tests passed / 16 skipped.
- API lint: zero warnings/errors across 243 files.
- Nest API build and `git diff --check` passed.

## Security boundaries / not delivered

- The expected external generation and predecessor hash must still be obtained from an independently protected system; this verifier does not persist its own high-water state and cannot prevent rollback if its caller supplies a stale trusted head.
- The envelope is a verification primitive, not a live external anchor service. No HTTP endpoint, scheduler, secret-manager/KMS/HSM integration, durable publisher-key registry, automatic runtime refresh, or production key rotation is included.
- Publisher-key rotation and offline-root-key rotation require a separately reviewed cross-signing/retirement protocol and are not silently inferred from a new key identifier.
- No database migration, production database connection, role grant, or deployment was performed. Runtime remains disabled by default.
[exit status 0]