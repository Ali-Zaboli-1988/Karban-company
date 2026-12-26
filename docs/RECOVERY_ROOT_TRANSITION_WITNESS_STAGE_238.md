# Stage 238 — Independent Root-Transition High-Water Witness Protocol

## Scope

Stage 238 defines a standalone, quorum-signed witness checkpoint protocol for independently attesting the terminal head of the Recovery Governance root-transition chain. It does not pretend that a separately operated witness service or its storage has been deployed. The verifier is deliberately transport- and persistence-agnostic so an independently administered witness service can be integrated without giving it access to the root-transition database.

## Checkpoint contract

A checkpoint binds:

- Authority ID.
- Strictly next witness checkpoint generation and previous checkpoint hash.
- Root-transition generation and exact transition-chain terminal hash.
- A 256-bit caller challenge nonce.
- Issuance and expiry timestamps.
- A sorted set of independent witness attestations and a checkpoint hash binding the body and signatures.

Each witness signs the same domain-separated canonical statement using its own Ed25519 key. The verifier accepts only distinct witness identities from an out-of-band trusted roster, matching authority/key IDs, active status, key validity intervals and valid signatures. The configured quorum must be met; at most 32 witnesses are accepted. Checkpoints have a maximum five-minute lifetime and a 30-second future clock-skew allowance.

The caller supplies the independently protected expected witness generation/parent hash, expected root-transition generation/hash, challenge nonce, trusted witness roster and quorum threshold. The verifier requires an exact next generation and parent, exact root head, exact nonce, fresh time window and a matching checkpoint hash. It does not infer a high-water value from the root-transition database or advance any external witness state.

## Security properties

- Prevents a stale or forked witness checkpoint from satisfying a newer externally pinned witness generation.
- Binds witness attestation to one exact root-transition terminal generation/hash and one request challenge.
- Prevents one witness identity from counting more than once, even if repeated with multiple signatures.
- Rejects untrusted, inactive, wrong-authority, wrong-key, expired-key and non-Ed25519 witness attestations.
- Uses separate signing and checkpoint-hash domains and canonical timestamp serialization.
- Returns no trusted checkpoint hash on rejection. Automatic mutation, replay, deletion and release are always false.

## Operational boundary

The trusted witness roster, quorum threshold, expected witness high-water generation/hash and challenge nonce must be provisioned or obtained from sources independent of both the root-transition database and the application runtime's replaceable state. Witness private keys must be held by separately administered systems; do not place all witness private keys in the KarbanCo API process or one shared database. Each witness service must durably enforce its own monotonic checkpoint generation and parent hash before signing. A client must verify the returned quorum before accepting a root-transition head.

This stage adds only the protocol signer helper and pure verifier. It does not add network transport, HTTP endpoints, witness database schema, a witness operator service, key provisioning, KMS/HSM, distributed consensus, monitoring, failover, runtime wiring or production configuration. Until separately administered witness services and their durable monotonic state exist, the protocol is not an operational independent witness service and must not be used as a production anti-rollback control.

## Verification

- Focused Stage 238 suite: 15 passed.
- Full API suite: 88 files passed / 6 skipped (664 tests passed / 20 skipped); API lint: zero warnings/errors across 250 files; Web lint, API/Web production builds and diff check passed. PostgreSQL integration suites remain skipped locally because this Box has no PostgreSQL/Docker test services.
- No live database, production runtime, external witness service or key material was accessed or modified.