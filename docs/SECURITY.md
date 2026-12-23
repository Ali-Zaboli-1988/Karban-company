# امنیت کاربان — Threat Model و کنترل‌ها

## دارایی‌های حساس
- حساب‌ها و نشست‌ها.
- ایمیل و شماره موبایل.
- رزومه و اطلاعات حرفه‌ای.
- مدارک شرکت.
- درخواست استخدام و پیام‌ها.
- سوابق بازبینی و گزارش تخلف.
- secrets مربوط به JWT، SMTP، DB و providerها.

## مرزهای اعتماد
1. Browser: غیرقابل‌اعتماد؛ همه ورودی‌ها باید دوباره در API اعتبارسنجی شوند.
2. Nginx: ورودی عمومی؛ TLS و محدودیت اندازه/زمان.
3. NestJS: نقطه اعمال مجوز و validation.
4. PostgreSQL: شبکه داخلی و حداقل privilege.
5. Redis: شبکه داخلی؛ برای rate limiting توزیع‌شده و داده‌های موقت؛ PostgreSQL منبع حقیقت باقی می‌ماند.
6. S3: bucket خصوصی؛ فایل عمومی فقط با تصمیم محصولی و بدون اطلاعات شخصی.

## کنترل‌های پیاده‌سازی‌شده
- Argon2id برای گذرواژه.
- Access JWT کوتاه‌عمر و Refresh Cookie HttpOnly.
- Refresh token به‌صورت hash در DB و rotation تک‌مصرف.
- بازیابی گذرواژه با توکن تصادفی ۳۲ بایتی؛ فقط SHA-256 توکن در DB ذخیره می‌شود، اعتبار ۳۰ دقیقه و مصرف یک‌باره دارد؛ مقدار خام فقط در محیط‌های صریحاً `development` و `test` برای smoke test بازگردانده می‌شود.
- تأیید ایمیل و بازیابی گذرواژه در transaction ابتدا ردیف کاربر را با `FOR UPDATE` قفل و وضعیت حساب را دوباره بررسی می‌کنند؛ تأیید ایمیل فقط حساب `pending` و تأییدنشده را فعال می‌کند و بازیابی فقط برای حساب `active` و تأییدشده مجاز است. مصرف توکن و تغییر حساب اتمیک‌اند؛ شکست هر شرط، transaction را rollback می‌کند. ارسال مجدد تأیید و درخواست بازیابی نیز زیر همان قفل وضعیت/توکن‌های قبلی را دوباره بررسی می‌کنند؛ cooldown بازیابی داخل transaction است تا درخواست‌های هم‌زمان نتوانند چند توکن فعال بسازند.
- درخواست بازیابی برای ایمیل‌های موجود و ناموجود پاسخ یکسان دارد؛ محدودیت نرخ IP و cooldown حساب اعمال می‌شود.
- پس از تغییر گذرواژه، تمام refresh sessionها در همان تراکنش باطل و رویداد امنیتی ثبت می‌شود؛ access tokenهای قبلی نیز به‌واسطه بررسی session رد می‌شوند.
- Replay detection و لغو نشست‌های فعال.
- migrationهای دیتابیس با PostgreSQL advisory lock سراسری serialize می‌شوند؛ هر migration در transaction مستقل است و failure در rollback یا unlock باعث discard شدن connection می‌شود.
- بازبینی آگهی با قفل ردیف برای آگهی و شرکت در یک تراکنش انجام می‌شود؛ status update و audit فقط در صورت موفقیت هر دو commit می‌شوند. تغییر وضعیت گزارش و تیکت نیز با audit در یک تراکنش ثبت می‌شود.
- تغییر وضعیت درخواست استخدام و انصراف کارجو، ردیف درخواست را قفل و وضعیت قبلی را در update شرط می‌گذارند؛ اعلان فقط پس از update موفق و در همان تراکنش ایجاد می‌شود. ثبت درخواست جدید نیز وضعیت انتشار آگهی و تأیید شرکت را زیر قفل ردیف داخل تراکنش دوباره بررسی می‌کند.
- Role guards برای نقش‌ها؛ endpointهای صف تیکت به نقش‌های admin و support دسترسی دارند و سایر endpointهای پنل مدیریت فقط برای admin هستند.
- مالک تیکت فقط گفت‌وگوی تیکت خودش را می‌خواند/پاسخ می‌دهد؛ صف support فقط تیکت‌های بدون مسئول یا تخصیص‌یافته به همان کارشناس را نشان می‌دهد. claim و تغییر وضعیت با row lock انجام می‌شوند؛ کارشناس نمی‌تواند تیکت همکار را تصاحب یا پاسخ دهد و فقط admin می‌تواند تخصیص را جابه‌جا کند. پیام‌ها append-only هستند و متن کامل پیام وارد audit log نمی‌شود.
- DTO validation با whitelist و رد فیلدهای ناشناخته.
- UUID parsing در مسیرهای حساس.
- Rate limit برای ثبت‌نام، ورود، verify، پیام، گزارش و تیکت.
- Helmet و CORS با origin مشخص.
- کانتینر Web نباید فایل کامل `.env` را از طریق `env_file` دریافت کند؛ فقط `NODE_ENV`، `PORT`، `API_INTERNAL_URL`، `NEXT_PUBLIC_API_BASE_URL` و `WEB_CSP_CONNECT_ORIGINS` به آن تزریق می‌شوند. کلیدهای DB، Redis، SMTP و Object Storage فقط در سرویس‌هایی قرار می‌گیرند که به آن‌ها نیاز دارند؛ CI allowlist متغیرهای محیطی Web را کنترل می‌کند.
- Express در Production فقط یک hop پراکسی را با `trust proxy=1` می‌پذیرد؛ این تنظیم با مسیر عمومی Browser → Nginx → API هماهنگ است و فقط تا وقتی معتبر می‌ماند که API مستقیماً روی host/public port منتشر نشود و Nginx تنها ورودی عمومی باشد. اگر مسیر پراکسی یا تعداد hopها تغییر کرد، trust proxy باید دوباره محدود و آزموده شود. درخواست‌های server-to-server از Web به API به‌صورت پیش‌فرض IP پراکسی داخلی Web را خواهند داشت؛ Nginx در هر دو کانفیگ HTTP و HTTPS باید `X-Forwarded-For` را با `$remote_addr` بازنویسی کند، نه `$proxy_add_x_forwarded_for`؛ چون API فقط یک hop را مورد اعتماد می‌داند و append کردن هدر ورودی می‌تواند IP جعلی را در سمت چپ زنجیره باقی بگذارد.
- API از Helmet با تنظیمات پیش‌فرض استفاده می‌کند؛ Web اکنون سیاست آزمایشی `Content-Security-Policy-Report-Only` را از Next.js Proxy ارسال می‌کند و Nginx سیاست CSP جداگانه‌ای اضافه نمی‌کند. سیاست هنوز enforce نشده و پیش از Production باید گزارش‌های مرورگر و اتصال‌های واقعی Object Storage در staging بررسی شوند؛ enforce فقط با سیاست حداقلی و بدون `unsafe-inline` و `unsafe-eval` مجاز است.
- Inventory کد Web برای CSP: `next/script`، اسکریپت خارجی، `dangerouslySetInnerHTML` و تزریق HTML/اسکریپت توسط برنامه پیدا نشد؛ فونت‌ها bundle محلی‌اند و درخواست‌های عادی مرورگر به API از مسیر هم‌مبدأ `/api/v1` عبور می‌کنند. آپلود فایل از مرورگر به URL امضاشده‌ای انجام می‌شود که API برمی‌گرداند؛ بنابراین `connect-src` باید فقط originهای دقیق HTTPS تعریف‌شده در `WEB_CSP_CONNECT_ORIGINS` را نیز مجاز کند، نه wildcard دامنه‌های ابری. لینک جلسهٔ واردشده توسط کاربر صرفاً داده است و به‌خودی‌خود منبع بارگذاری مرورگر نیست.
- SQL parameterization از طریق Drizzle.
- Audit log برای اقدامات مدیریتی.
- Candidate profile private by default.
- رزومه private جدا از پروفایل عمومی است؛ رضایت اشتراک با کارفرمایان پیش‌فرض false و مستقل از `isPublic` است؛ فقط برای درخواست همان شرکت لینک امضاشده کوتاه‌عمر صادر می‌شود.
- فایل‌ها با کلید staging/private تصادفی، محدودیت ۱۰ MiB، allowlist، بررسی Content-Length/Content-Type/metadata/ETag و magic bytes پردازش می‌شوند.
- URLهای PUT/GET امضاشده کوتاه‌عمر هستند؛ Content-Length، Content-Type و metadataهای مالک/هدف در PUT signature امضا می‌شوند.
- ClamAV با `zPING` و `zINSTREAM` روی شبکه داخلی استفاده می‌شود؛ `FileScanCoordinator` با PostgreSQL advisory session lock اسکن را در کل deployment به یک stream هم‌زمان محدود می‌کند؛ صف محلی محدود است و در اشباع یا timeout، fail-closed انجام می‌شود. S3 body قبل از گرفتن نوبت باز نمی‌شود و abort اسکن، درخواست S3 و stream را نیز لغو می‌کند.
- Rate limiting با storage توزیع‌شده Redis و اسکریپت Lua اتمیک انجام می‌شود؛ شمارندهٔ sliding-window و block state بین replicaهای API مشترک است. مسیرهای حساس احراز هویت و فایل محدودیت اختصاصی دارند. در Production، `REDIS_URL` باید با `REDIS_PASSWORD` منطبق و به host غیر-loopback اشاره کند؛ قطع Redis باعث رد درخواست می‌شود و به محدودیت محلیِ قابل دورزدن fallback نمی‌کند. Redis فقط روی شبکهٔ داخلی Docker در دسترس است.
- نگهداری دوره‌ای فایل خصوصی با batch محدود و update شرطی انجام می‌شود: scanهای stuck پس از grace period به `failed` برمی‌گردند و uploadهای منقضی پیش از حذف staging از حالت قابل‌تکمیل خارج می‌شوند. این job فایل سالم فعال یا مدرک در صف بازبینی را حذف نمی‌کند.
- S3 reconciliation کلیدهای staging/private را صفحه‌به‌صفحه فهرست و با private file metadata، رزومه فعال و لوگوی شرکت تطبیق می‌دهد. cursor در PostgreSQL پایدار است، advisory transaction lock از اجرای هم‌زمان روی یک prefix جلوگیری می‌کند و token نامعتبر به‌صورت کنترل‌شده از ابتدا بازیابی می‌شود. orphanهای staging فقط پس از grace period ۲۴ساعته، تطبیق دوباره با DB، اعتبارسنجی قالب کلید تولیدی و ثبت audit حاوی hash کلید حذف می‌شوند؛ حداکثر دو حذف در هر صفحه انجام می‌شود. prefix خصوصی `private/` صرفاً گزارش می‌شود و هیچ حذف خودکاری از آن انجام نمی‌گیرد.
- وضعیت scanning اتمیک است؛ درخواست تکمیل هم‌زمان رد و scanهای قفل‌مانده پس از ۵ دقیقه قابل بازیابی می‌شوند.
- file object key در DB به‌صورت یکتا و جدا از نام فایل نگهداری می‌شود؛ FKهای مالک و شرکت RESTRICT هستند تا حذف cascade رکورد را بدون پاک‌سازی object رها نکند.
- نقش‌های قابل‌جمع در جدول مستقل `user_roles`؛ `users.role` برای سازگاری و نقش پیش‌فرض حفظ شده است.
- نقش فعال در هر refresh session نگهداری می‌شود؛ access JWT باید `sid` غیرخالی داشته باشد و در هر درخواست وجود، انقضا، revoke نبودن و نقش فعال نشست در DB بررسی می‌شود. token فاقد `sid` رد می‌شود؛ پس از استقرار guard جدید، tokenهای قدیمی فاقد `sid` نیازمند ورود مجدد هستند.
- فعال‌سازی عمومی فقط برای `candidate` و `employer` مجاز است؛ `admin` و `support` از مسیر عمومی قابل‌دریافت نیستند.
- تغییر نقش نشست‌محور است و نشست‌های جداگانه‌ی یک حساب از یکدیگر مستقل می‌مانند.
- ثبت نقش در ثبت‌نام و ایجاد ادمین به‌صورت تراکنشی انجام می‌شود.
- تست‌های RBAC چندنقشی، جداسازی نشست و refresh replay.
- نشست‌ها، توکن‌های تأیید ایمیل/بازیابی گذرواژه و challengeهای MFA فقط پس از گذشت ۳۰ روز از expiry در batch محدود و با `FOR UPDATE SKIP LOCKED` پاک می‌شوند؛ نشست فعال یا توکن منقضی‌نشده حذف نمی‌شود.
- انقضای آگهی با زمان انتشار شروع می‌شود، نه زمان ارسال برای بازبینی. scheduler فقط آگهی published غیر-demo را با row lock و `SKIP LOCKED` منقضی می‌کند و notification و audit event را در همان تراکنش ثبت می‌کند.
- جستجوهای ذخیره‌شده فقط به مالک خود برگردانده/ویرایش/حذف می‌شوند. اعلان ایمیلی فقط برای ایمیل تأییدشده است؛ scheduler با lease و `SKIP LOCKED` بین replicaها تقسیم کار می‌کند، خطای SMTP را بدون جلو بردن cursor دوباره امتحان می‌کند و cursor `(published_at, job_id)` مانع جاافتادن batchهای هم‌زمان می‌شود. متن نام/عنوان/شرکت/شهر در HTML ایمیل escape می‌شود.
- endpointهای عمومی `/health/status` و `/health/ready` فقط وضعیت تجمیعی/آمادگی را برمی‌گردانند؛ جزئیات DB، Redis، S3، ClamAV یا سایر dependencyها افشا نمی‌شوند. وضعیت عمومی برای ۳۰ ثانیه cache می‌شود تا polling صفحه وضعیت به dependencyها فشار وارد نکند.
- برنامه‌ریزی مصاحبه فقط برای عضو فعال شرکت روی درخواست shortlist/interview مجاز است. کارجو باید حساب فعال و نقش candidate داشته باشد؛ قفل ردیف کارجو و شرکت، بررسی تداخل را بین replicaها serialize می‌کند. لینک جلسه فقط HTTPS است، دسترسی فهرست‌ها به عضویت شرکت/مالکیت کارجو محدود است و تغییر وضعیت درخواست به offered/hired/rejected یا انصراف کارجو، مصاحبه فعال را لغو می‌کند.
- گزارش تخلف برای آگهی، شرکت، پروفایل، پیام و حساب کاربری با کنترل مالکیت/عضویت و جلوگیری از گزارش باز تکراری انجام می‌شود؛ ایجاد گزارش برای پیام فقط توسط عضو همان گفت‌وگو و درباره پیام شخص دیگر ممکن است.
- اقدام نظارتی فقط با دلیل ثبت‌شده انجام می‌شود؛ مخفی‌سازی محتوا یا تعلیق حساب، تغییر target، اعلان و audit را در یک transaction ثبت می‌کند. تعلیق حساب‌های admin/support از مسیر گزارش عمومی ممنوع است.
- اعتراض فقط توسط مالک هدف یا عضو مجاز شرکت ثبت می‌شود؛ برای هر گزارش حداکثر یک اعتراض باز وجود دارد. تصمیم نهایی و توضیح آن audit و notification می‌شود. پذیرش اعتراض وضعیت پیشین را بازمی‌گرداند؛ پس از رفع تعلیق حساب، همه refresh sessionهای قبلی باطل می‌شوند تا نشست‌های پیش از تعلیق دوباره فعال نشوند.
- حساب suspended از مسیرهای عادی API عبور نمی‌کند؛ مسیرهای مشخص‌شده با `AllowSuspended` فقط برای مشاهده و ثبت اعتراض در دسترس‌اند.

## کنترل‌های ضروری پیش از Production
- HTTPS اجباری، HSTS پس از فعال‌سازی TLS و cookie Secure.
- CSP در Web فعلاً فقط با هدر `Content-Security-Policy-Report-Only` فعال است و هنوز enforce نمی‌شود؛ هدر از Proxy در Next.js ارسال می‌شود و Nginx عمداً سیاست جداگانه‌ای اضافه نمی‌کند. در Web از Next.js `16.5.3` با `cacheComponents: true` و Partial Prerendering استفاده می‌شود؛ CSP مبتنی بر nonce طبق مستندات Next نیازمند dynamic rendering است و با PPR ناسازگار است، بنابراین افزودن nonce سراسری بدون تصمیم آگاهانه دربارهٔ هزینهٔ rendering/cache مجاز نیست. Next.js از نسخهٔ 16.2 پشتیبانی آزمایشی SRI برای Turbopack دارد؛ این قابلیت hash فایل‌های JavaScript خارجی را به `integrity` تبدیل می‌کند، اما طبق مستندات نسخهٔ 16.5.3 اسکریپت‌های تولیدشده در زمان درخواست را پوشش نمی‌دهد. آزمایش همین پروژه نیز برای برخی فایل‌های JS خارجی `integrity` تولید کرد، ولی اسکریپت‌های inline مربوط به bootstrap و React Flight همچنان در HTML باقی ماندند؛ بنابراین SRI به‌تنهایی مسئلهٔ `script-src` را حل نمی‌کند. بررسی خروجی build نیز ۱۷ فایل HTML با ۱۳۱ بدنهٔ inline script و ۷۹ hash یکتا نشان داد؛ پس از build مجدد، فقط ۶۵ hash از ۷۹ hash قبلی ثابت ماندند. دو مسیر `/candidates/[id]` و `/jobs/[slug]` به‌صورت Partial Prerender تولید می‌شوند و `/jobs` در زمان درخواست server-render می‌شود؛ بنابراین hashهای دستی/ثابت کافی نیستند و هر راهکار hash باید دست‌کم به‌صورت خودکار و وابسته به artifact همان build تولید شود و رفتار inline scriptهای streamشده در مسیرهای پویا جداگانه اعتبارسنجی شود. راهکار آزمایشی فعلی، ترکیب hashهای SHA-256 تولیدشده از HTMLهای build با nonce تصادفی هر درخواست است: Next.js nonce را از هدر Report-Only ورودی استخراج می‌کند و به اسکریپت‌های زمان درخواست/streaming می‌دهد؛ hashها اسکریپت‌های ثابت HTML را پوشش می‌دهند. این روش در Chrome headless روی ۱۶ مسیر شامل صفحهٔ اصلی، مسیرهای PPR، صفحات ثابت و 404 با سیاست enforce آزمایشی، بدون violation اسکریپت یا style آزمایش شد؛ `connect-src` فقط originهای دقیق `WEB_CSP_CONNECT_ORIGINS` را می‌پذیرد. این آزمون جایگزین آزمون واقعی upload به Object Storage و بررسی گزارش‌های مرورگر در محیط staging نیست. تا تکمیل آن آزمون‌ها و بازبینی مستقل، سیاست فقط Report-Only می‌ماند و enforce نمی‌شود. برای جلوگیری از بازپخش HTML دارای nonce از طریق Service Worker، فقط صفحهٔ ایستای `/` و assetهای عمومی cache می‌شوند؛ مسیر پویای `/jobs` از cache حذف شده و نام cache به `karban-public-v2` ارتقا یافته تا cache قدیمی نیز در activation پاک شود. مستندات: https://nextjs.org/docs/app/guides/content-security-policy و https://nextjs.org/docs/app/api-reference/config/next-config-js/cacheComponents.
- refresh cookie با `HttpOnly`، `Secure` در Production، `SameSite=Strict` و path محدود تنظیم می‌شود. عمر کوکی و نشست از یک مقدار مشترک `REFRESH_TOKEN_TTL_DAYS` (عدد صحیح ۱ تا ۳۶۵ روز) محاسبه می‌شود تا تاریخ انقضای مرورگر و دیتابیس ناسازگار نشوند. تمام endpointهایی که refresh cookie را ایجاد، rotate یا پاک می‌کنند (`login`، `mfa/enable`، `mfa/verify`، `refresh` و `logout`) علاوه بر این، با guard مستقل Origin محافظت می‌شوند: هدر باید موجود و دقیقاً عضو allowlist تعریف‌شده در `WEB_ORIGIN` باشد؛ مقدار `null`، Origin مفقود، نامعتبر یا زیردامنهٔ غیرمجاز رد می‌شود. این کنترل دفاع تکمیلی در برابر درخواست‌های cross-origin هم‌سایت است. `COOKIE_DOMAIN` باید host-only باقی بماند مگر دامنهٔ مشترک مشخص و اعتبارسنجی شده باشد. چرخش Refresh با compare-and-swap روی شناسه، نقش فعال و زمان انقضا انجام می‌شود؛ رقابت درخواست‌های هم‌زمان نباید نشست برنده را revoke کند، درحالی‌که استفادهٔ مجدد از توکن چرخش‌یافتهٔ قبلی همچنان موجب revoke نشست‌های فعال خانواده می‌شود. تست‌های guard، TTL و مسیرهای رقابت وجود دارد.
- API و Web داخل container با UID غیر-root اجرا می‌شوند؛ `no-new-privileges` و حذف Linux capabilities غیرضروری فعال است. root filesystem مربوط به API و migration read-only است و فقط `/tmp` محدود writable می‌ماند.
- در Production، startup validation secretهای قوی و بدون placeholder، تطابق گذرواژه `DATABASE_URL` با `POSTGRES_PASSWORD`، عدم استفاده از loopback، originهای HTTPS و SMTP معتبر را الزامی می‌کند. `WEB_PUBLIC_URL` باید یکی از `WEB_ORIGIN`ها باشد.
- SMTP در حالت STARTTLS، TLS را اجباری می‌کند و حداقل TLS 1.2 را می‌پذیرد؛ implicit TLS نیز برای providerهایی که `SMTP_SECURE=true` دارند فعال است.
- MFA اجباری TOTP برای نقش‌های admin و support در Production؛ secret با AES-256-GCM رمز می‌شود، challenge پنج‌دقیقه‌ای و حداکثر پنج تلاش دارد، کد TOTP تکراری رد می‌شود و recovery codeها فقط به‌صورت SHA-256 hash و یک‌بارمصرف نگهداری می‌شوند. نشست refresh پس از MFA دارای `mfa_verified_at` است و access/refresh نشست‌های قدیمی یا بدون MFA رد می‌شوند.
- بازیابی اضطراری فقط از طریق script اپراتوری با تأیید صریح، revoke همهٔ نشست‌ها و audit؛ endpoint عمومی برای خاموش‌کردن MFA وجود ندارد.
- تست تحویل واقعی SMTP و پایش خطاهای ارسال ایمیل بازیابی.
- SMS OTP با محدودیت تلاش و resend.
- Provision واقعی S3: private bucket، CORS دقیق، Block Public Access، کمترین privilege، TLS، encryption-at-rest و staging lifecycle؛ سپس آزمون end-to-end واقعی.
- رمزنگاری backup و storage volume.
- job reconciliation برای uploadهای منقضی/stale، scanهای stuck و objectهای orphan؛ سیاست retention و حذف حساب/شرکت.
- secret rotation و مدیریت دسترسی سرور.
- central logs/metrics/alerts با redaction.
- تست IDOR برای هر resource با مالکیت.
- تست brute-force، session fixation، CSRF، XSS و abuse.
- dependency/container scanning و patch cadence.
- فرآیند incident response و revoke-all-sessions.
- بازبینی حقوقی فرآیند notice/takedown و تجدیدنظر، حفظ شواهد با حداقل‌سازی داده و تعیین دوره نگهداری مصوب.

## تهدیدها و پاسخ

| تهدید | کنترل موردنیاز |
|---|---|
| Credential stuffing | rate limit، MFA، هشدار ورود غیرعادی |
| Refresh token theft/replay | rotation، hash-at-rest، replay revocation |
| IDOR در درخواست/پیام | ownership checks در هر endpoint و integration tests |
| فایل مخرب | allowlist، size limit، signature check، ClamAV، quarantine و private bucket |
| افشای رزومه | signed URL کوتاه‌عمر، رضایت جداگانه، فقط employer همان application و `Cache-Control: private, no-store` |
| جعل شرکت | مدارک، تماس/استعلام، audit و بازبینی دو مرحله‌ای |
| Spam و آگهی جعلی | rate limit، صف محتوا، گزارش و suspension |
| SQL/NoSQL injection | query parameterization و DTO validation |
| XSS | escape در React، عدم render HTML خام |
| نشت secrets | .env خارج از Git، محدودیت permission، secret rotation |
| حذف/خرابی داده | backup خارج از VPS و restore drill |

## سیاست log
هرگز password، access/refresh token، OTP، شماره کارت، کد ملی یا متن کامل رزومه را log نکنید. IP و User-Agent فقط برای امنیت و در دوره نگهداری مصوب ذخیره شوند.
