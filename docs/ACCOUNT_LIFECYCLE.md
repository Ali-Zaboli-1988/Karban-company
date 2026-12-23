# Account and Company Lifecycle

## Scope and safety boundary

This document defines the implementation boundary for account/company closure and erasure. It is a technical design record, not a legal retention schedule. No production account, company, database, or object is modified by this document.

**Hard rule:** do not physically delete a user, company, job, application, message, support record, audit record, or `private/` object until the applicable retention schedule, legal-hold rules, and object-store deletion path have been approved and tested. The current S3 provider's `PutObject` operation is returning HTTP 403, so end-to-end object deletion/restore is not yet proven.

## Current schema constraints

- `users.status` already includes `deleted`, but authentication only accepts `active` (or `suspended` on explicitly allowed routes). There is no user-facing deletion workflow or deletion-request state machine.
- `companies` has no lifecycle status. `company_members` supports one company per user and a company can have multiple members in the schema's intended model, so deleting an owner must not silently remove a company still used by other members.
- `private_files.owner_user_id` and `company_id` use `ON DELETE RESTRICT`; this correctly prevents deleting their parent rows while file records remain.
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
2. In one DB transaction, lock the user row, create or reuse the unique active deletion request, mark the account non-public/non-active, revoke every refresh session and outstanding MFA login challenge, and disable new login/refresh/token issuance. Keep the user row as a tombstone; do not cascade-delete it.
3. Immediately hide the candidate profile and prevent new applications, uploads, messages, saved-search notifications, and new signed download URLs for the subject. Existing messages and applications remain governed by the retention schedule rather than being blindly cascade-deleted.
4. During the cooling-off period, allow cancellation only after re-authentication. Cancellation must not silently republish the profile or restore company/job states changed by moderation or other actors; require explicit review of those states.
5. At purge time, re-check legal holds, unresolved support/moderation/appeal matters, financial/legal records, company membership/ownership, all FK references, and object references. If any required decision is unknown, place the request on hold rather than deleting.
6. Delete/anonymize data by an explicit per-table policy. Preserve only records with a documented lawful/operational retention basis, minimize identifiers, and retain an auditable non-PII tombstone. Do not delete shared conversation history or evidence without the corresponding retention decision.
7. Delete private objects only after a complete inventory and a successful provider integration test. Before each delete, re-check DB references in the same controlled workflow, record an audit intent using a keyed or hashed object identifier (never the raw key), delete idempotently, then record completion. Verify object absence and reconcile partial failures.
8. Keep the tombstone and deletion ledger long enough to prevent accidental account recreation/re-identification and to support idempotent retries; the duration must be approved, not guessed.

## Company closure sequence

1. Require an authorized owner, recent re-authentication, and explicit confirmation. A member cannot close a company merely by being a member.
2. If other active members exist, require a documented ownership transfer or explicit member/administrator resolution before closure. Never cascade-delete the company from the departing owner's account.
3. Close or unpublish company jobs and stop new applications/appointments before any data purge. Existing applications, appointments, messages, reports, support cases, and verification evidence must follow separate retention rules.
4. Block new company uploads/downloads and revoke or allow expiry of already-issued signed URLs before object deletion. Current private-file download URLs are bearer credentials with a bounded TTL (currently 120 seconds); account/company closure must account for that window.
5. Preserve verification/audit evidence where required. Delete the company logo and verification documents only after references, legal holds, backup retention, and provider deletion have been verified.
6. Physically delete the company only after all restrictive FK dependencies are resolved and the deletion worker proves the company is no longer referenced. Prefer an archived/tombstoned company state over cascading deletion where marketplace history must remain.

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
