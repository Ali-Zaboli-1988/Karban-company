# Stage 244 — Quorum-Signed External Witness Challenge Archive Attestation

## Delivered

- Added a transport- and persistence-agnostic Ed25519 quorum-attestation protocol for a specific Stage 242 archive batch.
- The signed canonical statement binds authority, exact next archive generation and parent hash, archive terminal hash, exact independent witness checkpoint generation/hash, exact root-transition generation/hash, a 256-bit challenge nonce and issue/expiry timestamps.
- The verifier requires an out-of-band trusted witness roster with unique identities, authority/key pins, active status and key-validity intervals. It enforces distinct Ed25519 signatures, configurable quorum, a maximum 32-member roster/signature set, a maximum five-minute attestation TTL and 30-second future clock-skew allowance.
- Domain-separated signing and attestation hashing prevent cross-protocol signature reuse. Canonical signature ordering makes the attestation hash independent of JSON object-property order.
- Exact archive, witness and root-transition pins are supplied independently by the verifier caller. The archive attestation does not infer its expected head from the archive database, witness database or signed payload itself.
- Rejected results return no trusted archive hash or attestation hash. Automatic mutation, replay, source deletion and compaction are always false.
- Added 13 focused tests for valid quorum, property-order invariance, archive parent/generation/hash substitution, witness/root pin mismatch, challenge substitution, stale/future/overlong time windows, insufficient quorum, duplicate identities, untrusted/inactive/expired keys, malformed signatures, oversized roster, invalid quorum and hash tampering.

## GitHub Actions CI

- CI run #51943743340 passed all 40 steps, including API/Web lint and production builds, Docker builds and runtime smoke checks. The Stage 244 test file passed all 13 tests.
- CI API suite: 93 files passed / 4 skipped (710 tests passed / 12 skipped). The four skipped files are PostgreSQL integration suites not required by this pure-protocol stage.

## Operational boundaries

- This is a pure signing/verifier protocol only. It does not persist attestations, advance any external high-water, issue challenges, schedule archive work, or connect to runtime/database code.
- The caller must independently verify the Stage 242 archive bundle and obtain the archive, witness and root-transition terminal pins from protected sources before asking witnesses to sign and before accepting this attestation.
- The trusted roster and quorum policy remain out-of-band inputs. Witness private-key custody, KMS/HSM, mTLS transport, operator workflow, durable independent archive checkpoint storage, off-site/WORM backup, monitoring, restore and failover are not implemented.
- No migration, production DB operation, role grant, runtime enablement, automatic cleanup/compaction or deployment occurred. Runtime remains disabled by default.
