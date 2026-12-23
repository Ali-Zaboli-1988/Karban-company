import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfigService } from '@nestjs/config';

const transportMocks = vi.hoisted(() => ({
  createTransport: vi.fn(),
  sendMail: vi.fn(async () => ({ messageId: 'message-1' })),
}));

vi.mock('nodemailer', () => ({
  default: {
    createTransport: transportMocks.createTransport,
  },
}));

import { EmailService } from './email.service.js';

function config(overrides: Record<string, string> = {}): ConfigService {
  const values: Record<string, string> = {
    SMTP_HOST: 'smtp.karban-production.com',
    SMTP_PORT: '587',
    SMTP_SECURE: 'false',
    SMTP_USER: 'mailer-user',
    SMTP_PASSWORD: 'MailerPassword123!',
    MAIL_FROM: 'Karban <no-reply@karban-production.com>',
    WEB_PUBLIC_URL: 'https://karban-production.com',
    ...overrides,
  };
  return {
    get: (key: string, fallback?: string) => values[key] ?? fallback,
  } as ConfigService;
}

describe('EmailService SMTP transport security', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    transportMocks.createTransport.mockReturnValue({
      sendMail: transportMocks.sendMail,
    });
  });

  it('requires STARTTLS and TLS 1.2+ for SMTP on a non-implicit-TLS port', async () => {
    const service = new EmailService(config());

    await service.sendVerification('candidate@recipient.com', 'one-time-token');

    expect(transportMocks.createTransport).toHaveBeenCalledWith(expect.objectContaining({
      host: 'smtp.karban-production.com',
      port: 587,
      secure: false,
      requireTLS: true,
      tls: { minVersion: 'TLSv1.2' },
      auth: {
        user: 'mailer-user',
        pass: 'MailerPassword123!',
      },
    }));
    expect(transportMocks.sendMail).toHaveBeenCalledOnce();
    const message = transportMocks.sendMail.mock.calls[0]?.[0] as { text: string; html: string };
    expect(message.text).toContain('https://karban-production.com/verify-email#token=one-time-token');
    expect(message.text).not.toContain('/verify-email?token=');
    expect(message.html).toContain('/verify-email#token=one-time-token');
  });

  it('uses implicit TLS for SMTP providers configured with secure mode', async () => {
    const service = new EmailService(config({
      SMTP_PORT: '465',
      SMTP_SECURE: 'true',
    }));

    await service.sendPasswordReset('candidate@recipient.com', 'one-time-token');

    expect(transportMocks.createTransport).toHaveBeenCalledWith(expect.objectContaining({
      port: 465,
      secure: true,
      requireTLS: false,
      tls: { minVersion: 'TLSv1.2' },
    }));
    expect(transportMocks.sendMail).toHaveBeenCalledOnce();
  });
});


describe('EmailService company invitations', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    transportMocks.createTransport.mockReturnValue({ sendMail: transportMocks.sendMail });
  });

  it('uses a fragment token and escapes the untrusted company name', async () => {
    const service = new EmailService(config());
    await service.sendCompanyInvitation('person@example.test', 'opaque-token', '<Acme & Sons>', 'recruiter');

    const message = transportMocks.sendMail.mock.calls[0]?.[0] as { text: string; html: string; subject: string };
    expect(message.text).toContain('/company-invitations/accept#token=opaque-token');
    expect(message.text).toContain('۷ روز');
    expect(message.html).toContain('&lt;Acme &amp; Sons&gt;');
    expect(message.html).not.toContain('<Acme & Sons>');
    expect(message.subject).toBe('دعوت همکاری در کاربان');
  });
});

describe('EmailService company ownership transfers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    transportMocks.createTransport.mockReturnValue({ sendMail: transportMocks.sendMail });
  });

  it('sends a fragment-only one-time transfer link and escapes the company name', async () => {
    const service = new EmailService(config());
    await service.sendCompanyOwnershipTransfer('owner@example.test', 'opaque-transfer-token', '<Acme & Sons>', 'viewer');

    const message = transportMocks.sendMail.mock.calls[0]?.[0] as { text: string; html: string; subject: string };
    expect(message.text).toContain('/company-ownership/accept#token=opaque-transfer-token');
    expect(message.text).toContain('۲۴ ساعت');
    expect(message.html).toContain('&lt;Acme &amp; Sons&gt;');
    expect(message.html).not.toContain('<Acme & Sons>');
    expect(message.subject).toBe('درخواست انتقال مالکیت شرکت در کاربان');
  });
});

describe('EmailService saved-search digest', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    transportMocks.createTransport.mockReturnValue({ sendMail: transportMocks.sendMail });
  });

  it('escapes untrusted job/search text and builds a filtered results link', async () => {
    const service = new EmailService(config());
    await service.sendSavedSearchMatches(
      'candidate@recipient.com',
      '<script>alert(1)</script>',
      { q: 'C++', city: 'تهران', employmentType: 'full_time' },
      [{ title: '<img src=x onerror=alert(1)>', slug: 'react-role', companyName: 'A&B', city: null }],
    );

    const message = transportMocks.sendMail.mock.calls[0]?.[0] as { html: string; text: string };
    expect(message.html).toContain('&lt;script&gt;');
    expect(message.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(message.html).toContain('A&amp;B');
    expect(message.html).not.toContain('<script>');
    expect(message.text).toContain('q=C%2B%2B');
    expect(message.text).toContain('/jobs/react-role');
  });
});
