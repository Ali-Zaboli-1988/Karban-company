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
cp .env.api.example .env.api
chmod 600 .env .env.api
~~~

مقادیر `.env` را با تنظیمات برنامه و مقادیر `.env.api` را با تنظیمات و کلیدهای اختصاصی bucket خصوصی S3 تکمیل کنید. فایل `.env.api` فقط به سرویس API تزریق می‌شود؛ آن را در Git یا log قرار ندهید. برای secretها از مقادیر تصادفی مستقل استفاده کنید:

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

## ۸. Backup و Restore رمزنگاری‌شده

ابزارهای مخزن برای بکاپ PostgreSQL به‌صورت stream طراحی شده‌اند؛ dump خام روی دیسک نوشته نمی‌شود و خروجی `pg_dump` مستقیماً با AES-256-GCM رمزنگاری می‌شود. فایل رمزنگاری‌شده فقط موقتاً با permission محدود ساخته و پس از upload حذف می‌شود. مقصد باید یک bucket خصوصی و مستقل از bucket فایل‌های کاربران باشد.

### آماده‌سازی مقصد و کلید

1. یک bucket اختصاصی در S3-compatible provider بسازید؛ Public Access و ACL عمومی خاموش، versioning روشن و lifecycle مطابق سیاست retention مصوب تنظیم شود.
2. دو credential مستقل بسازید: کلید زمان‌بندی بکاپ فقط `PutObject` روی prefix بکاپ داشته باشد؛ کلید بازیابی فقط `GetObject` روی همان prefix داشته باشد و جداگانه نگهداری شود. هیچ‌کدام نباید به bucket فایل‌های کاربران یا حساب مدیریتی provider دسترسی داشته باشند.
3. کلید ۳۲ بایتی مستقل از `MFA_ENCRYPTION_KEY` بسازید و شناسهٔ نسخهٔ آن را تعیین کنید:

~~~bash
openssl rand -hex 32
~~~

4. مقادیر `BACKUP_S3_ENDPOINT`، `BACKUP_S3_REGION`، `BACKUP_S3_BUCKET`، `BACKUP_APP_FILES_BUCKET` (دقیقاً برابر مقدار `S3_BUCKET` در `.env.api`)، `BACKUP_S3_ACCESS_KEY_ID`، `BACKUP_S3_SECRET_ACCESS_KEY`، `BACKUP_S3_FORCE_PATH_STYLE`، `BACKUP_S3_PREFIX`، `BACKUP_ENCRYPTION_KEY` و `BACKUP_ENCRYPTION_KEY_ID` را در فایل خارج از Repository مانند `/etc/karban/backup.env` قرار دهید. دسترسی فایل فقط برای root باشد:

~~~bash
sudo install -d -m 0700 /etc/karban
sudo install -m 0600 /dev/null /etc/karban/backup.env
sudoedit /etc/karban/backup.env
~~~

کلید رمزنگاری را در محل امن مستقل و offline نیز نگهداری کنید. بدون کلید صحیح، backup قابل بازیابی نیست. هنگام rotation، کلیدهای قدیمی و شناسهٔ آن‌ها را تا پایان دورهٔ نگهداری تمام backupهای مربوطه حفظ کنید. کلید را در Git، issue، log یا پیام‌رسان قرار ندهید.

### اجرای دستی بکاپ

از ریشهٔ پروژه اجرا کنید:

~~~bash
cd /opt/karban
sudo /usr/bin/node --env-file=/etc/karban/backup.env apps/api/scripts/backup-postgres.mjs
~~~

اسکریپت از `docker compose exec` برای اجرای `pg_dump` داخل سرویس PostgreSQL استفاده می‌کند، خروجی را stream و رمزنگاری می‌کند و سپس در bucket اختصاصی قرار می‌دهد. نام object یکتا و زمان‌دار است؛ اسکریپت هیچ backup قدیمی را حذف نمی‌کند. خطای dump یا upload باعث خروج با کد غیرصفر می‌شود. نسخهٔ فعلی برای یک `PutObject` تا سقف ۵ GiB طراحی شده و پیش از عبور دیتابیس از این حد باید multipart upload اضافه شود.

### زمان‌بندی روزانه با systemd

فایل‌های آماده در `infra/systemd/` قرار دارند. پس از clone کد در `/opt/karban` و آماده‌سازی فایل secrets:

~~~bash
sudo install -m 0644 infra/systemd/karban-backup.service /etc/systemd/system/
sudo install -m 0644 infra/systemd/karban-backup.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now karban-backup.timer
sudo systemctl start karban-backup.service
sudo systemctl status karban-backup.service
sudo systemctl list-timers karban-backup.timer
~~~

Timer روزانه ساعت ۰۱:۳۰ به وقت محلی سرور با حداکثر ۱۵ دقیقه تأخیر تصادفی اجرا می‌شود و اجرای ازدست‌رفته پس از روشن‌شدن مجدد سرور را جبران می‌کند. سرویس با اولویت CPU/I/O پایین و timeout دو ساعته اجرا می‌شود. سرویس با root اجرا می‌شود تا به Docker socket دسترسی داشته باشد؛ عضویت در گروه `docker` نیز عملاً دسترسی root-equivalent است. دسترسی به unit و فایل `/etc/karban/backup.env` را محدود کنید. لاگ اجرا با `journalctl -u karban-backup.service` قابل بررسی است.

### Restore آزمایشی در دیتابیس جدا

ابتدا نام دقیق object را از پنل/provider بردارید. فایل `/etc/karban/restore.env` را با permission `0600` بسازید (برای نمونه با `sudo install -m 0600 /dev/null /etc/karban/restore.env`) و دو متغیر `BACKUP_RESTORE_S3_ACCESS_KEY_ID` و `BACKUP_RESTORE_S3_SECRET_ACCESS_KEY` (credential فقط-خواندنی) را در آن قرار دهید. اگر backup با کلید قدیمی‌تری ساخته شده، `BACKUP_ENCRYPTION_KEY` و `BACKUP_ENCRYPTION_KEY_ID` متناظر را نیز در همین فایل قرار دهید. در Node.js، هنگام استفاده از چند گزینهٔ `--env-file`، مقدار فایل اول بر فایل‌های بعدی اولویت دارد؛ بنابراین فایل `restore.env` باید پیش از `backup.env` معرفی شود تا credential و کلید بازیابی بر مقادیر احتمالی فایل اصلی اولویت داشته باشند. متغیرهای محیطی‌ای که پیش از اجرای Node تنظیم شده‌اند همچنان بر مقادیر فایل‌ها اولویت دارند. سپس با همان `BACKUP_ENCRYPTION_KEY_ID` و کلید متناظر، نام یک دیتابیس تازه با پیشوند `karban_restore_` تعیین کنید:

~~~bash
cd /opt/karban
sudo env BACKUP_RESTORE_CONFIRM=RESTORE_TO_SEPARATE_DATABASE \
  BACKUP_RESTORE_DATABASE=karban_restore_YYYYMMDD \
  BACKUP_OBJECT_KEY='karban/database/YYYY/MM/DD/backup-name.dump.krbk' \
  /usr/bin/node --env-file=/etc/karban/restore.env --env-file=/etc/karban/backup.env apps/api/scripts/restore-postgres-backup.mjs
~~~

اسکریپت metadata و شناسهٔ کلید، اندازه و اصالت AES-GCM را بررسی می‌کند، archive را با `pg_restore --list` اعتبارسنجی می‌کند و فقط یک دیتابیس جدید با پیشوند `karban_restore_` می‌سازد. اگر آن نام از قبل وجود داشته باشد، restore متوقف می‌شود؛ دیتابیس اصلی `karban` هرگز مقصد این ابزار نیست. در صورت شکست restore، دیتابیس آزمایشی ممکن است ناقص باقی بماند؛ پس از بررسی log آن را دستی حذف کنید. موفقیت فرمان به‌تنهایی جایگزین بررسی تعداد migrationها، جدول‌ها و داده‌های کلیدی نیست.

**محدودیت فعلی:** رمزنگاری stream، رد tampering و wrong-key و round-trip در CI تست می‌شوند؛ اما اتصال به provider واقعی، اجرای timer روی VPS و restore ماهانه در محیط جدا هنوز باید پس از provision مقصد انجام شوند. برای حذف نسخه‌های قدیمی فقط lifecycle مصوب provider را به‌کار ببرید؛ این اسکریپت هیچ حذف خودکاری انجام نمی‌دهد.

هرگز برای پاک‌سازی از `docker compose down -v` استفاده نکنید؛ این دستور می‌تواند volume دیتابیس را حذف کند.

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

### Probe مستقل سلامت برای مانیتور بیرونی

اسکریپت `apps/api/scripts/production-healthcheck.mjs` برای اجرا از یک مانیتور مستقل (ترجیحاً خارج از VPS برنامه) آماده است. این probe هر دو endpoint زیر را بررسی می‌کند:

- `/api/v1/health/ready`: آمادگی API و وابستگی‌های الزامی Production شامل PostgreSQL، S3، ClamAV و Redis.
- `/api/v1/health/status`: وضعیت تجمیعی عمومی؛ مقدار مورد انتظار `operational` است.

روی runner مانیتورینگ، متغیر `KARBAN_HEALTHCHECK_BASE_URL=https://karban.example` را تنظیم و با Node.js 24 اجرا کنید:

~~~bash
node apps/api/scripts/production-healthcheck.mjs
~~~

در صورت شکست هر endpoint، timeout، پاسخ نامعتبر یا وضعیت degraded، فرایند با کد خروج غیرصفر تمام می‌شود تا مانیتور بیرونی بتواند alert ایجاد کند. timeout پیش‌فرض هر درخواست ۵ ثانیه است و با `KARBAN_HEALTHCHECK_TIMEOUT_MS` بین ۱۰۰ تا ۳۰٬۰۰۰ میلی‌ثانیه قابل تنظیم است. redirect دنبال نمی‌شود؛ URL باید HTTPS و فقط شامل origin باشد. HTTP فقط برای loopback در تست مجاز است. این probe هیچ دادهٔ محرمانه یا جزئیات وابستگی‌ها را در خروجی چاپ نمی‌کند.

این اسکریپت به‌تنهایی مانیتورینگ یا ارسال هشدار ایجاد نمی‌کند؛ باید از یک uptime monitor مستقل با حداقل دو منطقهٔ بررسی، فاصلهٔ بررسی ۱ دقیقه، timeout حداکثر ۱۰ ثانیه، و اعلام incident پس از ۲ شکست متوالی استفاده شود. بازیابی پس از ۲ موفقیت متوالی ثبت شود. هشدارهای بحرانی برای 5xx پایدار، readiness ناموفق، فضای دیسک کمتر از ۱۵٪، backup قدیمی‌تر از ۲۶ ساعت، TLS با کمتر از ۱۴ روز اعتبار و عدم تحویل ایمیل فعال شوند. آستانه‌ها پیش از Production با ظرفیت واقعی و سیاست عملیاتی بازبینی شوند.

شاخص‌های تکمیلی: 5xx، p95 latency، CPU/RAM، disk، PostgreSQL connections، failed login، email delivery، queue depth، backup age و TLS expiry. از ثبت token، محتوای پیام، اطلاعات شخصی، connection string یا secret در metric/alert خودداری کنید.

## ۱۱. محدودیت‌های فعلی

- Redis برای rate limiting توزیع‌شده با شمارنده اتمیک بین replicaها فعال است؛ cache و queue عمومی هنوز پیاده‌سازی نشده‌اند.
- SMTP adapter آماده است؛ credentials، DNS و تحویل واقعی باید تست شوند.
- کد S3-compatible و جریان private upload/download پیاده‌سازی شده‌اند؛ اما provider، bucket، credentials محدود، CORS و IAM واقعی هنوز تنظیم نشده‌اند.
- ClamAV در Compose تعریف شده است؛ دریافت signatureها و آزمون daemon واقعی در staging باید انجام شود. تا تکمیل این تنظیمات، مسیر upload عمداً fail-closed و غیرقابل استفاده است.
- ابزار بکاپ رمزنگاری‌شده، restore ایزوله و systemd timer در مخزن آماده‌اند؛ نصب timer، اتصال bucket واقعی و restore drill روی VPS/staging هنوز انجام نشده‌اند. metrics/alerting نیز هنوز باید راه‌اندازی شوند.
- Docker build و `docker compose config` در GitHub Actions اجرا می‌شوند؛ اجرای کامل Compose، بررسی runtime، TLS واقعی و smoke test روی سرور staging هنوز الزامی است.
