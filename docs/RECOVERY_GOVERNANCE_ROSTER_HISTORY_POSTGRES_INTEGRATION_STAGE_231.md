# Stage 231 — Two-Endpoint PostgreSQL Integration Verification

## Delivered

- Added a dedicated PostgreSQL integration suite for Stage 230 migration `0004_governance_roster_history.sql`.
- Extended GitHub Actions CI with two isolated PostgreSQL 17 service containers: one for the governance roster bundle history and one for the independently persisted terminal-anchor history. The integration test validates database names ending in `_test`, primary status, and distinct server address/port identities before applying any DDL.
- The integration suite applies migration 0004 independently to both disposable CI databases, then exercises the real append SQL functions, exact idempotent replay, generation/parent CAS rejection, append-only UPDATE/DELETE triggers, and the read-only roster provider after both connection pools are closed and recreated.
- Verifies a correctly root-signed but stale terminal anchor is rejected against the persisted independent anchor head, and that configuring both reader pools against the same PostgreSQL endpoint is rejected.
- CI passes explicit test-only URLs and database names to `npm test`; no production connection strings are used.

## Verification

- Local focused suite: 6 unit tests passed; 3 PostgreSQL integration tests skipped because the Box has no local PostgreSQL/Docker service endpoints.
- API build passed; API lint zero warnings/errors across 237 files; Web lint passed; `git diff --check` passed.
- GitHub Actions CI #337 passed. The full API suite reported 83 files passed / 4 skipped (621 passed / 12 skipped); the Stage 231 PostgreSQL integration file ran all 3 tests successfully against the two ephemeral PostgreSQL service containers. Full application build, lint, API/Web Docker builds and non-root image checks also passed.

## Boundaries

- The integration test applies migration 0004 only to disposable CI databases. It does not apply the migration to any production or user database.
- The live Writer adapter still requires `synchronous_commit=remote_apply`, WAL archiving and a proven streaming synchronous standby. These CI PostgreSQL instances are single-node; therefore the live Writer adapter durability path and real ambiguous-COMMIT behavior are not exercised here. Writer behavior remains covered by mocked unit tests.
- No production role grants, runtime/Nest wiring, KMS/HSM, root custody, deployment or production migration was performed.
