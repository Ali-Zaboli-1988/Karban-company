# Stage 201 — In-Memory Deletion Approval Replay Reservation

## Scope

Stage 201 adds a single-process, in-memory reservation store for approval evidence already verified by Stage 200. It is an isolated contract/test adapter, not a durable or production replay-protection mechanism.

## Reservation rules

- The store accepts only a `verified` Stage 200 decision whose threshold is met and whose safety flags remain false.
- The supplied approval payload is re-hashed with the Stage 200 canonical hash function; the decision hash must match the payload exactly.
- A request ID + nonce pair can be reserved only once.
- An approval hash can be reserved only once, even if a caller changes the nonce.
- Identical retries, nonce conflicts, hash reuse, invalid inputs, and capacity exhaustion fail closed.
- Reservations do not expire and the store exposes no release/delete/reset operation.
- The reservation operation has no `await` point; the two in-memory map insertions are atomic relative to other calls in the same Node.js process.
- The store has a configurable hard capacity and refuses new reservations when full rather than evicting old replay evidence.

## Security boundary and limitations

The store is process-local. Restarting the process loses its map and allows the same evidence to be reserved again in a new instance. Multiple API/worker replicas do not share state. It is therefore not suitable as the production replay boundary and is not connected to any API, worker, database, deletion workflow, or external authority.

Durable request/nonce tombstones and cross-replica uniqueness are deferred to Stage 202. Ambiguous durable commit acknowledgement and reconciliation are deferred to Stage 203.

## Verification

Stage 201 tests cover verified-evidence binding, invalid inputs, identical replay, nonce/hash reuse, independent reservations, eight concurrent identical claims, capacity exhaustion, non-expiry, and process restart limitations.

## Verification Evidence

- Exact Stage 201 GitHub worktree verification: focused reservation suite 9/9 passed; full API suite 54 files passed, 375 tests passed and 1 skipped; lint 0 warnings/errors; Nest build and `git diff --check` passed.
