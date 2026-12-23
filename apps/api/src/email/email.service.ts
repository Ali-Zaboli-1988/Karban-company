import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import nodemailer from 'nodemailer';
import type { SavedSearchFilters } from '../database/schema.js';

type SavedSearchEmailJob = { title: string; slug: string; city: string | null; companyName: string };

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] ?? character);
}

@Injectable()
export class EmailService {
  constructor(private readonly config: ConfigService) {}

  async sendPasswordReset(to: string, token: string): Promise<void> {
    const { from, transporter } = this.createTransporter();
    const baseUrl = this.baseUrl();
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
    const { from, transporter } = this.createTransporter();
    const baseUrl = this.baseUrl();
    const verificationUrl = baseUrl.replace(/\/$/, '') + '/verify-email#token=' + encodeURIComponent(token);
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
  async sendCompanyInvitation(to: string, token: string, companyName: string, role: 'recruiter' | 'viewer'): Promise<void> {
    const { from, transporter } = this.createTransporter();
    const baseUrl = this.baseUrl();
    const invitationUrl = baseUrl.replace(/\/$/, '') + '/company-invitations/accept#token=' + encodeURIComponent(token);
    const safeCompanyName = escapeHtml(companyName);
    const roleLabel = role === 'recruiter' ? 'کارشناس استخدام' : 'مشاهده‌گر';
    await transporter.sendMail({
      from,
      to,
      subject: 'دعوت همکاری در کاربان',
      text: [
        'برای پیوستن به شرکت «' + companyName + '» در کاربان با نقش «' + roleLabel + '»، پیوند زیر را باز کنید:',
        invitationUrl,
        '',
        'برای پذیرش باید با حساب کارفرمایی فعال و ایمیل تأییدشده همین نشانی وارد شوید.',
        'این دعوت پس از ۷ روز منقضی می‌شود و فقط یک‌بار قابل استفاده است.',
        'اگر انتظار این دعوت را نداشتید، پیام را نادیده بگیرید.',
      ].join('\n'),
      html: '<div dir="rtl" style="font-family:Tahoma,sans-serif;line-height:2;color:#142c36">' +
        '<h2>دعوت همکاری در کاربان</h2>' +
        '<p>شما برای پیوستن به شرکت <strong>' + safeCompanyName + '</strong> با نقش «' + roleLabel + '» دعوت شده‌اید.</p>' +
        '<p><a href="' + invitationUrl + '" style="display:inline-block;padding:12px 20px;background:#087e78;color:#fff;text-decoration:none;border-radius:8px">مشاهده و پذیرش دعوت</a></p>' +
        '<p>برای پذیرش باید با حساب کارفرمایی فعال و ایمیل تأییدشده همین نشانی وارد شوید.</p>' +
        '<p>این دعوت پس از ۷ روز منقضی می‌شود و فقط یک‌بار قابل استفاده است.</p>' +
        '<p>اگر انتظار این دعوت را نداشتید، پیام را نادیده بگیرید.</p></div>',
    });
  }

  async sendCompanyOwnershipTransfer(
    to: string,
    token: string,
    companyName: string,
    formerOwnerRole: 'recruiter' | 'viewer',
  ): Promise<void> {
    const { from, transporter } = this.createTransporter();
    const baseUrl = this.baseUrl();
    const transferUrl = baseUrl.replace(/\/$/, '') + '/company-ownership/accept#token=' + encodeURIComponent(token);
    const safeCompanyName = escapeHtml(companyName);
    const formerRoleLabel = formerOwnerRole === 'recruiter' ? 'کارشناس استخدام' : 'مشاهده‌گر';
    await transporter.sendMail({
      from,
      to,
      subject: 'درخواست انتقال مالکیت شرکت در کاربان',
      text: [
        'مالک فعلی شرکت «' + companyName + '» درخواست کرده است مالکیت شرکت به حساب شما منتقل شود.',
        'پس از پذیرش، نقش مالک برای شما فعال و نقش مالک قبلی به «' + formerRoleLabel + '» تبدیل می‌شود.',
        transferUrl,
        '',
        'برای پذیرش باید با حساب کارفرمایی فعال و ایمیل تأییدشده همین نشانی وارد شوید.',
        'این پیوند پس از ۲۴ ساعت منقضی می‌شود و فقط یک‌بار قابل استفاده است.',
        'اگر انتظار این درخواست را نداشتید، آن را نادیده بگیرید و با مالک فعلی شرکت تماس بگیرید.',
      ].join('\n'),
      html: '<div dir="rtl" style="font-family:Tahoma,sans-serif;line-height:2;color:#142c36">' +
        '<h2>درخواست انتقال مالکیت شرکت</h2>' +
        '<p>مالک فعلی شرکت <strong>' + safeCompanyName + '</strong> درخواست کرده است مالکیت شرکت به حساب شما منتقل شود.</p>' +
        '<p>پس از پذیرش، نقش مالک برای شما فعال و نقش مالک قبلی به «' + formerRoleLabel + '» تبدیل می‌شود.</p>' +
        '<p><a href="' + transferUrl + '" style="display:inline-block;padding:12px 20px;background:#087e78;color:#fff;text-decoration:none;border-radius:8px">بررسی و پذیرش انتقال</a></p>' +
        '<p>برای پذیرش باید با حساب کارفرمایی فعال و ایمیل تأییدشده همین نشانی وارد شوید.</p>' +
        '<p>این پیوند پس از ۲۴ ساعت منقضی می‌شود و فقط یک‌بار قابل استفاده است.</p>' +
        '<p>اگر انتظار این درخواست را نداشتید، آن را نادیده بگیرید و با مالک فعلی شرکت تماس بگیرید.</p></div>',
    });
  }

  async sendSavedSearchMatches(
    to: string,
    searchName: string,
    filters: SavedSearchFilters,
    matches: SavedSearchEmailJob[],
  ): Promise<void> {
    if (matches.length === 0) return;
    const { from, transporter } = this.createTransporter();
    const baseUrl = this.baseUrl();
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) {
      if (typeof value === 'string' && value.trim()) params.set(key, value);
    }
    const searchUrl = `${baseUrl}/jobs?${params.toString()}`;
    const textRows = matches.map((job) => `• ${job.title} — ${job.companyName}، ${job.city ?? 'شهر نامشخص'}: ${baseUrl}/jobs/${encodeURIComponent(job.slug)}`);
    const htmlRows = matches.map((job) => {
      const title = escapeHtml(job.title);
      const company = escapeHtml(job.companyName);
      const city = escapeHtml(job.city ?? 'شهر نامشخص');
      const url = escapeHtml(`${baseUrl}/jobs/${encodeURIComponent(job.slug)}`);
      return `<li style="margin:0 0 12px"><a href="${url}">${title}</a><br><span>${company} · ${city}</span></li>`;
    }).join('');
    const safeName = escapeHtml(searchName);
    await transporter.sendMail({
      from,
      to,
      subject: `فرصت‌های شغلی تازه برای «${searchName}» در کاربان`,
      text: [
        `برای جستجوی ذخیره‌شده «${searchName}» فرصت‌های تازه‌ای پیدا شد:`,
        '',
        ...textRows,
        '',
        `مشاهده همه نتایج: ${searchUrl}`,
        'برای توقف این اعلان‌ها، تنظیمات جستجوی ذخیره‌شده را در داشبورد کارجو تغییر دهید.',
      ].join('\n'),
      html: `<div dir="rtl" style="font-family:Tahoma,sans-serif;line-height:2;color:#142c36"><h2>فرصت‌های تازه برای «${safeName}»</h2><p>آگهی‌های جدیدی با معیارهای جستجوی ذخیره‌شده شما پیدا شد:</p><ul>${htmlRows}</ul><p><a href="${escapeHtml(searchUrl)}" style="display:inline-block;padding:12px 20px;background:#087e78;color:#fff;text-decoration:none;border-radius:8px">مشاهده همه نتایج</a></p><p>برای توقف اعلان‌ها، تنظیمات جستجوی ذخیره‌شده را در داشبورد کارجو تغییر دهید.</p></div>`,
    });
  }

  private createTransporter() {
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
    return { from, transporter };
  }

  private baseUrl(): string {
    return this.config.get<string>('WEB_PUBLIC_URL', this.config.get<string>('WEB_ORIGIN', 'https://karban.example')).replace(/\/$/, '');
  }
}
