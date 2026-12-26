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
  [... 1736 bytes omitted ...]
  arnings/errors across 228 files; Nest API build and diff check passed.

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

## Stage 233 — External Recovery Trust Anchor Refresh & Anti-Rollback Verification

- Added a domain-separated, Ed25519 publisher-signed external trust-anchor envelope binding authority, contiguous refresh generation, predecessor envelope hash, offline-root-signed roster terminal anchor, anchor-trust registry generation/head hash, and a bounded issue/expiry window.
- Verifies the outer envelope against a separately pinned publisher key and independently verifies the nested roster terminal anchor against the pinned offline root. Requires the exact next generation and externally supplied predecessor hash, strict authority/key pinning, Ed25519, bounded clock skew and a maximum 24-hour validity window.
- Added deterministic envelope/nested-anchor hashes and seven focused tests. The verifier is read-only and does not advance either database head or authorize mutation, deletion or release.
- Verification: focused suite 7 passed; full API suite 85 files passed / 5 skipped (632 passed / 16 skipped); API lint zero warnings/errors across 243 files; Nest API build and diff check passed.
- This is a verification primitive only. The expected generation/parent hash still comes from an independently protected source; no durable high-water state, external anchor service, scheduled/runtime refresh, KMS/HSM, publisher/offline-root key rotation protocol, migration, production DB operation, role grant or deployment was implemented. Runtime remains disabled by default.

## Stage 234 — Cross-Signed Recovery Governance Root-Key Rotation

- Added a pure Ed25519 root transition certificate binding authority, contiguous generation, predecessor hash, old/new root key IDs and SPKI fingerprints, new public key, issuance/cut-over/expiry times and both signatures.
- Requires the currently pinned old root to cross-sign the complete transition and the new root to prove possession with a separate domain-separated signature. Verifier enforces exact next generation/parent hash, authority and key pins, fingerprints, Ed25519 key type, signature validity and bounded transition lifetime.
- Successful decisions return the new root pin and old-root retirement metadata (`validUntil` at cut-over), preserving the information needed to verify pre-cut-over historical artifacts without authorizing the retired key for new operations.
- Focused Stage 234 suite: 7 passed; API lint: zero warnings/errors across 245 files.
- This is a pure verifier, not a durable rotation service. Expected generation/parent hash must come from an independently protected high-water source; historical transition chain persistence and time-based artifact verification remain external. No emergency compromise procedure, runtime rotation endpoint, migration, production DB operation, role grant, KMS/HSM integration or deployment. Runtime remains disabled by default.

## Stage 235 — Historical Recovery Governance Root-Key Transition Chain

- Added a bounded (maximum 256 transitions), read-only historical chain verifier starting from a pinned initial Ed25519 root and ending at an independently supplied terminal generation/hash.
- Verifies contiguous generations, exact predecessor hashes, Stage 234 old-root cross-signatures, new-root proof-of-possession, authority/key pins and fingerprints. Each certificate is checked at its own cut-over instant so expired certificates remain historical evidence while future cut-overs are rejected.
- Returns non-overlapping root validity intervals for historical artifact verification; rejected histories return no trusted root intervals. Automatic mutation, replay, deletion and release remain disabled.
- This remains a pure verifier: complete-chain persistence, independent initial/terminal high-water custody and selecting the correct interval for each artifact remain caller responsibilities. No migration, live DB operation, role grant, runtime endpoint, scheduler, KMS/HSM, key custody or deployment. Runtime remains disabled by default.
- Verification: Stage 234 + Stage 235 focused tests 13 passed; full API suite 87 files passed / 5 skipped (645 passed / 16 skipped); API lint zero warnings/errors across 246 files; Web lint and API/Web production builds passed; diff check passed. PostgreSQL-dependent suites skipped locally; no live database operation.

## Stage 236 — Durable Recovery Governance Root-Key Transition Store

- Added a standalone Anchor Store migration `0005_recovery_root_key_transition_history.sql` for an append-only Ed25519 root-transition ledger and CAS-protected terminal head. The SQL function enforces authority/generation/parent binding, exact-next-generation writes, advisory-lock serialization and exact replay; history UPDATE/DELETE/TRUNCATE are blocked. Public privileges are revoked; the security-definer append function uses a fixed search path and requires a deliberately scoped EXECUTE grant for any future writer role.
- Added `RecoveryRootKeyTransitionPostgresStore`: verifies the full genesis-based signed chain before appending, checks persisted prefix and head under a transaction lock, reads history in a repeatable-read read-only snapshot, re-verifies every stored payload/hash and the independently supplied terminal anchor, and provides read-only reconciliation for ambiguous COMMIT.
- CI now provisions a dedicated ephemeral PostgreSQL 17 service for migration and integration tests covering multi-step append, pool restart, exact replay, stale CAS/fork/tamper rejection, terminal-anchor mismatch and append-only enforcement.
- The store is not runtime-wired. Initial root pin and terminal generation/hash remain independently supplied; a database snapshot rollback requires an external witness/high-water source to detect it. Only full genesis-based history is supported; compaction is not implemented.
- Local verification: Stage 234/235 focused regression 13 passed; full API suite 87 files passed / 6 skipped (645 passed / 20 skipped); API lint zero warnings/errors across 248 files; Web lint, API/Web builds and diff check passed. The four Stage 236 PostgreSQL integration tests were skipped locally because Box has no PostgreSQL/Docker service; all four passed in GitHub Actions CI #51879943520 (89 files passed / 4 skipped; 653 tests passed / 12 skipped).
- Migration 0005 is not applied to production or runtime databases. No role grant, live production DB operation, endpoint, scheduler, KMS/HSM, root custody, deployment or automatic root advancement was performed. CI database is ephemeral and test-only.

## Stage 237 — Recovery Root Transition Runtime Integration

- Connected the Stage 236 durable root-transition PostgreSQL adapter to the opt-in Nest Recovery Governance runtime using a third dedicated connection pool. The roster-history, anchor-trust and root-transition stores must be distinct PostgreSQL server endpoints; production connections require certificate-verifying TLS.
- The complete root-transition history is read in a repeatable-read snapshot and verified against the independently configured generation/hash before runtime roster or trust operations proceed. The verified terminal root ID/public key now supplies the root pin for roster-history and anchor-trust readers/writers, enabling cross-signed root rotation without trusting an unverified configured replacement key.
- Added read-only `loadRootKeyTransitionHistory` and explicit caller-driven `appendRootKeyTransitions`. Append requires the supplied previous generation/hash to match the configured external high-water pin and the full signed chain/new terminal pin. No automatic high-water advancement, HTTP route, background worker or scheduler was added; after a deliberate advance, independent configuration must be updated and runtime restarted.
- New required enabled-runtime variables: `RECOVERY_GOVERNANCE_ROOT_TRANSITION_DATABASE_URL`, `RECOVERY_GOVERNANCE_ROOT_TRANSITION_EXPECTED_GENERATION`, and `RECOVERY_GOVERNANCE_ROOT_TRANSITION_EXPECTED_HEAD_HASH`. Existing offline-root key ID/public key remain the genesis pin. Migration 0005 must be manually installed on the dedicated root-transition database before enabling the runtime.
- Verification: focused runtime/root-transition suites 25 passed; full API suite 87 files passed / 6 skipped (649 passed / 20 skipped); API lint zero warnings/errors across 248 files; Web lint and API/Web production builds passed; diff check passed. PostgreSQL integration tests remain CI-only in this Box environment.
- Runtime remains OFF by default and was not enabled. No migration was applied to a live database, no production credentials or role grants were configured, and no deployment, key custody, KMS/HSM or automatic rotation was performed. Independent high-water custody, emergency compromised-root procedure, replicated/WORM root-store durability and production failover/restore remain outstanding.

## Stage 238 — Independent Root-Transition High-Water Witness Protocol

- Added a transport- and persistence-agnostic quorum-signed witness checkpoint protocol binding authority, strictly next witness generation/parent hash, exact root-transition terminal generation/hash, a 256-bit challenge nonce, issue/expiry times and a canonical checkpoint hash.
- Added domain-separated Ed25519 witness signing and verification. The verifier requires a distinct witness quorum from an out-of-band trusted roster, matching authority/key IDs, active key validity intervals, exact externally pinned witness parent and root-transition head, exact challenge nonce, a maximum five-minute checkpoint TTL and bounded clock skew. Roster/checkpoint size is capped at 32.
- Rejected checkpoints return no trusted hash; automatic mutation, replay, deletion and release remain false. The verifier never advances witness high-water state and never trusts a value read from the root-transition database as its independent expected pin.
- Focused Stage 238 suite: 15 passed. Full API suite: 88 files passed / 6 skipped (664 tests passed / 20 skipped); API lint: zero warnings/errors across 250 files; Web lint, API/Web production builds and diff check passed. PostgreSQL integration suites remain skipped locally because this Box has no PostgreSQL/Docker test services.
- This is a protocol/verifier only, not a deployed independent witness service. Network transport, independently administered witness operators, durable monotonic witness state, out-of-band roster/high-water custody, KMS/HSM, runtime integration, monitoring and failover are not implemented. No production DB, runtime or witness keys were accessed or changed.

## Stage 239 — Independent Recovery Root-Transition Witness Store

- Added a PostgreSQL adapter for Stage 238 quorum-signed checkpoints. Writes verify the signed witness quorum, authority, active key validity, exact challenge, canonical hash, externally supplied witness/root-transition pins and bounded time window before strict per-authority generation/parent CAS.
- Added repeatable-read history validation for contiguous checkpoint generations, parent links, canonical hashes, payload/column consistency, monotonic root-transition pins and terminal head agreement. Attestation hashing uses an explicit field order so PostgreSQL JSONB key normalization cannot alter hashes on reload. Challenge nonces and checkpoint hashes are unique per authority; exact persisted checkpoint replay is reconciled against its immutable payload before TTL freshness checks, including retries after expiry.
- Added Anchor Store migration `0006_independent_root_transition_witness_checkpoints.sql` with append-only checkpoint history, CAS head, SQL consistency guards, immutability triggers, fixed-search-path SECURITY DEFINER append function and PUBLIC privilege revocation.
- CI provisions a fourth isolated PostgreSQL 17 service on port 5436, distinct from the primary application DB and all governance trust stores. Three integration tests cover persistence/restart, replay both before and after expiry, stale CAS, tampered quorum and append-only constraints.
- Verification in Box after the JSONB canonicalization fix: Stage 238 verifier regression 16 passed; full API suite 88 files passed / 7 skipped (665 tests passed / 23 skipped); API lint zero warnings/errors across 252 files; Web lint and API/Web production builds passed; diff check passed. The first GitHub Actions run exercised the real PostgreSQL suite and exposed two hash mismatches caused by JSONB object-key ordering; the fix is covered by a property-order regression. A fresh CI PostgreSQL run is required because Box has no Docker/PostgreSQL service.
- This is a durable store adapter, not a deployed witness service: no HTTP/gRPC or mTLS transport, operator/roster provisioning, challenge issuer, monitoring, backup/failover or distributed consensus. Expected witness/root-transition high-water pins and trusted roster remain out-of-band caller inputs. Migration 0006 is not applied to production; no production DB, credentials, role grants, keys, KMS/HSM, runtime enablement or deployment.

## Stage 240 — Recovery Root-Transition Witness Runtime Integration

- Connected the Stage 239 durable witness checkpoint store to the opt-in Nest Recovery Governance runtime using a fourth PostgreSQL pool. Witness storage must use a distinct PostgreSQL server endpoint from roster history, anchor trust and root-transition history; production connections require certificate-verifying TLS.
- Enabled runtime configuration now requires `RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_DATABASE_URL`, `RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_EXPECTED_GENERATION`, `RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_EXPECTED_HEAD_HASH`, and `RECOVERY_GOVERNANCE_ROOT_TRANSITION_WITNESS_ROSTER_JSON`. The roster is out-of-band trusted public-key material, limited to 32 unique Ed25519 witnesses, constrained by the authority allowlist/quorum and checked for current validity.
- Added explicit caller-driven `appendRootTransitionWitnessCheckpoint()`: it requires exact independently configured witness/root high-water pins, verifies the complete root-transition chain before touching the witness store, then delegates challenge, signature quorum, freshness, canonical hash and CAS checks to the Stage 239 adapter. Caller-supplied replacement trust rosters are not accepted. External high-water configuration is never advanced automatically.
- Runtime remains OFF by default. No HTTP/gRPC/mTLS witness transport, witness operator service, challenge issuer, scheduler, production migration, role grant, live DB operation or deployment was added. Independent witness services/private keys and their durable monotonic state remain external prerequisites.
- Verification in Box: full API suite 88 files passed / 7 skipped (667 tests passed / 23 skipped); API lint zero warnings/errors across 252 files; Web lint, API/Web production builds, CSP hash and service-worker cache verification, and diff check passed. PostgreSQL integration suites remain CI-only in this Box environment; GitHub Actions CI #51916141693 passed on the Stage 240 branch and main CI #51933887923 passed after merge (40/40 steps).

## Stage 241 — Single-Use Root-Transition Witness Challenges

- Added migration `0007_single_use_root_transition_witness_challenges.sql` for an append-only challenge ledger in the separately administered witness database. Challenges bind authority, next witness generation/parent hash, root-transition generation/hash, a 256-bit nonce and a maximum five-minute issue/expiry window. SQL permits only one immutable transition from issued to consumed; deletion and truncation are blocked, and PUBLIC privileges are revoked.
- Added transactional challenge issuance with an advisory-lock/CAS recheck of the persisted witness head and monotonic root-transition pin. Runtime challenge issuance first verifies the complete root-transition history against the independently configured terminal pin and validates the persisted witness history against its independent generation/hash. Runtime issues a random 256-bit nonce with a two-minute lifetime.
- Checkpoint append now requires a matching, unexpired, unconsumed persisted challenge; the signed checkpoint issue/expiry window must exactly equal the persisted challenge window. Challenge consumption and checkpoint append occur in the same database transaction, so rejected signatures or failed inserts do not burn a valid challenge. Exact already-persisted checkpoint retries remain idempotent after challenge expiry; a challenge cannot authorize another checkpoint.
- Corrected root-transition witness progression so a checkpoint may attest a later verified root-transition generation while never rolling back; if the generation is unchanged, its hash must remain identical. Added integration coverage for forward progression and rollback rejection.
- The API remains an internal runtime service only: no public HTTP/gRPC endpoint, mTLS transport, independently operated witness signing service, private-key custody, automatic external high-water advancement, scheduler, or monitoring was added. Runtime remains disabled by default. Migration 0007 must follow migration 0006 on the dedicated witness database. It has not been applied to any live/production database; no production DB operation, role grant or deployment occurred. The append-only challenge ledger has no automated expiry cleanup/compaction yet, so retention and partitioning need separate governance before high-volume operation.
- Verification in Box: full API suite 88 files passed / 7 skipped (668 tests passed / 26 skipped); six PostgreSQL-backed witness-store integration tests are CI-only and skipped locally because Box has no PostgreSQL/Docker service. API lint zero warnings/errors across 252 files; Web lint; API/Web production builds; CSP hash and service-worker cache verification; and `git diff --check` passed. GitHub Actions CI #51935236209 passed all 40 steps; the PostgreSQL 17 witness-store integration suite applied migrations 0006 and 0007 and passed all six Stage 241 integration tests. CI full API suite: 91 files passed / 4 skipped (682 passed / 12 skipped).

## Stage 242 — Root-Transition Witness Challenge Archive Ledger

- Added a domain-separated SHA-256 archive-bundle protocol for expired witness challenges. Entries preserve the exact challenge authority/nonce, witness and root-transition pins, issue/expiry times, consume state and original recorded timestamp. Batches are ordered by unique nonce, bounded to 500 entries and chained by contiguous per-authority generation and parent hash.
- Added migration `0008_recovery_root_transition_witness_challenge_archives.sql`: append-only batch and item ledgers, per-authority archive head, unique challenge membership, source-row foreign keys, exact source-row matching and serialized CAS append. PUBLIC table/function privileges are revoked.
- Added `RecoveryRootTransitionWitnessChallengeArchivePostgresStore`. It copies expired, not-yet-archived challenges into bounded batches; subsequent batches continue the hash chain. Empty selections are NOOP. History reads verify every batch, archived item and still-retained source row, and require an independently supplied terminal generation/hash.
- Source challenges are deliberately retained. This stage does not delete, partition, expire-clean or compact the source table. Source deletion and compaction remain false in protocol decisions. The archive is in the same dedicated witness DB, not an independently administered WORM backup; external high-water custody and off-site export remain necessary.
- Verification in Box: full API suite 89 files passed / 7 skipped (674 passed / 30 skipped); focused protocol/runtime suite 37 passed; 10 PostgreSQL integration tests are skipped locally because Docker/PostgreSQL is unavailable. API lint zero warnings/errors across 255 files; Web lint; API/Web production builds; CSP hash and service-worker cache verification; `git diff --check` passed. CI validation pending.
- Migration 0008 has not been applied to any live/production database. No production DB operation, role grant, automatic archive job, scheduler, runtime enablement or deployment occurred.
