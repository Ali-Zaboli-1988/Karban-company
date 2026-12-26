# Stage 229 — Event-Bound Governance Roster Epochs and Historical Verification

## Delivered

- Introduced Anchor Trust event version 2. Each v2 event cryptographically binds `governanceBundleEpoch` and `governanceBundleHash` into its canonical approval-signing payload and event hash. Version 1 canonical bytes remain unchanged for compatibility with existing persisted history.
- Added `verifyRecoveryAnchorTrustRosterHistory()`: verifies a contiguous sequence of offline-root-signed roster bundles from genesis through an externally anchored terminal epoch/hash. Historical bundle verification checks the root signature and signer validity as of bundle issuance, rather than incorrectly requiring expired historical bundles to be current.
- Added `evaluateRecoveryAnchorTrustRegistryWithRosterHistory()`: each v2 event is verified only against the exact root-signed roster epoch/hash it names. Each approval key must have been valid at the event timestamp and the event must fall inside that roster bundle's issuance/expiry window. Legacy v1 events are rejected by this strict historical-roster entry point.
- Extended the core registry evaluator and PostgreSQL reader/writer contracts with an event-specific signer resolver. V2 events fail closed if no verified resolver is supplied; v1 retains the prior caller-supplied signer behavior.
- Added Anchor Store migration `0003_event_bound_governance_roster.sql`. It adds persisted roster epoch/hash columns, binds them to the immutable JSON payload with a check constraint and BEFORE INSERT trigger, while preserving existing v1 rows. The existing append function continues to work; the trigger derives the new columns from the payload.
- Reader row/payload validation now checks the dedicated roster columns against the event payload. Writer append and ambiguous-COMMIT reconciliation propagate the event-specific resolver.

## Tests

- Focused Stage 229 suite: 5 passed.
- Focused Stage 226 registry regression suite: 18 passed.
- Additional Stage 228 bridge suite: 5 passed.
- Tests cover historical expired roster proof, retired key valid at event time, exact epoch/hash binding, roster gaps/forks, terminal rollback, legacy v1 rejection and signer validity windows.

## Operational boundaries

- The terminal roster epoch/hash must be anchored outside the same rollbackable Anchor Store database. The code cannot independently protect an anchor supplied by the caller.
- PostgreSQL reader/writer support for a per-event resolver is an adapter contract; callers must construct it from `verifyRecoveryAnchorTrustRosterHistory()` and supply the same independently anchored roster history. Runtime services are not yet wired to load this proof automatically.
- Migration 0003 has not been applied. No live PostgreSQL test endpoint/credentials, role grants, KMS/HSM, root key custody ceremony, deployment or production runtime change was performed.
- Existing v1 history is preserved but cannot be safely upgraded to event-bound historical trust without an independently verifiable roster proof for each legacy event. The strict Stage 229 entry point rejects v1 rather than guessing.
