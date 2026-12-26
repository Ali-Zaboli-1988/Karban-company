# وضعیت اجرایی پروژه کاربان

**آخرین به‌روزرسانی:** ۱۴۰۵/۱۰/۰۳ (پس از آزمون واقعی Saku S3)
**نسخه:** 0.1  
**محیط توسعه:** Box، مسیر پروژه /workspace

## آخرین وضعیت عملیاتی — ۱۴۰۵/۱۰/۰۳

- آخرین تغییر کد روی شاخه `main` برابر `f43bac9` است؛ تنظیمات S3 از `.env` جدا و فقط به API تزریق می‌شود. CI Run #122 برای commit `5017f6b` با موفقیت هر ۳۶ مرحله، از جمله Compose config و ساخت هر دو image، را گذراند. CI Run #123 برای اصلاح Presigned PUT checksum در حال اجراست؛ در Box نیز lint، ۳۲۸ تست و build موفق شدند.
- GitHub Actions، اجرای CI `51448226925` را برای همین commit با نتیجهٔ `success` تکمیل کرد؛ تمام ۲۴ مرحله موفق بودند، از جمله مهاجرت و تست PostgreSQL، backup/restore، npm audit، lint، تست‌های Redis و ClamAV، build، Compose، Nginx، ساخت هر دو Docker image و اجرای Seed نمایشی همراه audit مالکیت. `actions/checkout@v7` و `actions/setup-node@v7` نیز روی Node 24 اجرا شدند و هشدار deprecation قبلی برطرف شد.
- قابلیت مدیریت اعضای شرکت، دعوت، حذف عضو غیرمالک و انتقال تأییدشدهٔ مالکیت تکمیل شده است. migration `0025_company_single_owner_invariant.sql` قید حداکثر یک مالک و triggerهای deferred برای الزام دقیقاً یک مالک را اضافه می‌کند؛ migration در صورت مشاهدهٔ anomaly تاریخی fail closed می‌شود. وضعیت suspended/ایمیل تأییدنشدهٔ شرکت‌های نمایشی `is_demo=true` به‌دلیل طراحی Seed از بررسی eligibility مالک واقعی مستثناست، اما الزام دقیقاً یک مالک همچنان برقرار است.
- دیتابیس توسعهٔ محلی Box پس از ممیزی فقط‌خواندنی (۸ شرکت نمایشی، بدون anomaly ساختاری) migration `0025` را با موفقیت اعمال کرد؛ تست PostgreSQL آن نیز موفق شد. اسکریپت Seed اصلاح شد تا user، نقش `employer` در `user_roles`، company و owner را در یک transaction ثبت کند و با triggerهای deferred سازگار باشد. CI این مسیر را روی PostgreSQL تازه اجرا و audit پس از Seed را موفق کرد. audit دیتابیس واقعی مقصد پیش از اجرای Production همچنان الزامی است.
- Marketplace smoke test روی Box با موفقیت تمام ۲۵ جریان اصلی را اجرا کرد: ثبت‌نام/تأیید ایمیل، چرخش و revoke نشست، چندنقشی، پروفایل، شرکت، آگهی و moderation، درخواست استخدام، پیام‌رسانی، اعلان، گزارش، پشتیبانی، پیشنهادها و fail-closed فایل خصوصی. cleanup نیز تأیید شد؛ صفر کاربر/شرکت/آگهی/تیکت آزمایشی باقی ماند.
- پیش‌نمایش توسعه روی Box فعال است: Web روی پورت ۳۰۰۰ با HTTP 200 و API روی پورت ۴۰۰۰ با health/readiness موفق. این فقط محیط توسعه است، نه Production. جستجوی عمومی فعلاً صفر آگهی نشان می‌دهد، چون تمام شرکت‌های نمونه عمداً unverified هستند و آگهی‌های آن‌ها برای رعایت سیاست تأیید شرکت منتشر نمی‌شوند.
- bucket خصوصی `karban-company-private-files-20261223` در پنل آروان موجود و 
[... 80679 bytes omitted ...]
قعی S3 نیز تنظیم نشده‌اند، بنابراین آپلود تا زمان تنظیم وابستگی‌های محیط مقصد عمداً fail-closed و غیرقابل‌فعال‌سازی است. `.env.example` برای توسعه، تنظیمات S3 را خالی می‌گذارد؛ Production بدون S3 معتبر و HTTPS بالا نمی‌آید. SMS و پرداخت هنوز متصل نیستند.
- پنل ادمین صف گزارش‌های آگهی/شرکت/پروفایل/پیام/حساب و مسیر رسیدگی/اعتراض را دارد؛ صف مستقل بازبینی تغییرات پروفایل یا شرکت و گزارش مستقل فایل هنوز تعریف نشده است. CRUD دسته‌بندی و مهارت نیز پیاده‌سازی شده است.
- بکاپ‌های محیط توسعه در `.backups/` نگهداری می‌شوند و از Git/Docker build context مستثنا شده‌اند. ابزار Production در `apps/api/scripts/backup-postgres.mjs` و `restore-postgres-backup.mjs` از کلید مستقل AES-256-GCM و bucket مستقل استفاده می‌کند؛ هنوز روی VPS نصب یا به provider واقعی متصل نشده است.
- سرویس ClamAV، شبکه egress اختصاصی FreshClam، healthcheck و readiness وابسته به S3/ClamAV در Compose/API تعریف شده‌اند. image و دریافت signatureها در GitHub Actions اجرا و با اسکن واقعی stream آزمایش شده‌اند؛ اجرای Compose و deployment روی staging هنوز انجام نشده است.
- محیط فعلی Production نیست؛ تا تکمیل P0، آن را در اینترنت عمومی عرضه نکنید.
- برای ادامه کار، ابتدا این سند و PRODUCT_BLUEPRINT.md را بخوانید و از وضعیت فعلی ادامه دهید؛ پروژه را از ابتدا نسازید.


## بازیابی و بازسازی حاکمیت حذف — ۱۴۰۵/۱۰/۰۵

- نسخهٔ قابل بازیابی GitHub در Box جدید clone شد؛ شاخه `main` از commit `61e62c73346cdeda3d0d96adc97162b48907dcf6` آغاز شد. وابستگی‌ها با `npm ci --ignore-scripts` نصب شدند.
- آزمون مبنا پیش از تغییر: ۴۸ فایل تست، ۳۲۸ تست موفق و ۱ تست skip؛ lint هر دو workspace بدون خطا؛ build API و Web موفق.
- **Stage 196:** قرارداد pure و fail-closed برای preflight حاکمیت حذف اضافه شد. تمام درخواست‌ها حتی در نبود blocker در `on_hold` باقی می‌مانند؛ هیچ مجوز حذف، replay یا mutation صادر نمی‌شود. این قرارداد هنوز به DB، endpoint یا worker متصل نیست.
- محدودیت بازیابی: مراحل ۱۹۷ تا ۲۱۶ در HEAD بازیابی‌شدهٔ GitHub وجود نداشتند و باید از سوابق فنی بازسازی و جداگانه آزموده شوند. هیچ ادعایی دربارهٔ وجود آن کدها در مخزن فعلی نمی‌شود.


- **Stage 197:** قرارداد بررسی کنترل‌شدهٔ hold و ledger append-only اضافه شد. تنها اقدام‌های `confirm_hold` و `escalate` مجازند و هر دو وضعیت `on_hold` را حفظ می‌کنند؛ release، deletion، replay و mutation مجاز نیست. migration شمارهٔ 0026 مطابق توالی واقعی مخزن بازیابی‌شده نوشته شده، اما روی هیچ دیتابیسی اجرا نشده است. اعتبارسنجی نقش reviewer و اتصال API/worker در دامنهٔ این مرحله نیست.


- **Stage 198:** امضای مستقل Ed25519 برای attestation بررسی hold اضافه شد. امضا به شناسهٔ review/request، بازبین اصلی، اقدام، hold code و digest رکورد متصل است؛ attester باید کاربر متفاوت و دارای کلید trusted با نقش مستقل باشد. ledger جدید append-only است و قید DB برای جلوگیری از self-attestation و mismatch درخواست دارد. اعتبارسنجی کلید، KMS/HSM، API/worker و اجرای migration در محیط زنده انجام نشده؛ attestation هیچ مجوز release یا deletion صادر نمی‌کند.

## Stage 199 — Least-Privilege Deletion Governance

- Added a pure, fail-closed policy contract for hold review, independent hold-review attestation and deletion-audit reads. The reviewer must be active, MFA-verified, distinct from the requester, and the request must remain `on_hold`.
- Independent attestation requires an active MFA-verified `independent_hold_reviewer`, a different reviewer identity, and a different, explicitly supplied authority identifier. Audit reads require `deletion_auditor`.
- `grant_privilege`, `revoke_privilege`, `release_hold`, `delete_data` and `replay_deletion` are unconditionally denied. Every policy result keeps mutation, replay, deletion, grant/revoke and hold release flags false.
- Migration `0028_deletion_governance_policy_evaluations.sql` defines an append-only policy evaluation ledger. It is authored only and has not been applied to any database.
- Verification on the Stage 199 worktree: 52 API test files passed; 358 tests passed and 1 skipped. API lint reported zero warnings/errors; Nest API build and `git diff --check` passed.
- This is a policy specification, not a runtime authorization boundary: principal, MFA, role, authority and request status are inputs that must be resolved from trusted server-side sources before future integration. No API/worker wiring, live PostgreSQL migration, deployment or production operation occurred.

## Stage 200 — Independent Deletion Approval Verifier

- Added deterministic, domain-separated canonical JSON and a SHA-256 approval hash bound to approval ID, deletion request ID, subject, request version/digest, hold code, status and threshold.
- Added Ed25519 signature verification requiring at least two approvals from distinct users, authorities and permitted roles. Each signature bind
[... 1315 bytes omitted ...]
unt/content tampering, invalid signer/signature/timestamps and mismatched independent observations fail closed. Mutation, replay, deletion and release remain disabled.
- Focused Stage 212 suite: 10 passed. Full API suite: 63 files passed and 1 skipped; 448 tests passed and 6 skipped. API lint: zero warnings/errors across 195 files. Nest API build and `git diff --check` passed.
- No durable registry history, external high-water mark, archive, KMS/HSM, consensus, runtime wiring, live DB, migration or deployment exists. Caller-supplied observations do not prove operational independence or immutability.

## Stage 213 — Independent Recovery High-Water Authority

- Added a pure high-water transition evaluator integrated with the Ed25519 checkpoint verifier and independent observation. Requires exact authority, contiguous next generation, exact parent hash and expected-head compare-and-swap.
- Rejects stale CAS, generation skip/rollback, forks, duplicate checkpoint IDs/generations/hashes, malformed history and current-head mismatch. Exact idempotent retry is accepted only when the exact checkpoint remains the current head.
- Added migration `0030_recovery_high_water_authority.sql` with an immutable event ledger, authority-scoped head projection, uniqueness constraints, append-only trigger and advisory-lock/CAS append function. No application role is granted access; PUBLIC execution is revoked.
- Focused Stage 213 suite: 8 passed. Full API suite: 64 files passed and 1 skipped; 456 tests passed and 6 skipped. API lint: zero warnings/errors across 197 files. Nest API build and `git diff --check` passed.
- Migration was not applied or executed; this Box session had no PostgreSQL endpoint or `psql` client. No runtime adapter, role grant, live DB operation, failover validation or deployment was performed. The SQL function relies on the caller to verify checkpoint signatures and witness observations before append.

## Stage 214 — PostgreSQL High-Water Adapter

- Added `RecoveryHighWaterPostgresAdapter` with a single-client transaction, transaction-local `synchronous_commit=remote_apply`, authoritative-primary and synchronous-standby/WAL-archive readiness checks, per-authority transaction advisory lock, Stage 213 signature/observation verification, and database append-function CAS.
- Added a dedicated ambiguous-COMMIT error carrying authority/checkpoint/generation/hash. The connection is destroyed, no blind retry or rollback is issued, and a read-only primary reconciliation method returns `APPLIED`, `NOT_APPLIED`, or `CONFLICT`.
- Added adapter unit tests and gated PostgreSQL integration tests for concurrent idempotent writers and persistence across connection-pool recreation.
- Full API suite: 65 files passed and 2 skipped; 463 tests passed and 8 skipped. Adapter unit tests: 7 passed. PostgreSQL integration tests: 2 skipped because no dedicated test database endpoint/credentials were configured. API lint: zero warnings/errors across 200 files. Nest API build and `git diff --check` passed.
- Adapter is not wired into a runtime endpoint/worker. No PostgreSQL endpoint or `psql` client was available; no migration or live DB operation was executed. Readiness checks do not replace independent failover and backup/restore drills.

## Stage 215 — Independent Recovery Reconciliation Engine

- Added an authority-scoped pure classifier comparing PostgreSQL High-Water and independent Witness heads. Distinguishes synchronized, witness behind/ahead, same-generation fork, missing anchor, missing witness/high-water, authority mismatch and malformed state.
- Added canonical domain-separated audit event IDs and record hashes. A required injected audit-store append is awaited before any decision is returned; append failures propagate. No automatic repair or mutation is allowed.
- Focused Stage 215 suite: 8 passed. Full API suite: 66 files passed and 2 skipped; 471 tests passed and 8 skipped. API lint: zero warnings/errors across 202 files. Nest API build and `git diff --check` passed.
- Audit storage remains an injected contract tested with an in-memory fake; no durable audit adapter, schema, independent witness endpoint, runtime wiring, live DB operation or deployment was implemented.

## Stage 216 — Verified Recovery Checkpoint Chain

- Added a bounded read-only verifier for a caller-supplied genesis-to-High-Water chain (maximum 100,000 checkpoints). Enforces contiguous generations, exact parent-hash linkage, unique checkpoint IDs/content hashes, authority scope, valid timestamps, active trusted Ed25519 signatures, independent per-checkpoint observations and exact terminal generation/ID/hash match with the High-Water anchor.
- Distinguishes VERIFIED, missing anchor/empty/oversized chain, authority mismatch, generation gap, parent mismatch, duplicate checkpoint, signature invalid, checkpoint invalid, chain behind/ahead and anchor hash mismatch. Mutation, replay, deletion and release remain disabled.
- Focused Stage 216 suite: 11 passed. Full API suite: 67 files passed and 2 skipped; 482 tests passed and 8 skipped. API lint: zero warnings/errors across 204 files. Nest API build and `git diff --check` passed.
- All chain data, signer keys, observations and anchor remain caller-supplied. No durable archive, historical signer-revocation proof, independent witness service, KMS/HSM, runtime wiring, live DB operation, migration or deployment was implemented.

## Stage 217 — Recovery Archive Integrity & Provenance

- Added a versioned, authority-scoped archive manifest with canonical domain-separated SHA-256 and Ed25519 signature. It binds archive identity, payload digest/size, checkpoint count and generation range, chain-head hash, producer, provenance history and signer key ID.
- Added bounded provenance-history verification (maximum 64 entries), contiguous generations, unique archive IDs, authority consistency, exact parent-provenance hash links and minimum generation policy. Payload bytes must exactly equal the canonical serialization of the supplied checkpoint chain; Stage 216 independently verifies signatures, observations, continuity and High-Water anchor agreement.
- Rejects malformed or unexpected archives, payload tampering/size mismatch, oversized payloads, provenance corruption, untrusted signer/signature failures and checkpoint-chain mismatch. Automatic mutation, replay, deletion and release remain disabled.
- Focused Stage 217 suite: 6 passed. Full API suite: 68 files passed and 2 skipped; 488 tests passed and 8 skipped. API lint: zero warnings/errors across 206 files. Nest API build and `git diff --check` passed.
- This remains a caller-supplied verification primitive, not durable archive storage. Hash linkage does not prove external custody, immutable retention, trusted timestamps or completeness before the supplied provenance history. No storage adapter, KMS/HSM, signer registry, runtime wiring, live DB operation, migration or deployment was implemented.

## Stage 218 — Independent Archive Witness & Retention Verification

- Added signed Ed25519 archive-witness receipts binding authority, witness/key identity, archive ID/generation, exact Stage 217 manifest hash and payload hash, witness-log generation, predecessor receipt hash, observation time and retention horizon. The verifier invokes Stage 217 archive integrity verification itself rather than trusting a caller-provided `VERIFIED` decision.
- Requires an active matching witness registry, unique eligible witnesses and signing keys, valid signatures, configured quorum, contiguous witness generations, exact parent receipt hash from a caller-supplied expected head, fresh/non-regressing observations and a retention horizon meeting policy without exceeding registry expiry.
- Returns receipt-chain head, witness generation, accepted witness IDs and minimum retained-until time. Mutation/replay/deletion/release remain disabled.
- Focused Stage 218 suite: 6 passed. Full API suite: 69 files passed and 2 skipped; 494 tests passed and 8 skipped. API lint: zero warnings/errors across 208 files. Nest API build and `git diff --check` passed.
- This remains a pure verifier and signed receipt contract. Expected receipt head/generation and witness registry are caller-supplied; no durable receipt store, live witness service, actual WORM retention enforcement, KMS/HSM, revocation propagation, runtime wiring, migration or deployment was implemented. Signatures do not prove organizational independence, anti-collusion or that storage honors retention.

## Stage 219 — Recovery Archive Witness Persistence & Append-Only Ledger

- Added migration `0031_recovery_archive_witness_receipts.sql`: authority-scoped receipt ledger and head projection, unique constraints, head foreign keys, UPDATE/DELETE/TRUNCATE guards, PUBLIC privilege revocation, and per-authority advisory-lock append function with contiguous generation, predecessor hash, CAS and exact-current-head idempotency.
- Added PostgreSQL adapter that invokes Stage 218 verification itself, verifies primary/WAL/archive/synchronous-standby readiness and transaction-local `synchronous_commit=remote_apply`, then atomically appends a complete verified receipt batch. Exact full-batch replay is accepted only when all persisted receipt IDs/generations/hashes and current head match. Partial/conflicting batches fail closed.
- Ambiguous COMMIT acknowledgement loss destroys the connection and returns a typed outcome-unknown error. Read-only primary reconciliation checks the same authority, archive, full generation range and final head; it never retries writes.
- Tightened Stage 218 witness-key binding: the signing public key used to verify a receipt must fingerprint-match the active registry entry's public key.
- Focused adapter suite: 8 passed; focused verifier suite: 7 passed. Full API suite: 70 files passed and 3 skipped; 503 tests passed and 11 skipped. API lint: zero warnings/errors across 211 files. Nest API build and `git diff --check` passed.
- Three PostgreSQL integration tests remain gated/skipped without a dedicated `_test` database. Migration 0031 was NOT applied; no live database append, role grants, deployment or runtime wiring occurred. Append-only DB triggers do not establish external WORM or protection from privileged DB administrators.
## Stage 220 — Recovery Witness Lifecycle & Key Governance

- Added a pure fail-closed evaluator for quorum-approved `REGISTER`, `SUSPEND`, `REINSTATE`, `ROTATE_KEY`, and terminal `REVOKE` events. Each event is authority-scoped, UUID-identified, generation-contiguous, parent-hash linked, time-ordered and domain-separated hashed.
- Requires at least two active Ed25519 governance approvals from distinct allowlisted signer identities and public keys. Event hashes bind the sorted approval set. Key rotation binds the previous key fingerprint, requires a distinct new key ID/key and rejects duplicate key IDs or public-key fingerprints across the resulting registry.
- Enforces allowlisted registration, active-to-suspended and suspended-to-active transitions, terminal revocation, expiry-aware reinstatement, event ID uniqueness, no future timestamps and no registry-time regression. Returns a proposed registry projection; it does not mutate or persist caller state.
- Focused Stage 220 suite: 11 passed. Full API suite: 71 files passed and 3 skipped; 514 tests passed and 11 skipped. API lint: zero warnings/errors across 213 files. Nest API build and `git diff --check` passed.
- This is a pure verification/projection primitive. Event history and trusted signer keys are caller-supplied; no durable lifecycle ledger, signer registry, KMS/HSM, external key distribution/revocation, runtime wiring, migration or deployment was added. Organizational independence and key custody remain external controls. Automatic mutation, replay, deletion and release remain disabled.
## Stage 221 — Durable Recovery Witness Lifecycle Ledger

- Added migration `0032_recovery_witness_lifecycle_ledger.sql`: authority-scoped append-only event ledger, mutable head projection, unique event/generation/hash constraints, head-to-event foreign keys, UPDATE/DELETE/TRUNCATE protection, and PUBLIC privilege revocation. No application-role grants.
- Added `RecoveryWitnessLifecyclePostgresLedger`: verifies signed lifecycle batches before DB acquisition; uses one transaction, per-authority advisory lock, CAS generation/hash, atomic event/head append, exact whole-batch idempotent replay, and fail-closed partial/fork/stale handling. Requires primary, WAL/archive configuration, `remote_apply`, and a proven synchronous streaming standby.
- Ambiguous COMMIT destroys the connection; read-only authoritative-primary reconciliation classifies `APPLIED`, `NOT_APPLIED`, or `CONFLICT`. No automatic write retry.
- Focused Stage 221 tests and dedicated `_test`-database integration tests added. Integration tests require `KARBAN_WITNESS_LIFECYCLE_TEST_DATABASE_URL` and `KARBAN_WITNESS_LIFECYCLE_TEST_DATABASE_NAME`; no live DB was available, so they remain gated.
- No migration execution, role grants, runtime wiring, or deployment. Governance inputs and signer trust roots remain caller-supplied; durable trusted-registry retrieval, KMS/HSM custody, backup/restore and failover validation remain outside this stage.
- Verification: focused ledger adapter suite 7 passed; full API suite 72 files passed and 4 skipped (521 passed, 13 skipped); lint zero warnings/errors across 216 files; Nest API build and diff check passed. PostgreSQL integration suite has 2 gated skips because no dedicated `_test` database endpoint/credentials were configured.
## Stage 222 — Witness Ledger Recovery & Historical Registry Reconstruction

- Added `reconstructRecoveryWitnessRegistryFromLedger`: read-only full-chain validation from a caller-supplied trusted genesis Registry snapshot and domain-separated genesis digest. Validates row/payload agreement, authority, contiguous generations, zero-parent genesis, predecessor links, unique IDs/generations/hashes and recomputed event hashes.
- Replays the entire bounded history through Stage 220's Ed25519 governance verifier to reconstruct the Registry only after quorum, signer trust, transition, timestamp, allowlist and key-uniqueness checks pass.
- Compares terminal generation/event ID/hash with an independently supplied head anchor; reports missing/behind/ahead/fork/hash/identity and malformed-history conditions distinctly.
- Added `readAndReconstructRecoveryWitnessLedger`: bounded 257-row PostgreSQL snapshot read in a `REPEATABLE READ READ ONLY` transaction, with database head projection checked against the independent anchor.
- Emits deterministic domain-separated audit event ID and record hash. Automatic mutation, replay, deletion and release remain disabled.
- The genesis snapshot/hash, governance trust roots and independent anchor remain caller-supplied. Reconstruction is bounded to 256 events, is not runtime-wired, and no live DB, migration, role grant or deployment is performed.
- Verification: focused reconstruction suite 14 passed; full API suite 73 files passed and 4 skipped (535 passed, 13 skipped); lint zero warnings/errors across 218 files; Nest API build and diff check passed. PostgreSQL read loader was not run against a live database because no endpoint was configured.
## Stage 223 — Witness Ledger Segmented Checkpoints & Long-History Verification

- Added Ed25519-signed checkpoints for bounded 1–256-event segments, binding authority, segment/generation boundaries, event count and IDs, parent event hash, canonical segment hash, start/end Registry snapshot hashes, previous checkpoint hash, timestamp and signer key.
- Added a read-only long-history verifier that replays each segment through Stage 220 governance verification, validates row/payload and event hash integrity, contiguous generations, segment/checkpoint hash chains, Registry boundaries, signer trust/signatures, checkpoint timestamp monotonicity and unique checkpoint IDs.
- Long histories are supported as sequential segments; 256 remains the maximum per segment, not per complete history.
- Requires a caller-supplied independent terminal anchor binding authority, segment count, generation, final event hash, final checkpoint hash and checkpoint ID; this detects omitted trailing segments and rollback as well as internal forks/gaps.
- Checkpoint signer is required to be trusted, authority-authorized and distinct from the event approval keys for its segment. Audit event ID/hash are deterministic. Automatic mutation, replay, deletion and release remain disabled.
- Genesis snapshot/digest, signer trust roots and terminal anchor are caller-supplied. No durable checkpoint archive, external witness, KMS/HSM, database/runtime wiring, migration, deployment or automatic repair is implemented.
- Verification: focused segmented-checkpoint suite 15 passed; full API suite 74 files passed and 4 skipped (550 passed, 13 skipped); lint zero warnings/errors across 220 files; Nest API build and diff check passed.
## Stage 224 — Durable Segmented Checkpoint Archive & Independent Anchor Persistence

- Added migration 0033 for append-only checkpoint archive records and a CAS-protected head projection, with immutable-row triggers, uniqueness constraints and payload/column consistency checks.
- Added a separately administered anchor-store migration at `database/recovery-anchor-store/migrations/0001_independent_segmented_recovery_anchors.sql`; it is intentionally excluded from the ordinary app migration runner.
- Added Ed25519-signed terminal anchors binding segment count, generation, event/checkpoint head hashes, checkpoint ID, predecessor anchor hash, issue time and signer key.
- Added a PostgreSQL adapter that validates checkpoint/event/snapshot integrity, requires distinct server address/port endpoints, and independently checks primary, WAL archive, synchronous standby and `remote_apply` durability on both stores.
- Persistence order is archive first, independent anchor second; separate typed ambiguous-COMMIT errors and read-only reconciliation methods prevent blind retry. Cross-database atomicity is not claimed.
- No live DB, migration, role grant, runtime wiring, KMS/HSM, external WORM storage, backup/restore or failover test, or deployment was performed. Separate endpoints do not by themselves prove separate ownership or failure domains.
- Verification: focused anchor/archive adapter suites 13 passed; full API suite 76 files passed and 4 skipped (563 passed, 13 skipped); lint zero warnings/errors across 224 files; Nest API build and diff check passed. PostgreSQL CLI/test endpoint unavailable, so migrations and live integration were not run.
## Stage 225 — Cross-Store Recovery Reconciliation & Archive Rehydration

- Added a read-only reconciliation engine joining Stage 221 lifecycle events, Stage 223 signed segments and Stage 224 independent signed anchors.
- Verifies the full anchor predecessor/signature chain, per-segment event/checkpoint binding, signer separation, lifecycle event equality, Registry reconstruction and archive/anchor/ledger head projections.
- Added a PostgreSQL reader using separate primary endpoints and independent `REPEATABLE READ READ ONLY` transactions; it issues no repair or mutation SQL.
- Added deterministic audit identifiers and explicit statuses for missing data, lag, excess history, tampering, forks and stale head projections. Mutation/replay/deletion/release remain disabled.
- No live database reads, migrations, role grants, runtime wiring, repair, deployment, KMS/HSM or external WORM integration were performed. Cross-database snapshots are not globally atomic; trust roots remain caller-supplied.
- Verification: focused Stage 225 suite 11 passed; full API suite 77 files passed, 4 skipped (574 passed, 13 skipped); lint zero warnings/errors across 226 files; Nest API build and diff check passed. PostgreSQL reader tests use mocked clients; no live endpoint was configured.
## Stage 226 — Independent Anchor Signer Trust Registry & Key Lifecycle

- Added an authority-scoped, signed anchor-key trust lifecycle with quorum-approved `REGISTER`, `SUSPEND`, `REINSTATE`, `ROTATE` and terminal `REVOKE` events. Enforces contiguous generation/hash linkage, distinct active Ed25519 governance signers, unique key IDs/fingerprints and irreversible revocation.
- Reconstructs historical key-validity intervals so past anchors remain verifiable only when their issue time fell inside a registered active interval; revoked/suspended keys cannot authorize new anchors outside those intervals.
- Added a primary-only PostgreSQL reader using a repeatable-read read-only transaction, row/payload/hash binding and an externally supplied generation/hash high-water anchor. Added a standalone writer that verifies full signed batches, requires primary/WAL archive/remote_apply/synchronous standby, uses SQL CAS and exact-history replay checks, and fails closed on ambiguous COMMIT; a read-only reconciler classifies APPLIED/NOT_APPLIED/CONFLICT without retry.
- Added separate anchor-store migration `0002_anchor_signer_trust_registry.sql` with append-only events, immutable triggers, head projection, PUBLIC revocation and advisory-lock/CAS append function. It is not part of the main application migration runner.
- Added Stage 225 integration entry point that derives anchor verification keys from the quorum-verified trust registry rather than accepting ad-hoc keys. Historical verification keys are separated from active keys permitted for new anchor issuance.
- No live DB, migration, role grant, KMS/HSM, runtime wiring or deployment. The writer is not runtime-wired. Trust governance signer roots and external high-water anchor remain caller-provisioned; DB reader/writer tests use mocks.
- Verification: trust-registry suite 18 passed; Stage 225 integration suite 12 passed; full API suite 78 files passed, 4 skipped (593 passed, 13 skipped); lint zero warnings/errors across 228 files; Nest API build and diff check passed.

## Stage 227 — Offline-Root-Signed Governance Signer Trust Bundle

- Added a pure fail-closed verifier for an authority-scoped Ed25519 governance signer bundle signed by a separately pinned offline root. The canonical signature binds the authority, epoch, previous bundle hash, issuance/expiry, root key ID, signer identities, public keys, statuses and validity intervals.
- Requires an externally protected expected epoch and parent hash, limits bundle lifetime to 24 hours, enforces bounded clock skew, at least two active signers, authority allowlisting, unique identities/public keys and Ed25519 keys. Active signers are returned separately from retired/revoked historical keys.
- Focused Stage 227 tests: 7 passed.
- This is a verification primitive only. It does not yet replace Stage 226 caller-supplied governance signer configuration or persist/synchronize bundles. A follow-up compatibility stage must bind per-event signer-roster epochs or signed historical trust proofs before retired keys can verify old approvals without being authorized for new ones.
- Offline root custody, independently protected epoch/hash, KMS/HSM, durable bundle store, runtime wiring, live database, migration, role grants and deployment remain unimplemented.

## Stage 228 — Signed Governance Bundle to Anchor Trust Registry Bridge

- Added `evaluateRecoveryAnchorTrustRegistryWithSignedBundle()`, which verifies the Stage 227 offline-root-signed governance signer bundle (pinned root, authority, epoch, parent hash and validity) before evaluating Stage 226 anchor trust events.
- The bridge supplies only the bundle's currently ACTIVE signers to registry evaluation, rejecting identities outside the signed active roster. It explicitly rejects retired/revoked-key approvals while the event schema lacks a signed roster epoch/hash; historical key presence alone is not accepted as proof of authorization at event time.
- Focused Stage 228 tests: 5 passed.
- This is a pure bridge, not a replacement of Stage 226 PostgreSQL reader/writer or runtime wiring. Next compatibility work must bind a signed roster epoch/hash to each persisted event and verify historical roster chains against an independent monotonic anchor.
- No migration, production role grant, live DB operation, KMS/HSM integration or deployment was performed.

## Stage 229 — Event-Bound Governance Roster Epochs and Historical Verification

- Anchor Trust event v2 binds `governanceBundleEpoch` and `governanceBundleHash` into canonical approval signatures and event hashes; v1 canonical bytes remain unchanged.
- Added contiguous offline-root-signed roster-history verification with an externally anchored terminal epoch/hash, and per-event historical signer resolution. A v2 event is checked only against the exact roster it names, and signer validity is evaluated at event time. Strict history evaluation rejects v1 events without event-bound trust evidence.
- Extended the registry evaluator plus PostgreSQL reader/writer/reconciliation contracts to accept a verified event-specific signer resolver. V2 events fail closed without it.
- Added Anchor Store migration `0003_event_bound_governance_roster.sql` with dedicated roster epoch/hash columns, payload consistency constraint and insert trigger. Reader validates the persisted columns against the immutable event payload.
- Focused Stage 229 suite: 5 passed; Stage 226 registry regression: 18 passed; Stage 228 bridge: 5 passed.
- The migration is not applied; no live database, role grants, KMS/HSM, automatic runtime roster loading or deployment has occurred. The terminal roster anchor remains externally provisioned. Existing v1 records remain intact but are not silently upgraded.
- Final Stage 229 synchronization check: all eight source, test, migration and documentation artifacts were fetched from GitHub and their content hashes matched the committed local files. GitHub Actions status is checked

## Stage 230 — Durable Governance Roster History & Independent Terminal Anchor

- Added a PostgreSQL writer and read-only provider for the complete offline-root-signed governance roster chain. The writer appends the roster chain to a dedicated history endpoint first, then persists its separately root-signed terminal anchor to a distinct endpoint. Each endpoint requires primary/WAL/archive/`remote_apply`/streaming synchronous-standby readiness; two-store writes are intentionally not described as atomic.
- The reader verifies distinct PostgreSQL endpoint identities, both read-only repeatable-read snapshots, immutable row/payload/hash bindings, contiguous bundle epochs and parent hashes, every offline-root signature, event-time signer validity, the terminal-anchor signature/predecessor chain, and exact agreement with an externally supplied terminal anchor.
- Added Anchor Store migration `0004_governance_roster_history.sql` with append-only roster and terminal-anchor ledgers, CAS head projections, advisory locks, immutability triggers, and PUBLIC privilege revocation. Apply separately to both database endpoints; not part of the normal app migration runner.
- Stage 226 PostgreSQL Reader and Writer now require a roster-history provider rather than accepting an optional caller-supplied event resolver. V2 event approval verification therefore fails closed when the exact durable roster cannot be loaded. V1 signer fallback remains only for legacy v1 records.
- Verification: Stage 230 suite 6 passed; Stage 226 registry regression 19 passed (including fail-before-connect when the required roster provider rejects); full API suite 82 files passed / 4 skipped (617 passed / 13 skipped); API lint zero warnings/errors across 236 files; Nest API build and diff check passed.
- Migration NOT applied; no live DB endpoints/credentials, role grants, runtime/Nest wiring, KMS/HSM, backup/restore/failover testing or deployment. Mocks only. Externally supplied root-signed terminal anchor must be protected outside both DBs; separate endpoint addresses do not prove separate ownership/failure domains. The two DB snapshots are not globally atomic. Bounded roster history remains capped at 256 bundles; compaction is not implemented.

## Stage 231 — Two-Endpoint PostgreSQL Integration Verification

- Added a PostgreSQL integration suite for migration 0004 and the durable roster-history Reader. GitHub Actions now provisions two isolated PostgreSQL 17 services on separate endpoints and passes test-only database URLs/names to the API test suite.
- The suite validates `_test` database guards, distinct primary endpoint identity, applies migration 0004 independently to both stores, invokes real SQL append functions, verifies exact replay and CAS/fork rejection, confirms append-only UPDATE/DELETE triggers, recreates both pools and verifies the signed roster, rejects a stale but validly root-signed terminal anchor, and rejects shared endpoint configuration.
- Local focused suite: 6 unit tests passed; 3 DB integration tests skipped because no local PostgreSQL/Docker services are available in Box. GitHub Actions CI #337 passed: full API suite 83 files passed / 4 skipped (621 passed / 12 skipped), including all 3 Stage 231 PostgreSQL integration tests against the two ephemeral databases. Application build, lint, API/Web Docker builds and non-root image checks passed.
- CI integration DDL runs only against ephemeral `_test` PostgreSQL services. No production migration, role grant, runtime/Nest wiring or deployment. The Writer's synchronous-standby durability path and ambiguous COMMIT behavior remain untested against live replicated PostgreSQL; unit mocks only.

## Stage 232 — Fail-Closed Recovery Governance Runtime Wiring

- Added an opt-in Nest runtime module, disabled by default, that constructs separate roster-history and Anchor Store PostgreSQL pools and wires the durable Stage 230 roster provider/writer into the Stage 226 anchor-trust reader/writer. The Anchor Store pool serves the independently persisted terminal-anchor history and anchor-trust event ledger; roster-history remains a distinct PostgreSQL endpoint.
- Startup strictly validates the authority contract, Ed25519 offline-root public key, root-signed terminal anchor, external anchor-trust generation/hash, approval quorum, endpoint separation and production certificate-verifying TLS. Runtime signer resolution comes only from the verified persisted roster; the legacy signer list is empty. Pool shutdown is wired to Nest lifecycle.
- Added internal runtime methods for reading/validating anchor trust, appending signed v2 trust events and persisting signed roster history. Read/append operations accept refreshed externally protected terminal-anchor and trust-head inputs; bootstrap environment anchors are not claimed to advance automatically.
- Verification: focused runtime config/module tests 8 passed; full API suite 84 files passed / 5 skipped (625 passed / 16 skipped); Nest API build passed; API lint zero warnings/errors across 241 files; Web lint and diff check passed.
- Runtime remains OFF by default and was not enabled in Box or CI. No production credentials/private keys, database migration, app-role grant, live production DB operation or deployment. No HTTP endpoint or background worker added. Production root custody, independent organizational/cloud failure domains, live synchronous replication and backup/failover validation remain outstanding.
