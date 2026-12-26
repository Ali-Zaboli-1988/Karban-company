# Stage 240 — Recovery Root-Transition Witness Runtime Integration

## Delivered

- Connected the Stage 239 durable witness checkpoint PostgreSQL adapter to the opt-in Recovery Governance Nest runtime as a fourth independently configured PostgreSQL endpoint.
- Runtime configuration now requires the witness database URL, independently protected witness generation/head hash, and an out-of-band trusted witness public-key roster. The witness store endpoint must be distinct by PostgreSQL host/port from roster history, anchor trust and root-transition history. Production URLs require certificate-verifying TLS and reject loopback endpoints.
- The configured witness roster is bounded to 32 entries and validated at startup: authority allowlist membership, matching authority ID, unique witness IDs/key IDs/public keys, valid Ed25519 public keys, valid key intervals and enough currently active/valid keys to satisfy the authority quorum.
- Added explicit caller-driven `appendRootTransitionWitnessCheckpoint()`. It requires exact agreement with the independently configured witness and root-transition high-water pins, verifies the complete root-transition chain against its external terminal pin before contacting the witness store, and then delegates checkpoint/challenge/quorum/hash/time/CAS validation to the Stage 239 adapter using the configured trusted roster and authority quorum.
- The runtime does not accept a caller-supplied replacement trusted roster, does not own witness private keys, does not create witness signatures or challenges, and does not advance external high-water configuration. After an accepted checkpoint, the external witness generation/hash must be updated through its independent control process and the runtime restarted before a subsequent generation is accepted.
- Added a fourth pool with application name `karban-governance-root-transition-witness-store`; shutdown closes all four pools. When runtime is unset or `false`, no recovery database pools are created.

## Verification

- Focused runtime configuration/module tests: 14 passed.
- Stage 238 witness protocol regression: 16 passed.
- Full API suite: 88 files passed / 7 skipped (667 tests passed / 23 skipped).
- API lint: zero warnings/errors across 252 files; Web lint, API/Web production builds, CSP hash verification, service-worker cache verification and `git diff --check` passed. PostgreSQL-dependent integration suites are skipped locally because this Box has no PostgreSQL/Docker service; CI will run them.

## Operational boundaries

- This is opt-in runtime wiring for persisting externally signed witness checkpoints, not a separately administered witness service. No witness private keys are loaded into KarbanCo; independently operated witness systems must sign the challenge-bound checkpoint and retain their own durable monotonic state.
- No HTTP/gRPC or mTLS witness transport, challenge-issuance service, background worker, scheduler, monitoring, backup/failover or distributed consensus is added.
- Witness roster, witness high-water generation/hash, root-transition high-water generation/hash and per-request challenge nonce remain out-of-band inputs/configuration. The runtime never derives an independent high-water anchor from either database.
- Runtime remains disabled by default. No migration was applied, no production database or credentials were accessed, no role grants were made, and no deployment or production operation occurred.
