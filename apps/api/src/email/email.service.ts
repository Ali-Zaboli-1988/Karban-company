import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import nodemailer from 'nodemailer';

@Injectable()
export class EmailService {
  constructor(private readonly config: ConfigService) {}

  async sendPasswordReset(to: string, token: string): Promise<void> {
    const host = this.config.get<string>('SMTP_HOST');
    const from = this.config.get<string>('MAIL_FROM');
    if (!host || !from) {
      throw new ServiceUnavailableException('سرویس ارسال ایمیل هنوز پیکربندی نشده است.');
    }

    const port = Number(this.config.get('SMTP_PORT', 587));
    const secure = this.config.get('SMTP_SECURE', 'false') === 'true';
    const user = this.config.get<string>('SMTP_USER');
    const pass = this.config.get<string>('SMTP_PASSWORD');
    const transporter = nodemailer.createTransport({
      host,
      port,
      secure,
      requireTLS: !secure,
      tls: { minVersion: 'TLSv1.2' },
      ...(user && pass ? { auth: { user, pass } } : {}),
      connectionTimeout: 8_000,
      greetingTimeout: 8_000,
      socketTimeout: 12_000,
    });

    const baseUrl = this.config.get<string>('WEB_PUBLIC_URL', this.config.get<string>('WEB_ORIGIN', 'https://karban.example'));
    const resetUrl = baseUrl.replace(/\/$/, '') + '/reset-password#token=' + encodeURIComponent(token);
    await transporter.sendMail({
      from,
      to,
      subject: 'بازیابی گذرواژه حساب کاربان',
      text: [
        'برای تنظیم گذرواژه جدید حساب کاربان، پیوند زیر را باز کنید:',
        resetUrl,
        '',
        'اگر این درخواست را شما ثبت نکرده‌اید، این پیام را نادیده بگیرید.',
        'این پیوند یک‌بارمصرف است و پس از ۳۰ دقیقه منقضی می‌شود.',
      ].join('\n'),
      html: '<div dir="rtl" style="font-family:Tahoma,sans-serif;line-height:2;color:#142c36">' +
        '<h2>بازیابی گذرواژه کاربان</h2>' +
        '<p>برای تنظیم گذرواژه جدید، روی پیوند زیر کلیک کنید:</p>' +
        '<p><a href="' + resetUrl + '" style="display:inline-block;padding:12px 20px;background:#087e78;color:#fff;text-decoration:none;border-radius:8px">تنظیم گذرواژه جدید</a></p>' +
        '<p>این پیوند یک‌بارمصرف و دارای اعتبار ۳۰ دقیقه‌ای است.</p>' +
        '<p>اگر این درخواست را شما ثبت نکرده‌اید، پیام را نادیده بگیرید.</p></div>',
    });
  }

  async sendVerification(to: string, token: string): Promise<void> {
    const host = this.config.get<string>('SMTP_HOST');
    const from = this.config.get<string>('MAIL_FROM');
    if (!host || !from) {
      throw new ServiceUnavailableException('سرویس ارسال ایمیل هنوز پیکربندی نشده است.');
    }

    const port = Number(this.config.get('SMTP_PORT', 587));
    const secure = this.config.get('SMTP_SECURE', 'false') === 'true';
    const user = this.config.get<string>('SMTP_USER');
    const pass = this.config.get<string>('SMTP_PASSWORD');
    const transporter = nodemailer.createTransport({
      host,
      port,
      secure,
      requireTLS: !secure,
      tls: { minVersion: 'TLSv1.2' },
      ...(user && pass ? { auth: { user, pass } } : {}),
      connectionTimeout: 8_000,
      greetingTimeout: 8_000,
      socketTimeout: 12_000,
    });

    const baseUrl = this.config.get<string>('WEB_PUBLIC_URL', this.config.get<string>('WEB_ORIGIN', 'https://karban.example'));
    const verificationUrl = baseUrl.replace(/\/$/, '') + '/verify-email?token=' + encodeURIComponent(token);
    await transporter.sendMail({
      from,
      to,
      subject: 'تأیید نشانی ایمیل در کاربان',
      text: [
        'برای فعال‌سازی حساب کاربان، پیوند زیر را باز کنید:',
        verificationUrl,
        '',
        'اگر این درخواست را شما ثبت نکرده‌اید، این پیام را نادیده بگیرید.',
        'این پیوند یک‌بارمصرف است و پس از ۲۴ ساعت منقضی می‌شود.',
      ].join('\n'),
      html: '<div dir="rtl" style="font-family:Tahoma,sans-serif;line-height:2;color:#142c36">' +
        '<h2>تأیید ایمیل کاربان</h2>' +
        '<p>برای فعال‌سازی حساب، روی پیوند زیر کلیک کنید:</p>' +
        '<p><a href="' + verificationUrl + '" style="display:inline-block;padding:12px 20px;background:#087e78;color:#fff;text-decoration:none;border-radius:8px">تأیید ایمیل</a></p>' +
        '<p>این پیوند یک‌بارمصرف و دارای اعتبار ۲۴ ساعته است.</p>' +
        '<p>اگر این درخواست را شما ثبت نکرده‌اید، پیام را نادیده بگیرید.</p></div>',
    });
  }
}
