# کاربان (Karban)

پلتفرم کاریابی مهارت‌محور فارسی برای اتصال کارجو و کارفرما بر اساس مهارت، نه صرفاً عنوان آگهی.

![لوگوی کاربان](apps/web/public/karban-logo.svg)

## وضعیت فعلی

نسخه 0.1 در محیط توسعه:
- ثبت‌نام/ورود، تأیید ایمیل، refresh token rotation و RBAC.
- پروفایل کارجو، مهارت‌ها و کنترل نمایش عمومی.
- پروفایل شرکت و صف تأیید.
- ایجاد آگهی و صف بازبینی.
- جستجوی فارسی، فیلترها و پیشنهاد rule-based.
- درخواست استخدام، گردش وضعیت، پیام‌رسانی، داشبورد آمار کارفرما و جستجوی ذخیره‌شده با اعلان ایمیلی و برنامه‌ریزی مصاحبه با کنترل تداخل زمانی.
- علاقه‌مندی، اعلان، گزارش تخلف و گفت‌وگوی دوطرفه تیکت پشتیبانی.
- پنل مدیریت برای بررسی شرکت و آگهی، مدیریت دسته‌بندی/مهارت و صف پشتیبانی؛ پنل support با تخصیص و پاسخ‌گویی.
- PWA manifest و service worker پایه.
- PostgreSQL migrations و seed نمایشی.

**Production-ready نیست.** پیش از عرضه عمومی باید SMTP واقعی، TLS، provision و آزمون S3 خصوصی، backup/restore، مانیتورینگ، تست امنیت مستقل و بررسی حقوقی تکمیل شوند. Redis برای rate limiting توزیع‌شده در API فعال است؛ cache و queue عمومی هنوز پیاده‌سازی نشده‌اند.

## Stack

- Web: Next.js App Router, React, TypeScript, Tailwind CSS.
- API: NestJS, TypeScript, Drizzle ORM.
- DB: PostgreSQL.
- Infrastructure: Redis برای rate limiting توزیع‌شده، S3-compatible و ClamAV برای فایل‌های خصوصی در Production، Nginx و Docker Compose.
- Auth: Argon2id + short-lived JWT + HttpOnly refresh cookie.

## توسعه محلی

پیش‌نیازها: Node.js 24، npm، PostgreSQL 16+.

~~~bash
cp .env.example .env
# DATABASE_URL و JWT_ACCESS_SECRET و NODE_ENV=development را تنظیم کنید.
npm install
npm run db:migrate
npm run db:seed
npm run dev
~~~

- Web: http://localhost:3000
- API: http://localhost:4000/api/v1
- Health: http://localhost:4000/api/v1/health
- Readiness: http://localhost:4000/api/v1/health/ready

در Development، مسیر ثبت‌نام توکن آزمایشی تأیید ایمیل را برمی‌گرداند. در Production، SMTP باید پیکربندی شود و لینک تأیید از طریق ایمیل ارسال می‌شود.

## دستورات اصلی

~~~bash
npm run dev
npm run lint
npm test
npm run build
npm run db:migrate
npm run db:seed
npm run db:create-admin
npm run smoke
~~~

## ساختار

~~~text
apps/
  api/                 NestJS API
  web/                 Next.js PWA
database/
  migrations/          SQL migrations
docs/
  PRODUCT_BLUEPRINT.md سند اصلی محصول
  ARCHITECTURE.md      معماری فنی
  API.md               قرارداد REST
  DEPLOYMENT.md        راهنمای VPS/Docker
  BRAND.md             هویت بصری
  legal/               پیش‌نویس اسناد حقوقی
infra/
  nginx/               reverse proxy و TLS template
~~~

## مستندات مرجع

- [سند جامع محصول](docs/PRODUCT_BLUEPRINT.md)
- [معماری](docs/ARCHITECTURE.md)
- [API](docs/API.md)
- [استقرار VPS](docs/DEPLOYMENT.md)
- [سرویس‌دهندگان بیرونی](docs/INTEGRATIONS.md)
- [امنیت](docs/SECURITY.md)
- [وضعیت پروژه و ادامه کار](docs/PROJECT_STATUS.md)
- [برند](docs/BRAND.md)
- [شرایط استفاده](docs/legal/terms.md)
- [حریم خصوصی](docs/legal/privacy.md)

## نکات امنیتی

- فایل .env را commit نکنید.
- PostgreSQL و Redis را به اینترنت عمومی expose نکنید.
- در Production از JWT secret تصادفی و SMTP واقعی استفاده کنید.
- داده seed فقط برای Demo/Development است؛ حساب‌های آن suspended هستند.
- پیش از استقرار، backup و restore را در staging تمرین کنید.
- هرگز برای پاک‌سازی از docker compose down -v استفاده نکنید.

## مجوز

کد و دارایی‌های این Repository تا تعیین مجوز رسمی، خصوصی و بدون مجوز استفاده مجدد منتشر شده‌اند.
