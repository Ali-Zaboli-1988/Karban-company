# Stage 237 — Recovery Root Transition Runtime Integration

## Scope

Stage 237 connects the Stage 236 durable root-key transition history to the existing opt-in Recovery Governance Nest runtime. It adds a third, separately pooled PostgreSQL endpoint for the root-transition store and makes the verified terminal root the only root pin used by runtime roster-history and anchor-trust readers/writers.

## Runtime behavior

- `RECOVERY_GOVERNANCE_RUNTIME_ENABLED` remains strictly opt-in; unset or `false` creates no recovery-governance database pools. Any other flag value fails configuration.
- Enabled configuration now requires `RECOVERY_GOVERNANCE_ROOT_TRANSITION_DATABASE_URL`, `RECOVERY_GOVERNANCE_ROOT_TRANSITION_EXPECTED_GENERATION`, and `RECOVERY_GOVERNANCE_ROOT_TRANSITION_EXPECTED_HEAD_HASH`.
- Roster history, anchor trust and root-transition stores must use three distinct PostgreSQL server endpoints (host/port), not merely different database names on one server. Production URLs require certificate-verifying TLS and reject loopback hosts.
- The existing offline-root key ID/public key are treated as the genesis pin for the complete root-transition chain. The root-transition store is read in a repeatable-read, read-only snapshot and the complete signed chain is verified against the independently configured generation/hash before any runtime roster or trust operation proceeds.
- The verified terminal root ID/public key is then used to verify roster terminal anchors and signer history, including after a cross-signed root rotation. For generation zero, the configured roster terminal anchor is still verified at configuration parse time; after rotation, its signature is deferred until the persisted root chain has supplied the terminal root.
- `loadRootKeyTransitionHistory` is read-only. `appendRootKeyTransitions` is explicit caller-driven functionality only: it requires the expected previous generation/hash to match the configured independent high-water pin, and the complete signed chain plus new terminal generation/hash. It does not update the external high-water configuration. After a successful advance, a controlled configuration update and runtime restart are required before subsequent reads/writes trust the new terminal head.
- No HTTP controller, public route, background worker, scheduler, automatic key advancement or startup migration is added. Root transition persistence errors fail closed before roster/trust operations.
- All three pools are closed through the Nest application-shutdown lifecycle.

## Required deployment boundary

The root-transition endpoint must be separately administered from both roster-history and anchor-trust endpoints. Migration `database/recovery-anchor-store/migrations/0005_recovery_root_key_transition_history.sql` must be applied manually to that dedicated database before enabling the runtime. The runtime's database role needs only the read privileges required by the adapter and EXECUTE on `append_recovery_root_key_transition` if caller-driven appends are intentionally enabled; do not grant direct table mutation or broad schema ownership. The external root-transition generation/hash must be provisioned independently of the database and protected against rollback.

## Verification

- Focused runtime config/module and root-transition verifier suites passed: 25 passed; four PostgreSQL integration tests skipped locally because Box has no PostgreSQL/Docker service.
- Full API suite: 87 files passed / 6 skipped (649 passed / 20 skipped).
- API lint: zero warnings/errors across 248 files; Web lint and API/Web production builds passed; `git diff --check` passed.
- GitHub Actions will run the full CI suite after the Stage 237 commit is pushed.

## Limitations

- Runtime remains disabled by default and was not enabled in Box, CI or production.
- No root-transition migration was applied to any live database, no runtime database credentials/role grants were provisioned, and no production database, key custody, KMS/HSM, deployment or rotation was performed.
- The independently configured high-water pin must be updated out-of-band after an intentional transition; the runtime never advances it automatically. Emergency compromised-root recovery, independent witness service, replicated/WORM root-store durability and production failover/restore remain separate work.