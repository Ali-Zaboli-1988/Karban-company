# Stage 200 — Independent Deletion Approval Verifier

## Delivered

- Added a deterministic, domain-separated canonical approval payload and SHA-256 approval hash.
- Added Ed25519 verification for an approval threshold of at least two distinct approvers.
- Each signature binds the complete request snapshot and the signer's user ID, authority ID, role and key ID.
- Enforced distinct users, distinct authorities and distinct permitted governance roles; trusted signer records must be active and match the submitted authority and role.
- Required a valid deletion request/subject identity, positive request version, SHA-256 request digest, recognized hold code and `on_hold` request status.
- Added tests for valid threshold verification, threshold boundaries, separation of duties, trusted-key mismatches, signature tampering, malformed input and disabled side effects.

## Security boundary and limitations

- Trusted public keys and signer authorization records are supplied by the caller. This module does not provide key management, key rotation/revocation history, KMS/HSM, a trusted role directory, persistence or a runtime API/worker integration.
- The verifier proves only that the supplied approval evidence matches the supplied trusted-key map and canonical request snapshot. It does not establish external archival provenance or independently prove that the request snapshot is current.
- A `verified` result is evidence only. It never authorizes hold release, deletion, replay or automatic mutation.
- Replay reservation and durable nonce/tombstone handling are deferred to Stage 201+.
- No database migration, live database operation, deployment or production deletion workflow was performed.
