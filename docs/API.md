# راهنمای API کاربان

پیشوند API برابر /api/v1 است. JSON با UTF-8 ارسال می‌شود. در مسیرهای محافظت‌شده، Access JWT در Authorization Bearer قرار می‌گیرد. Refresh Token فقط در کوکی HttpOnly است.

## پاسخ‌ها و خطاها

- پاسخ موفق: JSON با ساختار مشخص همان endpoint.
- اعتبارسنجی: HTTP 400.
- نشست نامعتبر/منقضی: HTTP 401.
- نقش یا مالکیت نامعتبر: HTTP 403.
- منبع پیدا نشد: HTTP 404.
- تعارض وضعیت یا درخواست تکراری: HTTP 409.
- محدودیت نرخ: HTTP 429.
- خطای غیرمنتظره: HTTP 500 بدون جزئیات داخلی.

## Auth

### POST /auth/register
Body:
- email
- password
- role: candidate | employer
- fullName فقط برای candidate
- phone اختیاری

گذرواژه حداقل ۱۲ کاراکتر است. در Development، توکن آزمایشی برای تأیید برگردانده می‌شود؛ در Production، لینک از طریق SMTP ارسال می‌شود.

### POST /auth/verify-email
Body: { token }

### POST /auth/resend-verification
Body: { email }
پاسخ عمومی برای جلوگیری از افشای وجود یا عدم وجود حساب.

### POST /auth/login
Body: { email, password }
خروجی: accessToken و user؛ refresh cookie به‌صورت HttpOnly تنظیم می‌شود.

### POST /auth/refresh و POST /auth/logout
بدون ارسال refresh token در JSON؛ کوکی باید همراه درخواست ارسال شود.

## Candidate

- GET/PATCH /candidates/me
- PUT /candidates/me/skills — { skillIds: string[] }

نمایش عمومی پروفایل پیش‌فرض false است. حقوق مورد انتظار و اطلاعات خصوصی نباید در endpoint عمومی قرار بگیرند.

## Company

- POST /companies — ایجاد شرکت
- GET/PATCH /companies/me — مشاهده/ویرایش شرکت

شرکت جدید در وضعیت pending قرار می‌گیرد و باید توسط مدیر بازبینی شود.

## Jobs

### GET /jobs
Query:
- q
- city
- employmentType: full_time | part_time | contract | freelance | internship
- workplaceMode: onsite | hybrid | remote
- categoryId
- skillId
- page (1..100)
- limit (1..50)

فقط آگهی published و منقضی‌نشده برگردانده می‌شود.

### POST /jobs
Employer only. آگهی جدید با status=pending_review ثبت می‌شود.
فیلدها: title، description، requirements، benefits، employmentType، workplaceMode، city، province، categoryId، salaryMinRial، salaryMaxRial، salaryIsNegotiable، experienceMinYears، skillIds.

### GET /jobs/:slug
جزئیات آگهی منتشرشده و مهارت‌های لازم.

### سایر مسیرها
- GET /jobs/mine — employer
- GET /jobs/saved — candidate
- GET /jobs/recommended — candidate
- POST/DELETE /jobs/:id/save — candidate
- POST /jobs/:id/applications — candidate

## Applications

- GET /applications/me — candidate
- GET /employer/dashboard/stats — آمار تجمیعی آگهی‌ها، بازدیدها، وضعیت درخواست‌ها، ۵ درخواست اخیر و ۵ آگهی پربازدید؛ فقط عضو شرکت
- GET /employer/applications?jobId=UUID — employer عضو شرکت مالک آگهی
- PATCH /applications/:id/status — employer
- PATCH /applications/:id/withdraw — candidate

State machine:
submitted → viewed → shortlisted → interview → offered → hired
از وضعیت‌های غیرنهایی امکان rejected/withdrawn طبق قواعد سرویس وجود دارد. وضعیت hired/rejected/withdrawn نهایی است.

## Messaging

- GET /conversations
- GET /conversations/:id/messages
- POST /conversations/:id/messages — body: { body }
- PATCH /conversations/:id/read

فقط اعضای conversation دسترسی دارند. سقف متن پیام ۵۰۰۰ کاراکتر و محدودیت نرخ ارسال فعال است.

## Taxonomy / Notifications / Support / Reports

- GET /categories
- GET /skills?q=&categoryId=
- GET /notifications
- PATCH /notifications/:id/read
- POST /reports — دقیقاً یکی از jobId یا companyId
- POST /support/tickets
- GET /support/tickets/me
- GET /support/tickets/:id/messages — فقط مالک تیکت؛ ۲۰۰ پیام اخیر
- POST /support/tickets/:id/messages — پاسخ کاربر؛ تیکت resolved دوباره باز می‌شود و closed قابل پاسخ نیست.

## Admin

- GET /admin/overview
- GET /admin/taxonomy/categories — همه دسته‌ها، شامل موارد غیرفعال
- POST /admin/taxonomy/categories — { name, slug, parentId?, sortOrder? }
- PATCH /admin/taxonomy/categories/:id — { name?, slug?, sortOrder?, isActive? }
- GET /admin/taxonomy/skills — مهارت‌ها و وضعیت دسته مرتبط
- POST /admin/taxonomy/skills — { name, categoryId? }
- PATCH /admin/taxonomy/skills/:id — { name?, categoryId?: UUID | null, isActive? }
- GET /admin/jobs/pending
- PATCH /admin/jobs/:id/review — { action: approve | reject, reason? }
- GET /admin/companies/pending
- PATCH /admin/companies/:id/review — { status: verified | rejected, note? }
- GET /admin/reports
- PATCH /admin/reports/:id — { status: reviewed | dismissed }
- GET /admin/support/tickets — حداکثر ۱۰۰ تیکت فعال؛ support فقط تیکت‌های بدون مسئول یا تخصیص‌یافته به خودش را می‌بیند، admin همه را
- GET /admin/support/tickets/:id/messages — تاریخچه؛ support فقط تیکت‌های مجاز خودش/صف را می‌بیند، admin همه را
- POST /admin/support/tickets/:id/claim — تخصیص به خود؛ فقط admin می‌تواند تخصیص همکار دیگر را جابه‌جا کند
- POST /admin/support/tickets/:id/messages — پاسخ staff؛ فقط مسئول فعلی تیکت
- PATCH /admin/support/tickets/:id — { status: open | in_progress | resolved | closed }

مسیرهای مدیریتی عادی به نقش admin نیاز دارند؛ صف و گفت‌وگوی `/admin/support/tickets` برای admin و support است. مسیرهای `/support/tickets/:id/messages` فقط مالک تیکت را می‌پذیرند. تخصیص، تغییر وضعیت و پاسخ staff در audit_logs ثبت می‌شوند. دسته و مهارت حذف فیزیکی نمی‌شوند؛ غیرفعال‌سازی، ارتباط‌های تاریخی آگهی و پروفایل را حفظ می‌کند.


مهلت انتشار آگهی پس از تأیید مدیر ۳۰ روز است. آگهی‌های منقضی از جستجوی عمومی حذف می‌شوند و maintenance job وضعیت آن‌ها را به `expired` تغییر می‌دهد.


### Saved searches (candidate only)

- GET /saved-searches — جستجوهای ذخیره‌شده حساب جاری
- POST /saved-searches — ذخیره نام و فیلترهای جستجو؛ حداقل یک فیلتر لازم است و هر کارجو حداکثر ۲۰ جستجو دارد
- PATCH /saved-searches/:id — تغییر نام، فیلترها یا وضعیت اعلان ایمیلی
- DELETE /saved-searches/:id — حذف جستجوی متعلق به کاربر

اعلان ایمیلی به‌صورت digest دوره‌ای برای ایمیل تأییدشده ارسال می‌شود؛ جستجوهای غیرفعال/حذف‌شده در صف پردازش باقی نمی‌مانند.


### Health and status

- GET /health — liveness ساده API
- GET /health/ready — readiness برای orchestration؛ فقط `status: ready` برمی‌گرداند و جزئیات dependencyها را افشا نمی‌کند
- GET /health/status — وضعیت عمومی تجمیعی `operational` یا `degraded` همراه زمان بررسی؛ DB، Redis، S3 و ClamAV را در پشت صحنه بررسی می‌کند اما جزئیات dependencyها را افشا نمی‌کند؛ نتیجه ۳۰ ثانیه cache می‌شود
- صفحه عمومی: `/status` در وب، با بررسی خودکار هر ۶۰ ثانیه


### Interview appointments

- GET /appointments/me — زمان‌های مصاحبه کارجو
- GET /employer/appointments — زمان‌های مصاحبه شرکت‌های عضو کارفرما
- POST /employer/applications/:applicationId/appointments — پیشنهاد زمان مصاحبه (فقط درخواست shortlist/interview)
- PATCH /appointments/:id/respond — پذیرش یا رد پیشنهاد توسط کارجو
- PATCH /appointments/:id/cancel — لغو مصاحبه پذیرفته‌شده توسط کارجو
- PATCH /employer/appointments/:id/cancel — لغو توسط عضو مجاز شرکت
- PATCH /employer/appointments/:id/complete — تکمیل پس از پایان مدت جلسه

زمان‌بندی بین ۳۰ دقیقه تا ۹۰ روز آینده، مدت ۱۵ تا ۱۸۰ دقیقه و لینک جلسه فقط HTTPS است. قفل ردیف کارجو/شرکت و بررسی بازه زمانی از تداخل مصاحبه‌ها جلوگیری می‌کند؛ رد/لغو/تکمیل، امکان برنامه‌ریزی مجدد را باز می‌کند.
