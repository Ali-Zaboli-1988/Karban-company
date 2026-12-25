# Controlled Deletion Hold Review — Stage 197

## Scope

Stage 197 introduces a controlled review-event contract and an append-only PostgreSQL ledger for deletion holds. The only supported actions are `confirm_hold` and `escalate`. Both preserve the deletion request in `on_hold`.

## Persistence guarantees

- Each event references an existing deletion request and reviewer account with `ON DELETE RESTRICT`.
- Action and hold-code values are constrained; rationale and evidence reference are required and bounded.
- A database trigger rejects `UPDATE` and `DELETE` against review records.
- Request/time and reviewer/time indexes support audit retrieval.

## Safety invariants

The review contract never authorizes hold release, deletion, replay, or automatic mutation. It does not update `deletion_requests`, change account state, or invoke a deletion executor. The reviewer identity is recorded, but authorization/role verification and independent attestation are deliberately deferred to later stages.

## Limitations and operational status

- This is a schema and pure validation contract; it is not wired to an API endpoint or worker.
- The migration is authored but has **not** been applied to any database.
- Tests are unit-level; append-only trigger behavior has not been exercised against a live PostgreSQL instance.
- No production or staging environment was accessed.
