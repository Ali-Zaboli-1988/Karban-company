# Stage 235 — Historical Recovery Governance Root-Key Transition Chain

## Scope

Stage 235 adds a bounded, read-only verifier for the complete historical chain of Stage 234 cross-signed recovery governance root-key transitions. It verifies each certificate in order against the root established by the preceding certificate and against an independently supplied terminal generation/hash.

## Verification properties

- Starts from an explicitly pinned initial Ed25519 root and an externally supplied initial generation/transition hash.
- Requires contiguous generations and exact predecessor hashes; each transition is verified by the preceding root's cross-signature and the replacement root's proof of possession.
- Reuses the Stage 234 canonicalization, authority binding, key-ID/fingerprint checks, signature checks and transition-window rules.
- Verifies each historical certificate at its own `notBefore` cut-over instant. This permits an expired certificate to remain historical chain evidence without treating it as currently usable for new operations.
- Rejects cut-overs later than the evaluation time, malformed initial anchors, wrong terminal anchors, gaps, forks, reordering, tampering and histories longer than 256 transitions.
- Returns ordered root validity intervals. Each retired root's interval ends at the next root's cut-over; the terminal root has no end until a later verified transition is appended.
- If the caller supplies an empty chain, the initial root is accepted as terminal only when the initial generation/hash exactly match the independently supplied terminal generation/hash.
- All automatic mutation, replay, deletion and release flags remain false. Rejected histories expose no trusted terminal root or intervals.

## Explicit limitations

This is a pure verifier, not a durable root-transition archive or high-water service. The initial and terminal generation/hash values must be protected independently of the replaceable root and any history store. The caller remains responsible for persisting and retrieving the complete ordered chain, selecting the correct root interval for a historical artifact's issuance time, and ensuring the terminal anchor is current. No database migration, PostgreSQL operation, role grant, runtime endpoint, scheduler, KMS/HSM, key custody, production deployment or automatic root advancement is included. Runtime remains disabled by default.

## Verification

- Stage 234 transition tests plus Stage 235 history tests: 13 passed.
- Full API suite: 87 files passed, 5 skipped; 645 tests passed, 16 skipped.
- API lint: zero warnings/errors across 246 files; Web lint passed.
- Nest API and Next.js production builds passed; `git diff --check` passed.
- PostgreSQL-dependent suites were skipped where CI-only database services were unavailable locally; no live database operation was performed.