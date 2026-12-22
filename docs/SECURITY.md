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
5. Redis: شبکه داخلی؛ فقط برای cache/queue، نه منبع حقیقت.
6. S3: bucket خصوصی؛ فایل عمومی فقط با تصمیم محصولی و بدون اطلاعات شخصی.

## کنترل‌های پیاده‌سازی‌شده
- Argon2id برای گذرواژه.
- Access JWT کوتاه‌عمر و Refresh Cookie HttpOnly.
- Refresh token به‌صورت hash در DB و rotation تک‌مصرف.
- بازیابی گذرواژه با توکن تصادفی ۳۲ بایتی؛ فقط SHA-256 توکن در DB ذخیره می‌شود، اعتبار ۳۰ دقیقه و مصرف یک‌باره دارد؛ مقدار خام فقط در محیط‌های صریحاً `development` و `test` برای smoke test بازگردانده می‌شود.
- درخواست بازیابی برای ایمیل‌های موجود و ناموجود پاسخ یکسان دارد؛ محدودیت نرخ IP و cooldown حساب اعمال می‌شود.
- پس از تغییر گذرواژه، تمام refresh sessionها در همان تراکنش باطل و رویداد امنیتی ثبت می‌شود؛ access tokenهای قبلی نیز به‌واسطه بررسی session رد می‌شوند.
- Replay detection و لغو نشست‌های فعال.
- Role guards برای نقش‌ها.
- DTO validation با whitelist و رد فیلدهای ناشناخته.
- UUID parsing در مسیرهای حساس.
- Rate limit برای ثبت‌نام، ورود، verify، پیام، گزارش و تیکت.
- Helmet و CORS با origin مشخص.
- SQL parameterization از طریق Drizzle.
- Audit log برای اقدامات مدیریتی.
- Candidate profile private by default.
- نقش‌های قابل‌جمع در جدول مستقل `user_roles`؛ `users.role` برای سازگاری و نقش پیش‌فرض حفظ شده است.
- نقش فعال در هر refresh session نگهداری می‌شود؛ access JWT جدید دارای `sid` است و در هر درخواست با نشست و عضویت نقش در DB تطبیق داده می‌شود.
- فعال‌سازی عمومی فقط برای `candidate` و `employer` مجاز است؛ `admin` و `support` از مسیر عمومی قابل‌دریافت نیستند.
- تغییر نقش نشست‌محور است و نشست‌های جداگانه‌ی یک حساب از یکدیگر مستقل می‌مانند.
- ثبت نقش در ثبت‌نام و ایجاد ادمین به‌صورت تراکنشی انجام می‌شود.
- تست‌های RBAC چندنقشی، جداسازی نشست و refresh replay.

## کنترل‌های ضروری پیش از Production
- HTTPS اجباری، HSTS پس از فعال‌سازی TLS و cookie Secure.
- MFA برای مدیران.
- تست تحویل واقعی SMTP و پایش خطاهای ارسال ایمیل بازیابی.
- SMS OTP با محدودیت تلاش و resend.
- S3 private bucket، signed URL، MIME/size validation و malware scan.
- رمزنگاری backup و storage volume.
- secret rotation و مدیریت دسترسی سرور.
- central logs/metrics/alerts با redaction.
- تست IDOR برای هر resource با مالکیت.
- تست brute-force، session fixation، CSRF، XSS و abuse.
- dependency/container scanning و patch cadence.
- فرآیند incident response و revoke-all-sessions.
- صف moderation برای پروفایل عمومی، شرکت، آگهی و انواع گزارش تخلف؛ همراه با دلیل رد، اعتراض و سابقه تصمیم.
- گزارش و رسیدگی به پیام‌ها/کاربران، محدودسازی ارسال انبوه و امکان تعلیق حساب با دلیل و audit.
- بازبینی حقوقی فرآیند notice/takedown و حفظ شواهد با حداقل‌سازی داده و دوره نگهداری مصوب.

## تهدیدها و پاسخ

| تهدید | کنترل موردنیاز |
|---|---|
| Credential stuffing | rate limit، MFA، هشدار ورود غیرعادی |
| Refresh token theft/replay | rotation، hash-at-rest، replay revocation |
| IDOR در درخواست/پیام | ownership checks در هر endpoint و integration tests |
| فایل مخرب | allowlist، size limit، scan، private bucket |
| افشای رزومه | signed URL کوتاه‌عمر، فقط employer مربوط به application |
| جعل شرکت | مدارک، تماس/استعلام، audit و بازبینی دو مرحله‌ای |
| Spam و آگهی جعلی | rate limit، صف محتوا، گزارش و suspension |
| SQL/NoSQL injection | query parameterization و DTO validation |
| XSS | escape در React، عدم render HTML خام |
| نشت secrets | .env خارج از Git، محدودیت permission، secret rotation |
| حذف/خرابی داده | backup خارج از VPS و restore drill |

## سیاست log
هرگز password، access/refresh token، OTP، شماره کارت، کد ملی یا متن کامل رزومه را log نکنید. IP و User-Agent فقط برای امنیت و در دوره نگهداری مصوب ذخیره شوند.
