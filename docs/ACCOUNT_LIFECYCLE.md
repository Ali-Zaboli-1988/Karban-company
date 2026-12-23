# Account and Company Lifecycle

## Scope and safety boundary

This document defines the implementation boundary for account/company closure and erasure. It is a technical design record, not a legal retention schedule. No production account, company, database, or object is modified by this document.

**Hard rule:** do not physically delete a user, company, job, application, message, support record, audit record, or `private/` object until the applicable retention schedule, legal-hold rules, and object-store deletion path have been approved and tested. The current S3 provider's `PutObject` operation is returning HTTP 403, so end-to-end object deletion/restore is not yet proven.

## Current schema constraints

- `users.status` includes `deletion_pending` (migration 0019), distinct from moderation `suspended` and terminal `deleted`. Normal authentication accepts only `active`; only the deletion-status and cancellation endpoints explicitly accept `deletion_pending`.
- `companies` has no lifecycle status. `company_members` supports one company per user and multiple members per company. Company roles are constrained to `owner`, `recruiter`, and `viewer`; migration 0025 enforces at most one owner with a unique partial index and exactly one owner with deferred constraint triggers. Company invitation, non-owner removal, and verified ownership-transfer APIs now exist. Account deletion remains blocked while any membership exists, so a departing former owner must complete transfer and then be removed by the new owner before requesting account deletion. Do not cascade-delete a company from an account-closure request.
- `private_files.owner_user_id` and `company_id` use `ON DELETE RESTRICT`; this correctly prevents deleting their parent rows while file records remain.
- Company- and job-targeted moderation reports use `ON DELETE RESTRICT` (migrations 0020 and 0021); neither a company nor a job can be physically deleted while its moderation report remains. A real-PostgreSQL integration check verifies both constraints and confirms both reports remain intact.
- Jobs restrict deletion of their company and creator; applications restrict deletion of jobs and candidate profiles; interview appointments restrict deletion of companies and participating users.
- Messages restrict deletion of their sender. Support tickets/messages and reports/appeals also retain user references. Audit actor references use `SET NULL`, but audit event content must still be reviewed for personal data.
- Candidate profiles cascade from users, while public candidate visibility is already gated by active account status and profile privacy.
- Reconciliation intentionally deletes only validated orphan objects under `staging/`. It never deletes objects under `private/`.

## Required lifecycle model

Implement a durable deletion-request record separate from the user/company row. The record should capture subject type and ID, requester, request time, state, scheduled execution time, cancellation time, completion time, a non-sensitive reason code, and a version/lease field for worker concurrency. Never copy email, phone, resume content, raw object keys, or access tokens into the request or audit metadata.

Suggested state transitions:

`requested -> cooling_off -> queued -> purging -> completed`

Allowed side paths:

- `requested|cooling_off|queued -> cancelled` after fresh authentication and explicit confirmation.
- `requested|cooling_off|queued -> on_hold` when a documented legal/operational hold applies.
- `purging -> retryable_failure` for recoverable provider/database failures; never report success while any required purge step is incomplete.
- `on_hold -> cooling_off|queued` only after an authorized reviewer releases the hold and the schedule is recalculated.

Transitions must be compare-and-swap/transactional, idempotent, audited, and protected by a PostgreSQL advisory lock or row lease so multiple replicas cannot purge the same subject concurrently.

## Account closure sequence

1. Require recent re-authentication (password or MFA as applicable), CSRF/origin protection for cookie-affecting routes, rate limiting, and explicit confirmation. Do not accept a user ID from the request body; derive the subject from the authenticated principal.
2. The current user-deletion API requires the authenticated principal, fresh password verification, and TOTP or a single-use MFA recovery code when MFA is enabled. In one DB transaction it locks the user and MFA rows, creates a unique request, changes `users.status` to `deletion_pending`, hides the candidate profile, revokes other refresh sessions, consumes outstanding MFA login challenges, and writes an audit event. The current access session is retained only so the user can inspect or cancel the request; login is rejected. Its refresh token may rotate that retained session, but newly issued access tokens remain restricted to the explicitly allowed deletion-status and cancellation endpoints by the status gate. Keep the user row as a tombstone; do not cascade-delete it.
3. Immediately hide the candidate profile and prevent new applications, uploads, messages, saved-search notifications, and new signed download URLs for the subject. Existing messages and applications remain governed by the retention schedule rather than being blindly cascade-deleted.
4. The API currently permits cancellation only while the request is in `requested`, after fresh password and MFA proof. Cancellation is available through the retained restricted session or a separately rate-limited credential recovery endpoint for cases where that session is unavailable; the recovery response does not disclose whether an email or request exists. Cancellation restores the account's `active` status but deliberately leaves the candidate profile private; it does not republish the profile or restore company/job states changed by moderation or other actors. A configurable cooling-off deadline and later queue transitions remain blocked pending product/legal approval.
5. At purge time, re-check legal holds, unresolved support/moderation/appeal matters, financial/legal records, company membership/ownership, all FK references, and object references. If any required decision is unknown, place the request on hold rather than deleting.
6. Delete/anonymize data by an explicit per-table policy. Preserve only records with a documented lawful/operational retention basis, minimize identifiers, and retain an auditable non-PII tombstone. Do not delete shared conversation history or evidence without the corresponding retention decision.
7. Delete private objects only after a complete inventory and a successful provider integration test. Before each delete, re-check DB references in the same controlled workflow, record an audit intent using a keyed or hashed object identifier (never the raw key), delete idempotently, then record completion. Verify object absence and reconcile partial failures.
8. Keep the tombstone and deletion ledger long enough to prevent accidental account recreation/re-identification and to support idempotent retries; the duration must be approved, not guessed.

## Company closure sequence

1. Require an authorized owner, recent re-authentication, and explicit confirmation. A member cannot close a company merely by being a member.
2. Company invitation, non-owner removal, and verified ownership-transfer routes are implemented. User account deletion requests remain blocked while any `company_members` row exists for that user; the membership row is locked in the same transaction before a deletion request or account-state change can occur. A departing owner must transfer ownership, then have the new owner remove the former owner's remaining recruiter/viewer membership. Before implementing self-service company closure, define how multiple active members, open jobs, applications, reports, and verification evidence are resolved; do not cascade-delete the company from the departing owner's account.
3. If other active members exist, require a documented ownership transfer or explicit member/administrator resolution before closure. Never cascade-delete the company from the departing owner's account.
4. Close or unpublish company jobs and stop new applications/appointments before any data purge. Existing applications, appointments, messages, reports, support cases, and verification evidence must follow separate retention rules.
5. Block new company uploads/downloads and revoke or allow expiry of already-issued signed URLs before object deletion. Current private-file download URLs are bearer credentials with a bounded TTL (currently 120 seconds); account/company closure must account for that window.
6. Preserve verification/audit evidence where required. Delete the company logo and verification documents only after references, legal holds, backup retention, and provider deletion have been verified.
7. Physically delete the company only after all restrictive FK dependencies are resolved and the deletion worker proves the company is no longer referenced. Prefer an archived/tombstoned company state over cascading deletion where marketplace history must remain.

## Retention decisions required before enabling purge

The product/legal owner must approve durations and exceptions for:

- identity/contact data and tombstones;
- applications, interview appointments, and hiring-related records;
- conversations and messages;
- reports, appeals, moderation decisions, and evidence;
- support tickets and support messages;
- company verification documents and resumes;
- security/audit logs and abuse-prevention records;
- encrypted backups and provider-side object versions.

The implementation must make these durations explicit configuration/data, validate their bounds, and test boundary timestamps. Do not add a blanket `ON DELETE CASCADE` to bypass the policy.

## Release gates

- Approve the retention schedule and legal-hold/appeal rules.
- Resolve the S3 provider's `PutObject` 403 and prove `PutObject`, `HeadObject`, `GetObject`, `ListObjectsV2`, `DeleteObject`, and restore behavior in staging with non-sensitive fixtures.
- Prove private-object inventory completeness, including legacy `candidate_profiles.resume_object_key` and `companies.logo_object_key` references.
- Add migration and real-PostgreSQL tests for every state transition, concurrent workers, cancellation/purge races, FK protection, partial S3 failure, retries, and audit failure.
- Add API tests for re-authentication, CSRF/origin, IDOR, rate limits, session/challenge revocation, and prevention of new access during cooling-off/purge.
- Add Persian UI for request, consequences, cooling-off deadline, cancellation, and status; no destructive action should be a one-click operation.
- Keep purge disabled in production until all gates are green and the release is explicitly approved.
