# راهنمای استقرار کاربان روی VPS

این راهنما برای VPS موجود نوشته شده است. سرویس‌های کاربان در Docker جدا اجرا می‌شوند. PostgreSQL/Redis پروژه نباید روی IP عمومی bind شوند و نباید دیتابیس یا سرویس‌های پروژه‌های دیگر روی VPS دستکاری شوند.

## ۱. پیش‌نیازها

- Ubuntu 24.04 یا نسخه پشتیبانی‌شده.
- Docker Engine و Docker Compose Plugin.
- دامنه با رکورد A به IP سرور.
- دسترسی SSH محدود و کلیدمحور.
- پورت‌های عمومی 80 و 443؛ SSH فقط از IPهای مدیریتی.
- RAM کافی برای کل stack؛ daemon مربوط به ClamAV به‌تنهایی حدود ۴GB RAM می‌خواهد و PostgreSQL/API/Web/Redis نیز به headroom جداگانه نیاز دارند.
- فضای دیسک برای image، دیتابیس، log، signatureهای ClamAV و backup.

## ۲. دریافت کد و secrets

~~~bash
sudo install -d -m 0750 -o "$USER" -g "$USER" /opt/karban
cd /opt/karban
git clone <PRIVATE_REPOSITORY_URL> .
cp .env.example .env
chmod 600 .env
~~~

مقادیر .env را با مقادیر واقعی جایگزین کنید. برای secretها از مقادیر تصادفی مستقل استفاده کنید:

~~~bash
openssl rand -hex 48
~~~

حداقل موارد زیر باید تنظیم شوند:
- POSTGRES_PASSWORD
- REDIS_PASSWORD
- JWT_ACCESS_SECRET
- WEB_ORIGIN و WEB_PUBLIC_URL
- SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, MAIL_FROM
- COOKIE_SECURE=true
- MFA_ENCRYPTION_KEY: دقیقاً ۳۲ بایت کلید AES-256-GCM با قالب hex؛ با `openssl rand -hex 32` تولید و مستقل از دیتابیس backup شود.
- DATABASE_URL با همان گذرواژه PostgreSQL؛ گذرواژه باید حداقل ۳۲ بایت و با `POSTGRES_PASSWORD` دقیقاً یکسان باشد.
- REDIS_URL با همان گذرواژه Redis؛ host باید خصوصی باشد و URL نباید به loopback اشاره کند.
- S3_ENDPOINT، S3_REGION، S3_BUCKET، S3_ACCESS_KEY_ID، S3_SECRET_ACCESS_KEY و S3_FORCE_PATH_STYLE؛ bucket خصوصی و endpoint در Production حتماً HTTPS باشد.
- CLAMAV_HOST و CLAMAV_PORT؛ در Compose مقدار پیش‌فرض `clamav:3310` است.

API در Production هنگام startup placeholderها، secretهای ضعیف، hostهای loopback، originهای غیر HTTPS و تنظیمات ناقص SMTP را رد می‌کند. `WEB_PUBLIC_URL` باید یکی از originهای `WEB_ORIGIN` باشد. برای SMTP روی پورت‌هایی مانند 587، `SMTP_SECURE=false` به معنی STARTTLS اجباری با حداقل TLS 1.2 است؛ برای implicit TLS (معمولاً پورت 465)، `SMTP_SECURE=true` بگذارید. نام کاربری و گذرواژه SMTP در Production هر دو الزامی‌اند.

هیچ secret واقعی را در Git، پیام‌رسان، issue یا log قرار ندهید.

## ۳. DNS و Firewall

1. رکورد A دامنه و در صورت استفاده، www را تنظیم کنید.
2. رکورد AAAA را فقط در صورت پیکربندی صحیح IPv6 بسازید.
3. ورودی عمومی را به 80/443 محدود کنید.
4. پورت 3000، 4000، 5432 و 6379 نباید در Firewall یا Docker publish شوند.
5. SSH را به کلید عمومی و IP مدیریتی محدود کنید.

## ۴. Build و اجرای اولیه

در مسیر پروژه:

~~~bash
docker compose config
docker compose build
docker compose up -d postgres redis
docker compose up -d --build
~~~

سرویس migrate قبل از API اجرا می‌شود و migrationهای ثبت‌نشده را اعمال می‌کند. برای جلوگیری از race در deployهای هم‌زمان، runner یک PostgreSQL session-level advisory lock می‌گیرد؛ اگر lock ظرف ۶۰ ثانیه آزاد نشود، migration با خطا متوقف می‌شود. هر migration در transaction مستقل ثبت می‌شود و پس از موفقیت release lock انجام می‌شود. API فقط پس از موفقیت migration بالا می‌آید. API و migration با کاربر غیر-root اجرا می‌شوند؛ filesystem API read-only است و فقط `/tmp` موقت قابل نوشتن خواهد بود. از اجرای دستی SQL روی دیتابیس Production خودداری کنید مگر با برنامه rollback و backup.

بررسی وضعیت:

~~~bash
docker compose ps
docker compose logs --tail=100 api
docker compose logs --tail=100 web
curl -fsS http://127.0.0.1/api/v1/health/ready
~~~

## ۵. TLS با Let's Encrypt

ابتدا Nginx را با تنظیم HTTP در infra/nginx/default.conf بالا بیاورید. سپس گواهی را صادر کنید:

~~~bash
docker compose --profile certbot run --rm certbot certonly \
  --webroot -w /var/www/certbot \
  -d YOUR_DOMAIN -d www.YOUR_DOMAIN \
  --email YOUR_EMAIL --agree-tos --no-eff-email
~~~

فایل infra/nginx/karban-ssl.conf.example را کپی کنید، نام دامنه و مسیر گواهی را بررسی کنید و آن را به infra/nginx/default.conf تبدیل کنید. سپس:

~~~bash
docker compose exec nginx nginx -t
docker compose restart nginx
~~~

تمدید گواهی را با systemd timer یا cron زمان‌بندی کنید و پس از تمدید، Nginx را reload کنید. نمونه فرمان تمدید:

~~~bash
docker compose --profile certbot run --rm certbot renew --webroot -w /var/www/certbot
docker compose exec nginx nginx -s reload
~~~

تا پیش از فعال‌سازی TLS، ثبت‌نام واقعی و ورود عمومی را فعال نکنید.

## ۶. ایجاد مدیر اولیه

ایجاد مدیر فقط یک‌بار انجام شود. یک فایل env موقت با permission محدود خارج از Repository بسازید که شامل KARBAN_ADMIN_EMAIL و KARBAN_ADMIN_PASSWORD باشد؛ گذرواژه حداقل ۱۶ کاراکتر و منحصربه‌فرد باشد.

~~~bash
docker compose run --rm --no-deps --env-file /root/karban-admin.env api \
  node apps/api/scripts/create-admin-prod.mjs
shred -u /root/karban-admin.env
~~~

فایل env موقت را در shell history یا log چاپ نکنید. پس از ورود نخست، مدیر باید TOTP را ثبت و recovery codeها را در password manager یا محل امن ذخیره کند. حساب‌های admin و support در Production بدون MFA نمی‌توانند session ایجاد یا refresh کنند. در اولین ورود Production، sessionهای قدیمی فاقد `mfa_verified_at` باطل می‌شوند و ورود مجدد همراه با enrollment لازم است.

### بازیابی اضطراری MFA مدیر

اگر مدیر authenticator و همه recovery codeها را از دست داد، فقط اپراتور مجاز سرور می‌تواند MFA را reset کند. این عملیات تمام نشست‌های حساب را revoke می‌کند و در ورود بعدی enrollment جدید اجباری خواهد بود:

~~~bash
umask 077
cat > /root/karban-mfa-reset.env <<'EOF'
KARBAN_MFA_RESET_EMAIL=admin@YOUR_DOMAIN
KARBAN_MFA_RESET_CONFIRM=RESET_MFA
EOF
docker compose run --rm --no-deps --env-file /root/karban-mfa-reset.env api \\
  node apps/api/scripts/reset-privileged-mfa-prod.mjs
shred -u /root/karban-mfa-reset.env
~~~

این script فقط حساب دارای نقش admin/support را می‌پذیرد، داده MFA/recovery/challenge را در یک transaction پاک می‌کند، تمام refresh sessionها را باطل و audit ثبت می‌کند. از آن به‌عنوان روش معمول غیرفعال‌کردن MFA استفاده نکنید. `MFA_ENCRYPTION_KEY` باید backup جداگانه و دسترسی محدود داشته باشد؛ بدون آن secretهای TOTP ذخیره‌شده قابل رمزگشایی نیستند.

## ۷. Seed

Seed نمایشی فقط برای Development یا محیط Demo است. روی Production واقعی دستور seed اجرا نکنید؛ داده نمونه نباید با کاربر واقعی مخلوط شود.

~~~bash
npm run db:seed -w apps/api
~~~

## ۸. Backup و Restore

حداقل:
- هر روز pg_dump با فرمت custom.
- رمزنگاری backup پیش از انتقال به فضای خارج از VPS.
- نگهداری چند نسخه روزانه/هفتگی.
- backup فایل‌ها پس از اضافه‌شدن S3 با versioning/lifecycle.
- تست restore ماهانه در محیط جدا.

نمونه dump:

~~~bash
umask 077
docker compose exec -T postgres pg_dump -U karban -Fc karban > /secure-backup/karban-$(date +%F).dump
~~~

این فایل به‌تنهایی backup کافی نیست؛ باید رمزنگاری و به مقصد خارج از سرور منتقل شود. Restore را فقط در دیتابیس جداگانه تمرین کنید:

~~~bash
docker compose exec -T postgres createdb -U karban karban_restore_test
cat /secure-backup/karban-YYYY-MM-DD.dump | docker compose exec -T postgres pg_restore -U karban -d karban_restore_test --no-owner
~~~

هرگز برای پاک‌سازی از docker compose down -v استفاده نکنید؛ این دستور می‌تواند volume دیتابیس را حذف کند.

## ۹. به‌روزرسانی

- ابتدا CI باید lint، test و build را موفق کند.
- از tag/commit قابل rollback استفاده کنید.
- backup تازه بگیرید.
- docker compose build و docker compose up -d.
- healthcheck و logها را بررسی کنید.
- migrationهای destructive فقط با برنامه مهاجرت جداگانه اجرا شوند.

## ۱۰. عیب‌یابی و مانیتورینگ

~~~bash
docker compose ps
docker compose logs -f api
docker compose logs -f web
docker compose logs -f nginx
docker stats
df -h
free -h
~~~

شاخص‌های لازم: 5xx، p95 latency، CPU/RAM، disk، PostgreSQL connections، failed login، email delivery، queue depth، backup age و TLS expiry.

## ۱۱. محدودیت‌های فعلی

- Redis برای rate limiting توزیع‌شده با شمارنده اتمیک بین replicaها فعال است؛ cache و queue عمومی هنوز پیاده‌سازی نشده‌اند.
- SMTP adapter آماده است؛ credentials، DNS و تحویل واقعی باید تست شوند.
- کد S3-compatible و جریان private upload/download پیاده‌سازی شده‌اند؛ اما provider، bucket، credentials محدود، CORS و IAM واقعی هنوز تنظیم نشده‌اند.
- ClamAV در Compose تعریف شده است؛ دریافت signatureها و آزمون daemon واقعی در staging باید انجام شود. تا تکمیل این تنظیمات، مسیر upload عمداً fail-closed و غیرقابل استفاده است.
- backup زمان‌بندی‌شده و metrics/alerting هنوز باید روی VPS نصب شوند.
- Docker build و `docker compose config` در GitHub Actions اجرا می‌شوند؛ اجرای کامل Compose، بررسی runtime، TLS واقعی و smoke test روی سرور staging هنوز الزامی است.
