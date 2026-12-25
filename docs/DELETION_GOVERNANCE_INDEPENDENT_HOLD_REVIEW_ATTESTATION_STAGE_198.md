# Independent Deletion Hold Review Attestation — Stage 198

## Scope

Stage 198 adds an Ed25519 verification contract and append-only persistence for independent attestations of Stage 197 hold-review records. The signed, domain-separated canonical payload binds the review ID, deletion request ID, original reviewer, review action, hold code, immutable review-record SHA-256 digest, attester identity/authority, and key ID.

## Verification rules

- The attester must be a different user from the original reviewer.
- The caller must provide an active trusted key assigned to the `independent_hold_reviewer` role.
- The trusted authority ID must match the signed payload.
- The signature must be a valid 64-byte Ed25519 signature over the versioned canonical payload.
- The verifier rejects malformed identifiers/digests, untrusted or inactive signers, role/authority mismatches, and invalid signatures.
- The database ledger is append-only, unique per review/attester, and rejects a mismatched deletion-request binding or self-attestation.

## Safety boundary

A valid attestation proves only that the supplied trusted key signed the supplied review digest. It does not establish that the key registry is independently governed, that the digest was correctly derived from a live persisted row, or that the review itself is substantively correct. It does not authorize hold release, deletion, replay, or automatic mutation.

## Operational limitations

- Trusted key distribution, rotation, revocation history, KMS/HSM custody, and reviewer authorization are caller responsibilities and are not wired to runtime services.
- The verifier is pure; persistence is not connected to an API endpoint or worker.
- Migration `0027` is authored but has not been applied to any database.
- Unit tests use generated in-process Ed25519 keys. No live PostgreSQL or external key service was used.
