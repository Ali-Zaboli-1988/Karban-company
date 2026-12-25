# Stage 199 — Least-Privilege Deletion Governance

## Scope

Stage 199 adds a pure, fail-closed policy contract for deletion-governance actions and an append-only PostgreSQL audit-ledger migration. It does not wire the policy into an API, worker, database authorization layer, or production workflow.

## Policy contract

`apps/api/src/admin/deletion-governance-least-privilege.ts` evaluates:

- `review_hold`: requires an active, MFA-verified `deletion_hold_reviewer`, a held request, a valid requester identity, and a reviewer distinct from the requester.
- `attest_hold_review`: requires an active, MFA-verified `independent_hold_reviewer`, a held request, a known original reviewer, and distinct reviewer identity and authority.
- `read_deletion_audit`: requires an active, MFA-verified `deletion_auditor`.
- `grant_privilege`, `revoke_privilege`, `release_hold`, and `delete_data`: always denied, including for a `privilege_administrator` claim.
- Unknown actions, malformed identifiers, inactive actors, missing MFA, wrong roles, and unmet separation-of-duties conditions fail closed.

Every result explicitly sets privilege grant/revoke, hold release, deletion, replay, and automatic mutation flags to `false`.

## Trust boundary

The contract accepts actor role, active status, MFA status, and authority as input. These values are not authenticated by this module. They must only be populated from trusted server-side identity, session/MFA, and authority registries before any future integration. Until that integration exists, the contract is a testable policy specification, not an authorization boundary. The migration's evaluation table is likewise not populated by runtime code in this stage.

## Database change

Migration `0028_deletion_governance_policy_evaluations.sql` creates an append-only ledger of policy evaluations with request/actor references, action, decision, reason codes, policy version, MFA assertion, and timestamps. UPDATE and DELETE are rejected by a trigger. GitHub Actions CI run #151 applied and validated all 28 migrations on its disposable PostgreSQL 17 service. The migration has not been applied to any persistent development, staging, or production database.

## Explicitly disabled / deferred

- No privilege grant or revoke operation.
- No hold release, deletion, replay, or automatic mutation.
- No role or authority provisioning, key management, KMS/HSM, or trusted-claim resolver.
- No API/worker wiring, DB grants/RLS policy, or live audit writer.
- No live migration, deployment, or production database access.

## Verification

Local verification: 52 API test files, 358 tests passed and 1 skipped; API/Web lint passed with zero warnings/errors; Nest API build passed. GitHub Actions CI run #151 also passed all 37 steps, including PostgreSQL migration concurrency, the ephemeral database migration set, ClamAV, both Docker builds, and non-root image checks.
