# Deletion Governance Preflight — Stage 196

## Scope

This stage adds a pure, deterministic, fail-closed preflight decision contract. It evaluates whether subject identity and legal-hold, open-case, ownership, and retention checks have completed and whether any blocking condition was observed.

## Safety invariant

**Every request remains `on_hold`.** Even a fully checked request with no detected blocker is not eligible for deletion because this stage does not implement an independent release authority. The decision always sets `automaticMutationAllowed`, `replayAllowed`, and `deletionAllowed` to `false`.

Incomplete evidence is treated as a blocker. The returned hold code prioritizes legal review, open-case review, ownership conflict, retention review, and finally manual review. All observed reason codes are retained in the decision for audit/reporting by a future caller.

## Explicit limitations

- This is a pure policy contract; it does not query PostgreSQL or external legal/retention systems.
- It is not wired to an admin endpoint, worker, or deletion executor.
- It does not release holds, mutate account/company data, purge records, delete objects, or replay operations.
- A clean result is not proof that historical or external obligations are absent.
- No live database, legal hold provider, storage provider, or production environment was accessed.

## Verification

Focused unit tests cover clear-but-held requests, incomplete evidence, active legal holds, missing subject identity, and the invariant that mutation/replay/deletion are never authorized.
