# Stage 220 — Recovery Witness Lifecycle & Key Governance

## Scope

Added a pure, fail-closed evaluator for quorum-approved lifecycle events affecting the recovery witness registry. Supported transitions are `REGISTER`, `SUSPEND`, `REINSTATE`, `ROTATE_KEY`, and irreversible `REVOKE`.

## Integrity and authorization

- Each event is authority-scoped, UUID-identified, strictly generation-contiguous, parent-hash linked, time-ordered, and hashed with a domain-separated canonical representation.
- Each event requires a configurable approval quorum of at least two active Ed25519 governance signers. Signer key IDs must be in the authority allowlist; duplicate signer identities and duplicate public keys are rejected.
- Approvals sign the canonical event payload. The event hash binds the sorted approval identities and signatures.
- Key rotation binds the fingerprint of the previous key, requires a distinct new key ID and Ed25519 public key, and rejects duplicate key IDs or fingerprints across the resulting registry.
- Registration is restricted to authority-allowlisted witness IDs. Suspension removes a witness from active use; reinstatement is allowed only from suspension and before expiry. Revocation is terminal and cannot be reversed.
- Events cannot be future-dated, regress behind the registry evaluation timestamp, skip generations, fork the event chain, or reuse event IDs.

## Output and safety boundary

The evaluator returns a proposed registry projection and verified chain head only. It does not persist events, mutate the caller's registry, contact witnesses, distribute keys, revoke credentials in external systems, or change authority allowlists. Automatic mutation, replay, deletion, and release remain disabled.

This stage does not add a PostgreSQL lifecycle-event ledger, durable signer-key registry, KMS/HSM integration, key ceremony, runtime endpoint, migration, or deployment. The trusted signer set and event history remain caller-supplied; organizational independence and secure key custody require external controls.

## Verification

- Focused Stage 220 suite: 11 passed.
- Full API suite: 71 files passed, 3 skipped; 514 tests passed, 11 skipped.
- API lint: zero warnings/errors across 213 files.
- Nest API build and `git diff --check` passed.