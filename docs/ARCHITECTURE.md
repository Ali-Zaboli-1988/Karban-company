# معماری فنی کاربان

سند مرجع معماری، مکمل `PRODUCT_BLUEPRINT.md` است. معماری MVP یک **Modular Monolith** است؛ جداسازی منطقی ماژول‌ها از ابتدا حفظ می‌شود، اما سرویس‌های مستقل برای تیم کوچک هزینه عملیاتی غیرضروری ایجاد نمی‌کنند.

## اجزای واقعی Repository

- `apps/web`: Next.js App Router، TypeScript، Tailwind، RTL، PWA.
- `apps/api`: NestJS، DTO validation، JWT، RBAC، Drizzle ORM.
- `database/migrations`: SQL migrations نسخه‌بندی‌شده.
- `docs`: PRD، عملیات، حقوقی و راهنمای محصول.
- `infra/nginx`: reverse proxy و نمونه TLS.
- `docker-compose.yml`: سرویس‌های Web/API/PostgreSQL/Redis/ClamAV/Nginx.

## جریان درخواست

1. مرورگر از طریق HTTPS به Nginx وصل می‌شود.
2. مسیرهای عمومی وب به Next.js و `/api/*` به NestJS هدایت می‌شوند.
3. NestJS احراز هویت و Role Guard را اجرا می‌کند.
4. داده از PostgreSQL خوانده/نوشته می‌شود.
5. رخدادهای حساس مدیریتی در `audit_logs` ثبت می‌شوند.

## ماژول‌های Backend

| ماژول | مسئولیت |
|---|---|
| Auth | ثبت‌نام، ورود، تأیید ایمیل، refresh rotation، logout و پاک‌سازی دوره‌ای token/session منقضی |
| Email | ارسال ایمیل تأیید از طریق SMTP؛ نیازمند تنظیم Production |
| Candidates | پروفایل و مهارت |
| Companies | پروفایل شرکت و عضویت |
| Taxonomy | فهرست عمومی دسته‌ها/مهارت‌های فعال، مدیریت admin، soft deactivation و اعتبارسنجی انتخاب مهارت |
| Jobs | ایجاد، جستجو، جزئیات، ذخیره، پیشنهاد و انقضای دوره‌ای آگهی‌های منتشرشده |
| Applications | درخواست استخدام، state machine و آمار تجمیعی employer بر اساس عضویت شرکت |
| SavedSearches | CRUD مالک‌محور جستجو، digest ایمیلی زمان‌بندی‌شده و cursor/lease توزیع‌شده |
| Health | liveness/readiness داخلی و وضعیت عمومی تجمیعی بدون افشای dependency details |
| Appointments | زمان‌بندی مصاحبه، پاسخ کارجو، لغو/تکمیل و کنترل تداخل در سطح کارجو و شرکت |
| Messaging | گفت‌وگو و پیام |
| Notifications | اعلان داخل برنامه |
| Reports | گزارش تخلف |
| Support | تیکت، تاریخچه پیام تغییرناپذیر، تخصیص اتمیک، پاسخ دوطرفه، اعلان و audit |
| Admin | بازبینی شرکت/آگهی/مدارک، گزارش، مدیریت Taxonomy و audit |

## مدل احراز هویت

- Access token: JWT کوتاه‌عمر.
- Refresh token: مقدار تصادفی، فقط hash در دیتابیس، کوکی HttpOnly.
- Refresh rotation: هر بار refresh، توکن قبلی باطل و توکن جدید صادر می‌شود.
- Replay: استفاده مجدد از توکن قبلی، نشست‌های فعال را لغو می‌کند.
- Role guard: نقش‌های candidate، employer، admin و support.
- Cookie در Production باید Secure و SameSite مناسب داشته باشد.

## وضعیت اجزای جانبی

| جزء | وضعیت |
|---|---|
| PostgreSQL | متصل و عملیاتی |
| Redis | storage توزیع‌شده rate limiting با Lua اتمیک؛ cache و queue عمومی هنوز پیاده‌سازی نشده‌اند |
| SMTP | Adapter آماده؛ credentials و provider باید تنظیم شوند |
| SMS | هنوز Adapter و provider متصل نشده |
| S3-compatible | جریان private upload/download، presigned URL، staging/private و reconciliation پیاده‌سازی شده؛ provider واقعی و CORS/IAM هنوز provision و آزمون نشده‌اند |
| Zarinpal | پرداخت واقعی خارج از MVP؛ sandbox بعداً |
| Observability | log پایه؛ metrics/tracing/alerting نیازمند تکمیل |
| Backup | runbook لازم است؛ job زمان‌بندی‌شده هنوز نصب نشده |

## اصول امنیتی

- PostgreSQL و Redis فقط روی شبکه داخلی Docker.
- تمام ورودی‌ها با DTO اعتبارسنجی می‌شوند.
- شناسه‌های UUID در مسیرهای حساس Parse می‌شوند.
- متن کاربر هنگام نمایش باید escape شود؛ HTML خام از کاربر پذیرفته نشود.
- رزومه و مدارک شرکت در bucket خصوصی ذخیره می‌شوند؛ فایل تا عبور از بررسی magic bytes و ClamAV فعال یا قابل دانلود نمی‌شود.
- secrets در Git، image layer یا log قرار نگیرند.
- API نباید به اعتماد UI تکیه کند؛ تمام مجوزها سمت سرور کنترل شوند.
