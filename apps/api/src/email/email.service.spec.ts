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
