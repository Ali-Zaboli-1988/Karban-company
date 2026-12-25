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
- bucket خصوصی `karban-company-private-files-20261223` در پنل آروان موجود و در Region ایران مرکزی است؛ فهرست اشیا خالی است. endpoint فعال منطقه `s3.ir-central1.arvanstorage.ir` است. تست قبلی `HeadBucket` موفق و `PutObject` با HTTP 403 `AccessDenied` ناموفق بوده؛ upload واقعی هنوز تأیید نشده است.
- تیکت آروان `22C-32BE7958-00CF` هنوز `In progress` است. Request ID تشخیصی برای بررسی سمت سرویس ارسال شده و در آخرین مشاهده، پاسخ کارشناس انسانی ثبت نشده بود؛ زمان باقی‌ماندهٔ اعلام‌شده در پنل ۱۵ ساعت از SLA بیست‌وچهارساعته بود.
- هیچ پرداختی انجام نشده و هیچ استقرار یا migration روی VPS/Production اجرا نشده است. تا موفقیت آزمون end-to-end ذخیره‌سازی و تکمیل پیش‌نیازهای P0، عرضهٔ عمومی مجاز نیست.


## انجام‌شده

- Monorepo با Next.js و NestJS.
- PostgreSQL و migrationهای SQL.
- Seed نمایشی شامل دسته، مهارت، شرکت، آگهی و پروفایل.
- ثبت‌نام، تأیید ایمیل، ورود، refresh rotation، replay detection و خروج.
- Adapter ارسال ایمیل SMTP؛ ارسال Production تا تنظیم provider غیرفعال است.
- پروفایل کارجو، مهارت‌ها و نمایش عمومی با پیش‌فرض خصوصی؛ endpoint و صفحهٔ عمومی فقط برای پروفایل فعال، منتشرشده و مخفی‌نشده اضافه شده‌اند. خروجی عمومی حداقلی است و اطلاعات تماس، حقوق و رزومه را افشا نمی‌کند؛ صفحه با UUID مستقیم در دسترس است و فهرست/جستجوی عمومی کارجو هنوز وجود ندارد.
- پروفایل شرکت و صف تأیید.
- مدیریت اعضای شرکت: دعوت امن با توکن hash‌شده، فهرست اعضا، حذف عضو غیرمالک با لغو عضویت گفت‌وگوهای استخدامی، و انتقال مالکیت با احراز مجدد مالک فعلی و پذیرش ایمیلی مقصد؛ migration `0025` قید یکتایی مالک و triggerهای deferred برای الزام دقیقاً یک مالک را اعمال می‌کند. audit دیتابیس مقصد پیش از اجرای Production اجباری است.
- ثبت آگهی، جستجو و فیلتر فارسی، rule-based matching.
- درخواست استخدام، گردش وضعیت و انصراف.
- پیام‌رسانی محدود به اعضای گفت‌وگو.
- اعلان داخل برنامه، گزارش تخلف و تیکت پشتیبانی.
- پنل مدیریت برای تأیید شرکت، انتشار/رد آگهی، رسیدگی به گزارش و اعتراض نظارتی، اعمال/بازگردانی moderation، تیکت و CRUD دسته‌بندی/مهارت؛ تغییرات Taxonomy فقط با نقش admin و همراه audit تراکنشی انجام می‌شوند. بازبینی آگهی با row lock انجام می‌شود و نقش support به صف و گفت‌وگوی تیکت دسترسی دارد؛ پاسخ‌ها تاریخچه تغییرناپذیر دارند و تخصیص با row lock انجام می‌شود.
- حساب چندنقشی با جدول `user_roles`، فعال‌سازی امن نقش کارجو/کارفرما و تغییر نقش مستقل در هر نشست.
- access token جدید به refresh session متصل است و نقش فعال آن در هر درخواست از نظر عضویت و وضعیت نشست بررسی می‌شود.
- اسکریپت‌های ساخت ادمین محلی و Production نقش `admin` را به‌صورت تراکنشی ثبت می‌کنند.
- صفحات Terms/Privacy، لوگو SVG، PWA manifest و service worker پایه.
- Dockerfile، Docker Compose، Nginx config و CI workflow نوشته شده‌اند؛ API و migration با UID غیر-root، root filesystem read-only و `/tmp` محدود اجرا می‌شوند، Web نیز non-root است.
- Nginx hardening: پنهان‌سازی نسخه، `X-Frame-Options: DENY`، `Permissions-Policy` برای غیرفعال‌کردن camera/microphone/geolocation و HSTS بدون `includeSubDomains` تا زمانی که HTTPS تمام زیردامنه‌ها تأیید نشده باشد؛ CI اکنون syntax هر دو config HTTP و TLS را با `nginx -t` بررسی می‌کند.
- Production environment validation در startup فعال است؛ secretهای ضعیف/placeholder، DB password ناسازگار، loopback و origin/SMTP نامعتبر رد می‌شوند. SMTP در حالت STARTTLS، TLS 1.2+ را اجباری می‌کند.
- MFA اجباری برای admin/support در Production: TOTP، کلید رمزنگاری AES-256-GCM، challenge کوتاه‌عمر، replay prevention، recovery code یک‌بارمصرف، session binding و script بازیابی اضطراری با revoke تمام نشست‌ها. بازیابی گذرواژه challengeهای MFA استفاده‌نشده را نیز در همان تراکنش باطل می‌کند.
- Refresh token rotation با تشخیص replay: استفادهٔ مجدد از توکن چرخش‌یافته باعث revoke نشست‌های فعال می‌شود؛ توکن‌های باطل‌شده بدون successor (مانند logout یا password reset) به‌تنهایی باعث revoke نشست‌های جدید نمی‌شوند.
- Rate limiting توزیع‌شده با Redis و Lua اتمیک اضافه شد؛ شمارنده و block state بین replicaها مشترک است و در صورت اختلال Redis، درخواست fail-closed می‌شود. CI با Redis واقعی آزمون هم‌زمانی و انقضای block را اجرا می‌کند.
- migration runner توسعه و Production با PostgreSQL advisory lock سریال شده‌اند؛ CI روی PostgreSQL واقعی دو runner هم‌زمان را آزمایش می‌کند و تمام ۲۵ migration موجود را دقیقاً یک‌بار ثبت می‌کند.
- بازیابی گذرواژه: توکن تصادفی یک‌بارمصرف با hash در DB، اعتبار ۳۰ دقیقه، cooldown درخواست، پاسخ ضد user-enumeration، ایمیل بازیابی و ابطال تمام نشست‌ها پس از تغییر گذرواژه؛ مسیرهای UI بازیابی و تنظیم گذرواژه اضافه شده‌اند.
- لینک تأیید ایمیل، توکن یک‌بارمصرف را در fragment آدرس (`#token=`) حمل می‌کند تا به‌صورت پیش‌فرض به درخواست HTTP و لاگ‌های URL سرور ارسال نشود؛ صفحهٔ تأیید پس از استخراج، fragment/query را از history پاک می‌کند و برای لینک‌های قدیمی query نیز سازگاری دارد.
- ذخیره‌سازی فایل خصوصی: APIهای upload intent/complete برای رزومه PDF و مدارک PDF/JPEG/PNG شرکت، URLهای امضاشده کوتاه‌عمر، کلیدهای تصادفی staging/private، بررسی اندازه/MIME/magic bytes/ETag، اسکن stream با ClamAV، hash SHA-256 و صف بازبینی مدارک شرکت.
- قرارداد مستقل `FileScanner` با توکن `FILE_SCANNER` اضافه شد؛ سرویس فایل و readiness دیگر به کلاس ClamAV وابسته نیستند. ClamAV تنها adapter فعال است؛ coordinator با صف محدود و PostgreSQL advisory session lock فقط یک اسکن فعال در کل deployment اجازه می‌دهد و S3 stream را تا گرفتن نوبت باز نمی‌کند.
- حریم رزومه: اشتراک رزومه با کارفرما به‌طور پیش‌فرض خاموش است؛ فقط با رضایت جداگانه کارجو و فقط برای کارفرمای همان درخواست، لینک دانلود کوتاه‌عمر صادر می‌شود (پیش‌فرض ۱۲۰ ثانیه و قابل تنظیم). عمومی‌بودن پروفایل به‌تنهایی مجوز دریافت رزومه نیست.
- دسترسی ادمین به رزومه خصوصی محدود به رسیدگی به گزارش باز پروفایل/حساب یا اعتراض باز مرتبط است؛ دلیل ۱۰ تا ۵۰۰ نویسه الزامی، لینک حداکثر ۱۲۰ ثانیه، و ثبت ادمین/پرونده/IP/دلیل در Audit Log انجام می‌شود. دسترسی مستقیم و دائمی ادمین وجود ندارد.
- Docker Compose سرویس ClamAV را روی شبکه داخلی اسکن و شبکه خروجی اختصاصی FreshClam بالا می‌آورد؛ پورت اسکنر public نیست و API قبل از آماده‌شدن اسکنر شروع نمی‌شود.
- حذف مستقیم حساب/شرکت دارای private file در DB به `RESTRICT` تبدیل شد تا حذف cascade باعث باقی‌ماندن object بدون metadata نشود.
- سامانه گزارش و moderation چندنوعی برای آگهی، شرکت، پروفایل، پیام و حساب کاربری؛ گزارش تکراری باز برای هر گزارش‌دهنده/هدف کنترل می‌شود. اقدام مخفی‌سازی یا تعلیق همراه دلیل، audit و اعلان تراکنشی ثبت می‌شود؛ مالک محتوا/حساب می‌تواند اعتراض ثبت کند و پذیرش اعتراض وضعیت قبلی را تا حد مجاز بازمی‌گرداند. تعلیق حساب، دسترسی عادی را می‌بندد و فقط مسیر اعتراض در دسترس می‌ماند؛ پس از پذیرش اعتراض، نشست‌های قبلی باطل می‌شوند تا ورود مجدد لازم باشد.

## آخرین کنترل کیفیت

| کنترل | نتیجه |
|---|---|
| API lint | موفق؛ صفر خطا و هشدار |
| API unit tests (Box، ۱۴۰۵/۱۰/۰۳) | ۳۲۸ موفق، ۱ مورد skip؛ ۴۸ فایل تست |
| Web lint | موفق |
| GitHub Actions run `51448226925` برای commit `9c392db` | موفق؛ تمام ۲۴ مرحله شامل migration/test PostgreSQL، backup/restore، npm audit، lint، Redis، ClamAV، build، Compose، Nginx، هر دو Docker image و Seed نمایشی + audit مالکیت؛ Actions روی Node 24 |
| Marketplace smoke test (Box local) | موفق؛ ۲۵ جریان end-to-end؛ cleanup تأیید شد و هیچ رکورد آزمایشی باقی نماند |
| Web/API local readiness | Web HTTP 200؛ API health و readiness هر دو موفق |
| Unit tests | ۲۴۹ تست موفق در ۳۷ فایل در GitHub Actions run #76؛ lint و build کامل موفق |
| Password reset smoke | موفق؛ token یک‌بارمصرف، جایگزینی hash، ابطال همه نشست‌ها و رد token تکراری |
| API build | موفق |
| Web production build | موفق |
| Saku S3 واقعی (Box، ۱۴۰۵/۱۰/۰۳) | موفق؛ HeadBucket 200، presigned PUT=200، HEAD/GET، CopyObject با ETag درست و metadata replacement، ETag نادرست=412 بدون ساخت مقصد، anonymous GET=403 و cleanup کامل؛ lifecycle فقط برای `staging/` بعد از ۱ روز تنظیم شد؛ CORS تا تعیین origin نهایی باقی است |
| GitHub Actions Run #76 (`51296151762`) برای commit `681f1a8` | موفق؛ audit وابستگی‌های npm، ۱۷ migration PostgreSQL، بکاپ رمزنگاری‌شده و restore ایزوله، تست تنظیمات backup، probe سلامت Production، MFA emergency reset، تست حریم پروفایل عمومی روی PostgreSQL، lint، ۲۴۹ unit/Redis tests، ClamAV واقعی و تشخیص EICAR، build، Compose config، اعتبارسنجی Nginx، هر دو Docker image و اجرای non-root |
| ClamAV integration در GitHub Actions | موفق؛ daemon واقعی، stream سالم و تشخیص EICAR در Run #61 (`51285780121`) |
| npm audit | صفر آسیب‌پذیری گزارش‌شده در بررسی محلی؛ CI اکنون با `npm audit --audit-level=moderate` برای آسیب‌پذیری moderate و بالاتر fail می‌شود؛ Run #76 موفق |
| API readiness | در توسعه PostgreSQL؛ در Production سلامت PostgreSQL، S3 و ClamAV را کنترل می‌کند |
| ابزار بکاپ Production | تست‌های رمزنگاری، تنظیمات، جداسازی bucket و restore ایزوله در CI run #76 موفق؛ اتصال provider واقعی، زمان‌بندی VPS و restore drill عملیاتی باقی است |
| Production health probe | تست مسیرهای readiness/status، HTTPS، timeout، redirect و خطاهای شبکه در CI run #76 موفق؛ uptime monitor بیرونی و کانال هشدار هنوز راه‌اندازی نشده‌اند |
| Marketplace smoke test | موفق؛ شامل فعال‌سازی نقش دوم، جداسازی نشست‌ها، refresh replay و گردش کامل marketplace |
| Admin candidate profile management | API و پنل ادمین برای جستجو، مشاهده و ویرایش اطلاعات اصلی و مهارت‌ها؛ اعتبارسنجی مهارت‌های جدید، حفظ سطح/سابقه مهارت‌های باقی‌مانده، قفل تراکنشی مشترک با ویرایش داوطلب و ثبت Audit Log؛ بدون نیاز به تأیید انتشار و بدون امکان تغییر وضعیت نظارتی یا رضایت رزومه از مسیر ویرایش |
| Admin private resume access | فقط در پرونده گزارش باز یا اعتراض باز؛ دلیل اجباری، نرخ محدود ۵ درخواست در دقیقه، لینک حداکثر ۱۲۰ ثانیه، بررسی رزومه فعال و اسکن‌شده، ثبت ادمین/پرونده/IP/دلیل در Audit Log تراکنشی |
| انتشار آگهی فقط برای شرکت تأییدشده | اصلاح شد؛ فهرست، جزئیات، پیشنهادها، ذخیره و ثبت درخواست همگی وضعیت شرکت را کنترل می‌کنند؛ آزمون HTTP موفق |
| Migration 0005 | موفق؛ backfill تمام نقش‌های قبلی و active role نشست‌ها، بدون کاربر فاقد نقش |
| Migration 0006 | موفق؛ جدول توکن‌های بازیابی گذرواژه |
| Migration 0007 | موفق؛ جدول فایل خصوصی و وضعیت‌های upload/scan/review |
| Migration 0008 | موفق؛ رضایت جداگانه برای اشتراک رزومه با کارفرما، پیش‌فرض خاموش |
| Migration 0009 | موفق؛ قفل حالت scanning برای جلوگیری از اسکن هم‌زمان و بازیابی پردازش stale |
| Migration 0010 | موفق؛ RESTRICT برای حذف کاربر/شرکت دارای فایل، جلوگیری از orphan object بدون metadata |
| Migration 0011 | جدول cursor پایدار برای ادامه S3 reconciliation پس از restart؛ اجرای آن در CI تأیید می‌شود، اما روی VPS/Production اجرا نشده است |
| Migration 0012 | جدول و فیلدهای MFA privileged accounts؛ اجرای آن در CI تأیید می‌شود، اما روی VPS/Production اجرا نشده است |
| Migration 0013 | تاریخچه پیام‌های تیکت، backfill پیام اولیه و index تخصیص؛ اجرای آن در CI تأیید می‌شود، اما روی VPS/Production اجرا نشده است |
| Migration 0014 | indexهای expiry، انتقال شروع مهلت آگهی به زمان انتشار و آماده‌سازی cleanup token/session؛ اجرای آن در CI تأیید می‌شود، اما روی VPS/Production اجرا نشده است |
| Migration 0015 | جدول جستجوهای ذخیره‌شده، فیلترهای JSONB، cursor اعلان و lease توزیع‌شده؛ اجرای آن در CI تأیید می‌شود، اما روی VPS/Production اجرا نشده است |
| Migration 0016 | جدول مصاحبه‌ها، وضعیت‌های workflow، محدودیت یک مصاحبه فعال برای هر درخواست و indexهای زمان‌بندی؛ اجرای آن در CI تأیید می‌شود، اما روی VPS/Production اجرا نشده است |
| Migration 0017 | گزارش‌های polymorphic برای آگهی/شرکت/پروفایل/پیام/حساب، جدول اعتراض‌ها، وضعیت اقدام نظارتی و فیلدهای مخفی‌سازی پیام/پروفایل؛ PostgreSQL و CI GitHub run #76 موفق؛ روی VPS/Production اجرا نشده است |


### زمان‌بندی نگهداری

- `JobsMaintenanceService`: در Production به‌صورت پیش‌فرض فعال؛ هر ۱۵ دقیقه، batch پیش‌فرض ۵۰ و حداکثر ۵ batch در هر اجرا. فقط آگهی‌های منتشرشده و غیر-demo را با `FOR UPDATE SKIP LOCKED` منقضی می‌کند و notification/audit را در همان transaction ثبت می‌کند.
- `AuthMaintenanceService`: در Production به‌صورت پیش‌فرض فعال؛ هر ۶ ساعت، batch پیش‌فرض ۵۰۰. refresh session، email verification، password reset و MFA login challenge را فقط ۳۰ روز پس از expiry پاک می‌کند؛ replay-detection retention حفظ می‌شود.
- `SavedSearchesMaintenanceService`: در Production به‌صورت پیش‌فرض فعال؛ هر ۱ ساعت، حداکثر ۲۰ جستجو در هر اجرا و lease پانزده‌دقیقه‌ای. فقط حساب active با عضویت candidate و ایمیل تأییدشده اعلان می‌گیرد؛ ارسال ناموفق cursor را جلو نمی‌برد. SMTP واقعی هنوز در محیط Production پیکربندی/آزمایش نشده است.
- هر دو scheduler در محیط development به‌صورت پیش‌فرض خاموش‌اند و با `*_MAINTENANCE_ENABLED` / `AUTH_TOKEN_CLEANUP_ENABLED` قابل توقف‌اند. هیچ‌کدام روی VPS اجرا یا deploy نشده‌اند.
| DB backup | ابزار stream رمزنگاری‌شدهٔ AES-256-GCM، upload به bucket مستقل، restore فقط به دیتابیس تازه با پیشوند `karban_restore_` و systemd timer اضافه شد. CI رمزنگاری، round-trip، رد tampering/wrong-key و restore archive را آزمایش می‌کند؛ provider واقعی، زمان‌بندی VPS و restore drill عملیاتی هنوز انجام نشده‌اند. |
| Docker build/Compose config | CI run #76 (`51296151762`) برای commit `681f1a8` موفق شد؛ Compose config، Nginx config، ساخت هر دو image و بررسی non-root موفق‌اند. اجرای واقعی Compose روی VPS/staging و smoke test هنوز انجام نشده |

## وضعیت moderation و CI

- گزارش و moderation چندنوعی برای آگهی، شرکت، پروفایل، پیام و حساب کاربری پیاده‌سازی شده است؛ شامل کنترل مالکیت، جلوگیری از گزارش تکراری باز، اقدام نظارتی، audit، اعلان و مسیر اعتراض.
- پذیرش اعتراض با کنترل وضعیت فعلی حساب انجام می‌شود؛ در صورت بازگردانی تعلیق، نشست‌های قبلی باطل می‌شوند و ورود مجدد لازم است.
- تغییر هم‌زمان پروفایل و moderation با قفل ردیف در تراکنش هماهنگ شده تا پروفایل مخفی‌شده ناخواسته دوباره منتشر نشود.
- گزارش تاریخی CI مربوط به commit `61b7fc4`: ۲۴۳ تست موفق و ۱ تست skip؛ شمار فعلی در run #76 برابر ۲۴۹ تست موفق در ۳۷ فایل است.
- GitHub Actions run `51266679880` برای commit `61b7fc4` کاملاً موفق است؛ شامل migration tests، lint، unit/Redis tests، build، هر دو Docker image و بررسی non-root.
- هیچ migration یا deploy روی VPS/Production اجرا نشده است.

## در حال اجرا در محیط توسعه

- Web: http://localhost:3000
- API: http://localhost:4000/api/v1
- Health: http://localhost:4000/api/v1/health
- Readiness: http://localhost:4000/api/v1/health/ready

این آدرس‌ها فقط در محیط Box معتبرند؛ برای دسترسی از دستگاه دیگر باید از لینک دسکتاپ Box استفاده شود.

## وضعیت مدیریت محتوا و ادمین

- آگهی جدید ابتدا `pending_review` است و در جستجوی عمومی نشان داده نمی‌شود تا ادمین آن را منتشر کند؛ صف ادمین شرح کامل، شرایط، مزایا، حقوق و جزئیات شرکت را نمایش می‌دهد.
- شرکت هنگام ثبت در وضعیت `pending` قرار می‌گیرد؛ صف ادمین اکنون وضعیت‌های `pending` و `unverified` را نشان می‌دهد و ادمین باید شرکت را صریحاً تأیید کند تا آگهی آن قابل تأیید باشد.
- پروفایل کارجو private-by-default است و کارجو خودش انتشار را کنترل می‌کند؛ API عمومی و صفحهٔ مستقیم پروفایل فقط داده‌های مجاز را برمی‌گردانند و پروفایل private، مخفی‌شده، حساب غیرفعال/تعلیق‌شده یا کاربر غیرکارجو را یکسان 404 می‌کنند. فهرست و جستجوی عمومی کارجو و صف پیش‌انتشار برای تغییرات پروفایل هنوز وجود ندارد.
- پیام‌های خصوصی بلافاصله به اعضای گفتگو می‌رسند؛ گزارش پیام و حساب کاربری و ابزارهای moderation مربوط به آن‌ها پیاده‌سازی شده‌اند. فایل‌ها هنوز target مستقل گزارش تخلف نیستند و رسیدگی به فایل از مسیرهای موجود مدیریت مدارک/اسکن انجام می‌شود.
- گزارش تخلف برای آگهی، شرکت، پروفایل عمومی، پیام و حساب کاربری پشتیبانی می‌شود؛ مخفی‌سازی محتوا، تعلیق حساب، ثبت دلیل/audit، اعلان و اعتراض نیز پیاده‌سازی شده‌اند. بازبینی حقوقی Terms/Privacy و فرایند notice/takedown همچنان لازم است.
- **ناسازگاری داده‌ی موجود (دسترسی عمومی مهار شد):** ۱۳ آگهی `published` به ۸ شرکت با وضعیت `unverified` متصل‌اند. invariant در API اعمال شده است: فهرست و جزئیات عمومی، پیشنهادها، فهرست آگهی‌های ذخیره‌شده، ثبت درخواست و ذخیره آگهی فقط شرکت `verified` را می‌پذیرند. آزمون HTTP تأیید کرد که فهرست عمومی صفر نتیجه می‌دهد و جزئیات یکی از این آگهی‌ها 404 است؛ ۱۳ رکورد در DB دست‌نخورده باقی مانده‌اند. با تأیید واقعی شرکت توسط ادمین، آگهی‌های دارای وضعیت `published` دوباره قابل نمایش می‌شوند. پیش از تأیید هر شرکت باید هویت و مجوز آن مستقل بررسی شود.

## کارهای باز — به ترتیب اولویت

### P0 — قبل از هر عرضه عمومی
1. انتخاب SMTP provider، تنظیم DNS و تست ارسال/تحویل واقعی؛ مسیر reset password آماده است اما تحویل ایمیل واقعی هنوز آزمایش نشده است.
2. ~~MFA اجباری برای admin/support و مسیر بازیابی اضطراری~~ پیاده‌سازی شد؛ بازبینی سیاست عملیاتی و نگهداری امن کلیدها/backup آن پیش از Production باقی است.
3. ~~پیاده‌سازی مسیرهای private upload/download~~ انجام شد؛ انتخاب و پیکربندی provider واقعی S3، CORS، bucket policy خصوصی، استقرار daemon ClamAV در محیط Production و آزمون end-to-end در staging همچنان P0 است. اتصال به image واقعی ClamAV و تشخیص نمونه سالم/EICAR در GitHub Actions تأیید شده است؛ این تست جایگزین راه‌اندازی Production نیست.
4. فعال‌سازی OTP موبایل با provider داخلی و محدودیت نرخ.
5. ~~اعتبارسنجی startup secretهای Production و SMTP TLS در کد~~ انجام شد؛ TLS واقعی Nginx، تنظیم `.env` دامنهٔ واقعی، اجرای Compose و استقرار staging باقی است.
6. ~~ابزار بکاپ رمزنگاری‌شده و restore ایزوله~~ پیاده‌سازی و در CI آزمایش شد؛ provision bucket مستقل، نصب systemd timer روی VPS و restore drill دوره‌ای در staging/Production باقی است.
7. ~~job دوره‌ای و S3 reconciliation با cursor پایدار~~ انجام شد: uploadهای منقضی رد، scanهای stale بازیابی و صفحه‌های محدود از prefixهای `staging/` و `private/` با cursor ذخیره‌شده در PostgreSQL و قفل advisory چند replica بررسی می‌شوند؛ orphanهای قدیمی staging با قالب کلید معتبر، بررسی مجدد DB و audit hashشده، حداکثر دو مورد در هر صفحه پاک‌سازی می‌شوند. باقی‌مانده: سیاست retention و حذف امن objectهای `private/`، inventory نهایی/restore و فرایند حذف حساب/شرکت.
8. ~~بازبینی code-level IDOR، RBAC، session/refresh و private upload~~ انجام شد و مسیرهای اصلی تست دارند؛ تست نفوذ مستقل/شخص ثالث و بازبینی امنیتی پیش از عرضه همچنان الزامی است.
9. بازبینی حقوقی اسناد Terms/Privacy و انتقال داده برون‌مرزی.
10. ~~اصلاح invariant انتشار~~ انجام شد؛ ۱۳ رکورد ناسازگار بدون حذف یا تغییر وضعیت از دسترس عمومی خارج شدند. بررسی و تأیید واقعی ۸ شرکت توسط ادمین همچنان لازم است.
11. ~~تکمیل moderation گزارش‌ها و اعتراض‌ها برای آگهی/شرکت/پروفایل/پیام/حساب~~ پیاده‌سازی و در CI تأیید شد؛ بازبینی حقوقی notice/takedown و سیاست‌های نگهداری سوابق همچنان باقی است.
12. تدوین و بازبینی حقوقی فرایند notice/takedown، پاسخ به درخواست معتبر و retention سوابق.

### P1 — تکمیل MVP
1. ~~CRUD مدیریت دسته‌بندی و مهارت در پنل ادمین~~ پیاده‌سازی شد؛ soft deactivation، کنترل parent/active category، اعتبارسنجی skill selection و audit log.
2. ~~داشبورد پشتیبانی با صف، تخصیص و پاسخ~~ پیاده‌سازی شد؛ self-claim اتمیک، جلوگیری از تصاحب تیکت همکار، گفت‌وگوی دوطرفه، اعلان و audit log.
3. ~~مدیریت فایل رزومه و نمایش کنترل‌شده~~ مسیرهای پایه، پاک‌سازی درخواست‌های منقضی/اسکن‌های stale و پاک‌سازی orphanهای staging اضافه شد؛ سیاست retention برای objectهای private و فرایند حذف حساب/شرکت هنوز لازم است.
4. ~~داشبورد آمار کارفرما~~ پیاده‌سازی شد؛ شمار آگهی‌ها، بازدیدها، قیف وضعیت درخواست‌ها، درخواست‌های اخیر و آگهی‌های پربازدید با scope عضویت شرکت.
5. ~~جستجوی ذخیره‌شده و اعلان ایمیل~~ پیاده‌سازی شد؛ CRUD مالک‌محور، فیلترهای جستجو، digest دوره‌ای برای ایمیل تأییدشده، lease با `SKIP LOCKED` و cursor پایدار برای batchهای چندمرحله‌ای.
6. ~~Job expiry scheduler و پاکسازی دوره‌ای توکن/نشست منقضی~~ پیاده‌سازی شد؛ مهلت ۳۰روزه از زمان انتشار، پردازش batch با `SKIP LOCKED` و اعلان/audit؛ cleanup نشست و token فقط ۳۰ روز پس از expiry.
7. ~~سیستم نوبت‌دهی و پذیرش مصاحبه~~ پیاده‌سازی شد؛ پیشنهاد حضوری/آنلاین/تلفنی، پذیرش/رد/لغو/تکمیل، جلوگیری از تداخل زمانی و اتصال به وضعیت درخواست.
8. صفحه وضعیت عمومی و endpoint تجمیعی سلامت پیاده‌سازی شد؛ probe مستقل Node.js برای readiness و status با HTTPS اجباری، timeout محدود، رد redirect و کد خروج مناسب مانیتور بیرونی اضافه و در CI آزمایش شد. نصب uptime monitor مستقل، کانال هشدار و تاریخچه رخدادها در محیط staging/Production باقی است.

### P2 — نسخه ۱ و فاز ۲
- پرداخت Sandbox و سپس درگاه واقعی.
- رزومه‌ساز و سرویس بازبینی رزومه.
- آزمون مهارت و نشان تأیید.
- شرکت چندکاربره و آژانس استخدام.
- مصاحبه ویدیویی و اپلیکیشن Native.
- ML فقط پس از جمع‌آوری داده باکیفیت و ارزیابی سوگیری.

## محدودیت‌ها و هشدارها

- Redis در مسیر برنامه برای distributed rate limiting فعال است؛ cache و queue عمومی هنوز طراحی/پیاده‌سازی نشده‌اند.
- کد اتصال S3-compatible و ClamAV به API اضافه شده است. GitHub Actions با image واقعی `clamav/clamav:1.5_base` اتصال daemon، اسکن stream سالم و تشخیص امضای EICAR را آزمایش می‌کند؛ اما daemon هنوز در محیط Production مستقر/پیکربندی نشده است. bucket/credentials/CORS واقعی S3 نیز تنظیم نشده‌اند، بنابراین آپلود تا زمان تنظیم وابستگی‌های محیط مقصد عمداً fail-closed و غیرقابل‌فعال‌سازی است. `.env.example` برای توسعه، تنظیمات S3 را خالی می‌گذارد؛ Production بدون S3 معتبر و HTTPS بالا نمی‌آید. SMS و پرداخت هنوز متصل نیستند.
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
- Added Ed25519 signature verification requiring at least two approvals from distinct users, authorities and permitted roles. Each signature binds the signer identity, authority, role and key ID to the same request snapshot.
- Trusted public keys and signer-role records remain caller-supplied; no key service, KMS/HSM, key revocation history, persistence or API/worker wiring was added.
- A verified threshold is evidence only: release, deletion, replay and automatic mutation remain explicitly false. Replay-resistant reservation is deferred to Stage 201.
- Migration/database/deployment operations were not part of this stage.
- Verification on the exact Stage 200 GitHub worktree: 53 API test files passed; 366 tests passed and 1 skipped. API lint reported zero warnings/errors; Nest API build and `git diff --check` passed.

## Stage 201 — In-Memory Deletion Approval Replay Reservation

- Added a process-local reservation store for Stage 200 evidence. It recomputes the canonical approval hash from the full payload and rejects a mismatch before reserving anything.
- A `(deletion_request_id, nonce)` pair and an approval hash can each be reserved only once. Identical retries are rejected as replay; nonce/hash reuse, invalid evidence and capacity exhaustion fail closed.
- Reservations are non-expiring, immutable receipts with a reservation ID, request version, approval hash and timestamp. A configurable capacity prevents unbounded growth; there is no release, delete or reset operation.
- The synchronous reservation method has no `await` point, so competing calls in one Node.js process cannot interleave between uniqueness checks and map insertion.
- Verification on the Stage 201 worktree: 54 API test files passed; 375 tests passed and 1 skipped. API lint reported zero warnings/errors; Nest API build and `git diff --check` passed.
- This store is process-local, non-durable and not shared between replicas; restart loses its reservations. Durable PostgreSQL tombstones and cross-replica uniqueness are deferred to Stage 202; uncertain COMMIT reconciliation is deferred to Stage 203. No API/worker wiring, migration, live database operation or deployment occurred.


## Stage 202 — Permanent Deletion Approval Replay Tombstones

- Added migration `0029_deletion_approval_replay_tombstones.sql` and the matching schema declaration. It stores only the nonce hash, never the raw nonce, and enforces unique request/nonce, approval hash, approval ID and reservation ID constraints.
- UPDATE/DELETE are rejected by an append-only trigger; tombstones have no expiry or cleanup path. A domain-separated nonce hashing helper and unit tests were added.
- GitHub Actions CI run #186 applied and validated migration 0029 on its disposable PostgreSQL 17 service; the concurrent migration test confirmed all 29 migrations were applied exactly once. No persistent development, staging or production database was changed. No database writer, transaction wrapper, API/worker integration or runtime activation was added. The migration includes a transaction-scoped insert function that sets `synchronous_commit=on`; callers must commit before acknowledging success. This guarantees local WAL flush, not remote standby application.
- Ambiguous COMMIT acknowledgement and reconciliation are deferred to Stage 203. This stage grants no hold release, deletion, replay or automatic mutation.

## Stage 203 — Ambiguous Deletion Approval COMMIT Reconciliation

- Added a fail-closed reconciler for ambiguous tombstone COMMIT acknowledgements. It compares both unique lookup keys: `(deletion_request_id, nonce_hash)` and `approval_hash`.
- `committed` requires both reads to return the exact same tombstone identity; `not_committed` requires both reads to return no row; disagreement is `conflict`; read failure is `unresolved`.
- Every outcome keeps retry, replay, release, deletion and automatic mutation disabled. The reconciler never retries an INSERT.
- The injected reader must use the authoritative primary; a lagging replica is not a valid reconciliation source. No DB adapter, transaction wiring, API/worker integration or deployment was added.
- Verification on the Stage 203 worktree: 56 API test files passed; 389 tests passed and 1 skipped. API lint reported zero warnings/errors; Nest API build and `git diff --check` passed.
