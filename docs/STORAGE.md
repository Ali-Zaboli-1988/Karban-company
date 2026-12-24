# فضای ذخیره‌سازی خصوصی و اسکن فایل‌ها

## معماری فعلی

فایل‌ها از مسیر API به‌صورت مستقیم به حافظه سرور آپلود نمی‌شوند. API یک upload intent با شناسه و کلید تصادفی و URL امضاشده کوتاه‌عمر صادر می‌کند. URL امضاشده PUT تا زمان انقضا از نظر S3 قابل استفاده مجدد است؛ بنابراین staging خصوصی، اعتبار کوتاه، تکمیل کنترل‌شده و lifecycle حذف staging ضروری هستند. جریان فعلی:

1. کاربر احراز هویت می‌شود و API مجوز مالکیت پروفایل یا عضویت در شرکت را کنترل می‌کند.
2. API نام فایل، پسوند، MIME اعلامی و اندازه حداکثر ۱۰ مگابایت را بررسی می‌کند و رکورد `private_files` با کلید staging تصادفی می‌سازد.
3. URL امضاشده PUT به‌طور پیش‌فرض ۵ دقیقه اعتبار دارد؛ مقدار آن از ۳۰ تا ۹۰۰ ثانیه قابل تنظیم است. `Content-Length`، `Content-Type` و metadataهای `fileid`، `ownerid` و `purpose` داخل امضا هستند؛ مرورگر باید هدرهای برگشتی API را بدون تغییر بفرستد.
4. در مرحله تکمیل، API اندازه، MIME، metadata، ETag و magic bytes واقعی فایل را دوباره بررسی می‌کند. فایل از staging به کلید خصوصی جدید کپی می‌شود؛ شرط ETag مانع کپی محتوای تغییرکرده در زمان انتقال است.
5. فایل خصوصی با ClamAV به‌صورت stream اسکن می‌شود. SHA-256 هنگام اسکن محاسبه و در دیتابیس ثبت می‌شود.
6. رزومه فقط پس از اسکن سالم فعال می‌شود. مدارک شرکت پس از اسکن سالم در صف بازبینی مدیر باقی می‌مانند و فقط با تصمیم ثبت‌شده مدیر به وضعیت approved می‌روند.
7. دریافت فایل از طریق URL امضاشده GET با اعتبار پیش‌فرض ۱۲۰ ثانیه (قابل تنظیم در بازه ۳۰ تا ۹۰۰ ثانیه) و `Content-Disposition: attachment` انجام می‌شود.

فایل‌ها هرگز با نام اصلی کاربر در کلید S3 ذخیره نمی‌شوند. کلیدهای staging و private شامل شناسه‌های تصادفی هستند؛ نام اصلی فقط در دیتابیس برای نمایش و نام دانلود نگهداری می‌شود.

لایه مصرف‌کننده اسکنر به قرارداد مستقل `FileScanner` و توکن تزریق `FILE_SCANNER` وابسته است؛ `ClamAvScannerService` فعلاً تنها adapter فعال است. `FileScanCoordinator` روی آن قرار دارد و با advisory lock نشست PostgreSQL، در کل deployment فقط یک اسکن فعال نگه می‌دارد؛ هر process نیز حداکثر یک درخواست منتظر در صف نگه می‌دارد. جریان S3 فقط پس از گرفتن نوبت و قفل سراسری باز می‌شود. سیگنال abort از deadline اسکن به درخواست S3 منتقل می‌شود؛ timeout یا خطای پروتکل، stream و درخواست فعال را cancel می‌کند. ظرفیت پر یا timeout قفل به پاسخ موقت عدم دسترسی منجر می‌شود و فایل در وضعیت غیرقابل‌دریافت/قرنطینه می‌ماند. افزودن موتور دیگری باید با پیاده‌سازی قرارداد، تست مستقل و تغییر binding در `StorageModule` انجام شود؛ fallback خودکار وجود ندارد.

## انواع مجاز

| کاربرد | فرمت‌ها | حداکثر اندازه |
|---|---|---:|
| رزومه کارجو | PDF | ۱۰ MiB |
| مدارک احراز شرکت | PDF، JPEG، PNG | ۱۰ MiB |

MIME ارسالی مرورگر به‌تنهایی قابل اعتماد نیست. API پسوند، هدر واقعی فایل، اندازه، metadata و نتیجه اسکن را بررسی می‌کند. این کنترل‌ها جایگزین اعتبارسنجی محتوایی سند یا تشخیص جعل مدرک نیستند؛ بررسی انسانی شرکت همچنان لازم است.

## متغیرهای محیطی

متغیرهای S3 را در فایل جداگانهٔ `.env.api` نگه دارید؛ الگوی آن `.env.api.example` است. در استقرار، این فایل با مجوز `600` ساخته می‌شود و فقط به سرویس API تزریق می‌شود. مقادیر خالی برای توسعه محلی مجازند؛ در Production شروع API به مقادیر معتبر نیاز دارد. هیچ‌یک از فایل‌های `.env` یا `.env.api` نباید وارد Git شوند.

- `S3_ENDPOINT`: آدرس HTTPS endpoint مربوط به S3-compatible provider.
- `S3_REGION`: منطقه امضای provider؛ مقدار `auto` فقط در صورتی که provider پشتیبانی کند.
- `S3_BUCKET`: bucket خصوصی و اختصاصی کاربان.
- `S3_ACCESS_KEY_ID` و `S3_SECRET_ACCESS_KEY`: کلید محدود به همین bucket؛ از کلید حساب اصلی/مدیریتی استفاده نکنید.
- `S3_FORCE_PATH_STYLE`: برای MinIO اغلب `true` و برای بسیاری از endpointهای مجازی-provider `false` است؛ مستندات provider را بررسی کنید.
- `S3_UPLOAD_URL_TTL_SECONDS`: پیش‌فرض ۳۰۰ ثانیه.
- `S3_DOWNLOAD_URL_TTL_SECONDS`: پیش‌فرض ۱۲۰ ثانیه.
- برای سازگاری Presigned PUT با Saku Cloud، سازندهٔ `S3Client` باید `requestChecksumCalculation: 'WHEN_REQUIRED'` داشته باشد؛ حالت پیش‌فرض SDK می‌تواند checksum اختیاری را به URL امضاشده اضافه کند و provider برای آن HTTP 400 برگرداند.
- `CLAMAV_HOST`, `CLAMAV_PORT`, `CLAMAV_TIMEOUT_MS`: دسترسی خصوصی API به daemon اسکن.
- `FILE_SCAN_QUEUE_LIMIT`: تعداد درخواست‌های منتظر برای هر process؛ پیش‌فرض ۱ و محدوده ۰ تا ۱۰. سقف اسکن فعال در کل deployment مستقل از تعداد replica برابر ۱ است.
- `FILE_SCAN_QUEUE_TIMEOUT_MS`: حداکثر انتظار در صف محلی؛ پیش‌فرض ۶۰ ثانیه.
- `FILE_SCAN_LOCK_TIMEOUT_MS` و `FILE_SCAN_LOCK_POLL_MS`: مهلت و فاصله تلاش برای گرفتن advisory lock سراسری PostgreSQL؛ پیش‌فرض‌ها ۶۰ ثانیه و ۲۵۰ میلی‌ثانیه.
- `PRIVATE_FILE_MAINTENANCE_ENABLED`: پیش‌فرض در Production برابر true و در محیط‌های دیگر false است؛ برای توقف اضطراری در Production می‌توان آن را صریحاً false کرد.
- `PRIVATE_FILE_MAINTENANCE_INTERVAL_MS`: فاصله اجرای job؛ پیش‌فرض ۹۰۰۰۰۰ میلی‌ثانیه (۱۵ دقیقه)، محدوده معتبر ۱ دقیقه تا ۲۴ ساعت.

در Production، تنظیم S3 اجباری است و endpoint باید HTTPS باشد. `S3_REQUIRED=false` این الزام را در Production غیرفعال نمی‌کند. مقادیر `REPLACE_WITH_...` credential معتبر محسوب نمی‌شوند.

## الزامات bucket و IAM

این تنظیمات را در پنل provider یا با ابزار مدیریت همان provider انجام دهید؛ صرفاً مقداردهی `.env` bucket را امن نمی‌کند:

- تمام گزینه‌های Public Access و public ACL را خاموش کنید. هیچ policy عمومی `GetObject` یا `PutObject` وجود نداشته باشد.
- برای API فقط مجوزهای لازم روی همین bucket را بدهید: `HeadBucket` برای health check، `ListBucket` محدود به prefixهای `staging/` و `private/` برای reconciliation (`ListObjectsV2`)، `GetObject` برای HEAD/اسکن/copy source، `PutObject` برای upload و copy destination، و `DeleteObject` برای پاک‌سازی staging و فایل‌های جایگزین/آلوده. دسترسی `ListBucket` نباید به bucketهای دیگر گسترش یابد.
- از کلید مستقل staging/production استفاده کنید؛ دسترسی مدیریتی حساب provider را در API قرار ندهید.
- رمزنگاری at-rest سمت provider را فعال کنید؛ اگر provider قابلیت versioning یا retention lock دارد، آن را با سیاست حذف/نگهداری حقوقی هماهنگ کنید.
- lifecycle rule برای حذف خودکار `staging/` پس از ۱ روز تنظیم کنید و multipart uploadهای ناقص را نیز abort کنید. این rule جایگزین پاک‌سازی metadata در دیتابیس نیست.
- دسترسی عمومی به پورت S3 یا MinIO ندهید؛ API از طریق TLS endpoint خصوصی/قابل‌دسترسی به provider وصل شود.

## CORS برای آپلود مستقیم مرورگر

Origin باید دقیقاً با دامنه واقعی فرانت‌اند برابر باشد؛ از wildcard origin استفاده نکنید. نمونه سیاست مفهومی (ساختار JSON و syntax دقیق را با provider تطبیق دهید):

```json
[
  {
    "AllowedOrigins": ["https://karban.example"],
    "AllowedMethods": ["PUT"],
    "AllowedHeaders": ["Content-Type", "x-amz-meta-fileid", "x-amz-meta-ownerid", "x-amz-meta-purpose"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 300
  }
]
```

مرورگر باید هدرهای اعلام‌شده در upload intent را عیناً ارسال کند. اگر provider در preflight هدر دیگری درخواست کرد، فقط همان هدر لازم را اضافه کنید و از `*` برای origin استفاده نکنید. تغییر Content-Type یا metadata پس از صدور URL باعث شکست امضا می‌شود.

## ClamAV و شبکه

Docker Compose از image رسمی `clamav/clamav:1.5_base` با volume پایدار signature database روی دو شبکه `internal` و `clamav-egress` استفاده می‌کند. شبکه `clamav-egress` فقط برای خروجی FreshClam به mirrorهای امضا است و هیچ سرویس دیگری به آن متصل نیست؛ با `gw_priority: 1` مسیر پیش‌فرض خروجی ClamAV از همین شبکه انتخاب می‌شود. API نیز روی `internal` برای DB و روی `edge` با `gw_priority: 1` برای ارتباط خروجی کنترل‌شده با S3/SMTP و ارتباط با web قرار دارد؛ ترافیک ClamAV از API فقط روی `internal` می‌گذرد. این قابلیت به Docker Compose نسخه ۲.۳۳.۱ یا جدیدتر نیاز دارد. image نوع `base` بدون signatureهای ازپیش‌بارگذاری‌شده است؛ volume باعث می‌شود FreshClam پایگاه امضا را یک‌بار دریافت و سپس به‌روزرسانی کند. شبکه egress باید خروجی HTTPS/DNS به mirrorهای رسمی FreshClam را مجاز کند؛ شبکه `internal` به‌تنهایی برای این کار کافی نیست. healthcheck از اسکریپت رسمی `clamdcheck.sh` همان image استفاده می‌کند؛ `start_period` سه‌دقیقه‌ای برای دریافت اولیه database در نظر گرفته شده است. پورت TCP/3310 نباید روی host یا اینترنت publish شود. API از `zPING` برای readiness (پاسخ صحیح daemon برابر `PONG` است) و `zINSTREAM` برای اسکن stream استفاده می‌کند. GitHub Actions سرویس واقعی `clamav/clamav:1.5_base` را بالا می‌آورد و اسکریپت integration اتصال، تشخیص stream سالم و شناسایی امضای استاندارد EICAR را بررسی می‌کند؛ این آزمون در CI است و به معنی استقرار یا پیکربندی daemon در Production نیست. اگر scanner حاضر نباشد یا scan timeout/error رخ دهد، upload فعال نمی‌شود یا فایل در وضعیت غیرقابل‌دریافت باقی می‌ماند.

طبق راهنمای رسمی ClamAV، برای daemon حدود ۴ گیگابایت RAM در نظر بگیرید؛ ۲ گیگابایت ممکن است کافی نباشد. ظرفیت VPS را پیش از deploy بررسی کنید و فشار حافظه هنگام reload روزانه signature database را نیز لحاظ کنید. دریافت اولیه database و healthcheck ممکن است چند دقیقه زمان ببرد. به‌روزرسانی signature database و وضعیت daemon باید مانیتور شود.

## مجوزهای دسترسی فایل

- کارجو فقط رزومه فعال حساب خودش را می‌تواند فهرست/دانلود کند.
- کارفرما فقط پس از ارسال درخواست به آگهی شرکت خودش و فقط وقتی کارجو گزینه اشتراک رزومه را صریحاً فعال کرده باشد، لینک دانلود رزومه دریافت می‌کند.
- `isPublic` بودن پروفایل به‌تنهایی به معنی اجازه دانلود رزومه نیست.
- اعضای شرکت به مدارک همان شرکت دسترسی دارند؛ مدیران مجاز کاربان برای بازبینی شرکت به مدارک سالم دسترسی دارند.
- هر لینک دانلود فقط ۱۲۰ ثانیه اعتبار دارد. لینک امضاشده تا زمان انقضا bearer credential است؛ آن را log یا در پیام عمومی منتشر نکنید.

## پاک‌سازی و نگهداری

- `PrivateFilesMaintenanceService` در Production به‌صورت پیش‌فرض فعال است؛ در محیط‌های غیر Production غیرفعال می‌ماند مگر با `PRIVATE_FILE_MAINTENANCE_ENABLED=true` صریحاً فعال شود. فاصله پیش‌فرض اجرا ۱۵ دقیقه و از طریق `PRIVATE_FILE_MAINTENANCE_INTERVAL_MS` قابل تنظیم است (۱ دقیقه تا ۲۴ ساعت).
- هر نوبت حداکثر ۵۰ رکورد منقضی و یک صفحهٔ حداکثر ۱۰۰تایی از هر prefix را به‌صورت ترتیبی پردازش می‌کند تا فشار حافظه/شبکه کنترل شود. updateهای شرطی DB از حذف فایل در صورت ازدست‌رفتن race جلوگیری می‌کنند. قفل `pg_try_advisory_xact_lock` برای هر prefix از اجرای هم‌زمان reconciliation در چند replica جلوگیری می‌کند؛ replica دیگر آن prefix را به چرخهٔ بعد واگذار می‌کند.
- رکوردهای `scanning` که بیش از ۱۰ دقیقه بدون تغییر مانده‌اند به `failed` برمی‌گردند؛ object قرنطینه‌شده حذف یا فعال نمی‌شود و درخواست می‌تواند دوباره تکمیل/اسکن شود. این حاشیه از timeout حداکثر ۱۲۰ ثانیه‌ای scanner بیشتر است.
- `upload_pending` منقضی پس از بررسی شرطی به `rejected`/`failed` تغییر می‌کند و حذف staging آن best-effort انجام می‌شود. شکست حذف فقط هشدار بدون افشای object key ثبت می‌کند؛ lifecycle rule در bucket باید `staging/` را حداکثر پس از یک روز پاک کند.
- Reconciliation در هر نوبت یک صفحه حداکثر ۱۰۰تایی از هر prefix مدیریت‌شدهٔ `staging/` و `private/` فهرست می‌کند. cursor هر prefix در جدول `private_file_maintenance_state` ذخیره می‌شود؛ بنابراین بعد از restart از صفحهٔ ثبت‌شده ادامه پیدا می‌کند. قفل advisory تراکنشی PostgreSQL در هر prefix، فهرست‌برداری و حداکثر دو حذف staging همان صفحه را بین replicaها serialize می‌کند. cursor و نتیجهٔ همان صفحه در یک تراکنش DB ثبت می‌شوند تا در صورت شکست، صفحه دوباره بررسی شود. اگر provider token ذخیره‌شده را با خطای `InvalidToken` یا `InvalidArgument` رد کند، همان prefix یک‌بار از صفحهٔ اول شروع می‌شود و cursor تازه ذخیره خواهد شد.
- کلیدهای موجود در `private_files.staging_object_key` و `private_files.object_key` مرجع محسوب می‌شوند؛ برای `private/` همچنین `candidate_profiles.resume_object_key` و `companies.logo_object_key` محافظت می‌شوند تا رزومه یا لوگوی legacy بدون رکورد فایل orphan تشخیص داده نشود.
- فقط objectهایی که `LastModified` آن‌ها دست‌کم ۲۴ ساعت قدیمی است وارد شمارش candidate می‌شوند. تاریخ نامشخص و objectهای جدید صرفاً شمارش و کنار گذاشته می‌شوند. خروجی جداگانه orphan staging، staging باقی‌مانده برای رکوردهای تکمیل‌شده، orphan private، فایل‌های rejected/deleted نیازمند retention و legacy referenceهای محافظت‌شده را گزارش می‌کند.
- **پاک‌سازی خودکار فقط برای orphanهای `staging/` فعال است.** object باید حداقل ۲۴ ساعت عمر داشته باشد، تاریخ معتبر داشته باشد، هیچ ارجاعی در `private_files.staging_object_key` نداشته باشد و دقیقاً با قالب کلید تولیدی Karban (`staging/{purpose}/{owner UUID}/{file UUID}`) منطبق باشد. قبل از هر حذف، همان کلید دوباره در DB بررسی و رویداد audit با SHA-256 کلید (بدون ثبت خود کلید) ثبت می‌شود؛ شکست ثبت audit مانع حذف است. حداکثر دو object در هر صفحه حذف می‌شوند. اگر candidateهای بیشتری باقی باشند و حذف‌ها موفق شوند، cursor روی همان صفحه می‌ماند؛ در صورت شکست حذف، cursor جلو می‌رود تا یک کلید خراب باعث گرسنگی بقیه صفحه نشود و آن کلید در چرخهٔ بعدی دوباره بررسی می‌شود. شکست audit تکمیلی پس از حذف، رویداد intent پیش از حذف را حفظ می‌کند. حذف idempotent است و خطاها با شمارنده و log بدون افشای object key ثبت می‌شوند.
- **هیچ objectی از `private/` در reconciliation حذف نمی‌شود.** orphan private، فایل‌های rejected/deleted و legacy referenceها فقط گزارش می‌شوند. حذف خودکار private object تنها پس از تصویب retention، inventory کامل و پایدار، بررسی دوبارهٔ DB درست قبل از حذف و آزمون restore/rollback قابل اضافه‌شدن است.
- اسناد سالم در انتظار بازبینی و رزومه‌های فعال خودکار حذف نمی‌شوند. حذف حساب یا شرکت تا زمان پیاده‌سازی و اثبات purge امن object storage نباید cascade شود؛ سیاست حذف حساب و چرخه نگهداری باید همراه با سرویس پاک‌سازی تکمیل شود.

## وضعیت آزمون فعلی

- Unit tests مربوط به اعتبارسنجی پیکربندی S3، TTLها و امضای Content-Length/Content-Type/metadata اجرا شده‌اند. یک آزمون integration پروتکل HTTP نیز درخواست‌های امضاشدهٔ واقعی AWS SDK برای `ListObjectsV2` و `DeleteObject` را به یک S3 test server محلی می‌فرستد؛ این آزمون رفتار SDK/HTTP را پوشش می‌دهد، نه سازگاری کامل یک provider واقعی یا bucket عملیاتی.
- Production readiness در صورت نبود S3 یا ClamAV یا عدم پاسخ‌گویی آن‌ها fail-closed می‌شود؛ در development این وابستگی‌ها اختیاری‌اند.
- Unit tests مربوط به پروتکل ClamAV با یک سرور TCP آزمایشی (fake daemon) اجرا می‌شوند. علاوه بر آن، GitHub Actions با image واقعی `clamav/clamav:1.5_base` اتصال TCP و `zPING`/`PONG`، اسکن stream سالم و تشخیص امضای EICAR را آزمایش می‌کند؛ اجرای این integration test در Run #48 موفق شد.
- Migrationهای `0007_private_files.sql` تا `0017_moderation_reports_appeals.sql` در مخزن موجودند. Migration `0011_private_file_maintenance_state.sql` جدول پایدار cursorهای reconciliation، Migration `0012_privileged_user_mfa.sql` جداول/فیلدهای MFA و Migration `0013_support_ticket_messages.sql` تاریخچه پیام‌های پشتیبانی و backfill پیام‌های اولیه را اضافه می‌کند؛ Migration `0014_expiry_maintenance_indexes.sql` indexهای زمان انقضا و اصلاح مهلت انتشار آگهی را اضافه می‌کند؛ Migration `0015_saved_searches.sql` جدول جستجوهای ذخیره‌شده و lease/cursor اعلان ایمیلی را اضافه می‌کند؛ Migration `0016_interview_appointments.sql` مصاحبه‌ها، status workflow و index جلوگیری از بیش از یک مصاحبه فعال برای هر درخواست را اضافه می‌کند؛ Migration `0017_moderation_reports_appeals.sql` هدف polymorphic گزارش‌ها، صف اعتراض، metadata اقدام نظارتی و فیلدهای مخفی‌سازی پیام/پروفایل را اضافه می‌کند. اجرای migrationها در CI روی PostgreSQL واقعی آزمایش می‌شود؛ هیچ migrationی روی VPS یا دیتابیس Production اجرا نشده است و پیش از استقرار باید وضعیت migration مقصد جداگانه بررسی و سپس با برنامهٔ پشتیبان‌گیری اجرا شود.
- **اتصال واقعی S3 در Saku Cloud با bucket خصوصی `karban-storage-test-20261224` آزمایش شد:** `HeadBucket` با HTTP 200، آپلود، `HeadObject`، `CopyObject` با شرط ETag و `MetadataDirective=REPLACE`، دریافت خصوصی، رد دریافت ناشناس با HTTP 403 و حذف/تأیید نبودن objectهای آزمایشی همگی موفق شدند. هیچ دادهٔ کاربری در این آزمون استفاده نشد و bucket پس از cleanup خالی بود.
- **Lifecycle در bucket واقعی Saku تنظیم و از پنل تأیید شد:** فقط prefix `staging/` پس از ۱ روز منقضی می‌شود؛ هیچ قاعده‌ای برای `private/` وجود ندارد. **CORS هنوز تنظیم نشده است** و پس از مشخص‌شدن origin واقعی فرانت‌اند باید فقط برای همان origin و هدرهای لازم PUT تنظیم شود؛ از wildcard استفاده نشود.
- daemon واقعی ClamAV فقط در CI آزمایش شده و هنوز در محیط staging/Production مستقر نیست. انتقال کامل یک PDF از مرورگر تا API، اسکن ClamAV، فعال‌سازی رزومه و دانلود نهایی هنوز در staging انجام نشده است.


## دوره‌های نگهداری مرتبط با پایگاه داده

- `JobsMaintenanceService` در Production به‌صورت پیش‌فرض هر ۱۵ دقیقه اجرا می‌شود؛ حداکثر ۵ batch با اندازه پیش‌فرض ۵۰. انقضای آگهی از زمان انتشار تأییدشده آغاز می‌شود و تغییر وضعیت، اعلان و audit در یک transaction انجام می‌شود.
- `AuthMaintenanceService` در Production به‌صورت پیش‌فرض هر ۶ ساعت اجرا می‌شود؛ رکوردهای refresh session، email verification، password reset و MFA challenge فقط پس از ۳۰ روز از زمان expiry و در batch محدود حذف می‌شوند.
- `SavedSearchesMaintenanceService` در Production به‌صورت پیش‌فرض هر ۱ ساعت، حداکثر ۲۰ جستجو را پردازش می‌کند؛ lease پانزده‌دقیقه‌ای و cursor `(published_at, job_id)` مانع ارسال هم‌زمان replicaها و جاافتادن batchها می‌شود. ایمیل فقط برای حساب active با نقش candidate و نشانی تأییدشده ارسال می‌شود.
- هر دو سرویس با `FOR UPDATE SKIP LOCKED` بین replicaها هماهنگ می‌شوند. این تغییرات فقط در repo و CI هستند؛ هیچ migration یا scheduler روی VPS/Production اجرا نشده است.
