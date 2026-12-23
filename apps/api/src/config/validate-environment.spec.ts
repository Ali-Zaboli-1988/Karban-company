import { validateEnvironment } from './validate-environment.js';

function validProductionEnvironment(): Record<string, unknown> {
  const databasePassword = 'DbPassword'.repeat(4);
  return {
    NODE_ENV: 'production',
    JWT_ACCESS_SECRET: 'JwtSecret'.repeat(4),
    MFA_ENCRYPTION_KEY: 'a1'.repeat(32),
    POSTGRES_PASSWORD: databasePassword,
    REDIS_PASSWORD: 'RedisPassword'.repeat(4),
    REDIS_URL: `redis://:${'RedisPassword'.repeat(4)}@redis:6379`,
    DATABASE_URL: `postgresql://karban:${databasePassword}@postgres:5432/karban`,
    WEB_ORIGIN: 'https://karban-production.com,https://www.karban-production.com',
    WEB_PUBLIC_URL: 'https://karban-production.com',
    SMTP_HOST: 'smtp.karban-production.com',
    SMTP_PORT: '587',
    SMTP_SECURE: 'false',
    SMTP_USER: 'mailer-user',
    SMTP_PASSWORD: 'MailerPassword123!',
    MAIL_FROM: 'Karban <no-reply@karban-production.com>',
  };
}

describe('production environment validation', () => {
  it('accepts valid production configuration and returns the original environment', () => {
    const environment = validProductionEnvironment();

    expect(validateEnvironment(environment)).toBe(environment);
  });

  it('does not impose production-only requirements in development or test', () => {
    const development = { NODE_ENV: 'development' };
    const test = { NODE_ENV: 'test' };

    expect(validateEnvironment(development)).toBe(development);
    expect(validateEnvironment(test)).toBe(test);
  });

  it('requires a bounded integer refresh-token lifetime in production', () => {
    for (const value of ['0', '-1', '1.5', '366', 'NaN']) {
      const environment = validProductionEnvironment();
      environment.REFRESH_TOKEN_TTL_DAYS = value;
      expect(() => validateEnvironment(environment)).toThrow(
        'REFRESH_TOKEN_TTL_DAYS must be an integer between 1 and 365.',
      );
    }

    const valid = validProductionEnvironment();
    valid.REFRESH_TOKEN_TTL_DAYS = '45';
    expect(validateEnvironment(valid)).toBe(valid);
  });

  it('rejects weak access-token secrets', () => {
    const environment = validProductionEnvironment();
    environment.JWT_ACCESS_SECRET = 'short-secret';

    expect(() => validateEnvironment(environment)).toThrow('JWT_ACCESS_SECRET must contain at least 32 bytes.');
  });

  it('requires an exact 32-byte hexadecimal key for privileged MFA secret encryption', () => {
    const missing = validProductionEnvironment();
    delete missing.MFA_ENCRYPTION_KEY;
    expect(() => validateEnvironment(missing)).toThrow('MFA_ENCRYPTION_KEY is required in production.');

    const malformed = validProductionEnvironment();
    malformed.MFA_ENCRYPTION_KEY = 'REPLACE_WITH_64_HEX_CHARACTERS';
    expect(() => validateEnvironment(malformed)).toThrow('MFA_ENCRYPTION_KEY must be exactly 64 hexadecimal characters.');
  });

  it('rejects unresolved placeholders in database and Redis secrets', () => {
    const environment = validProductionEnvironment();
    environment.POSTGRES_PASSWORD = 'REPLACE_WITH_LONG_RANDOM_POSTGRES_PASSWORD';

    expect(() => validateEnvironment(environment)).toThrow('POSTGRES_PASSWORD still contains a placeholder');
  });

  it('requires a private Redis URL with the configured password in production', () => {
    const missing = validProductionEnvironment();
    delete missing.REDIS_URL;
    expect(() => validateEnvironment(missing)).toThrow('REDIS_URL is required in production.');

    const wrongProtocol = validProductionEnvironment();
    wrongProtocol.REDIS_URL = 'http://redis:6379';
    expect(() => validateEnvironment(wrongProtocol)).toThrow('REDIS_URL must use the redis or rediss protocol.');

    const loopback = validProductionEnvironment();
    loopback.REDIS_URL = `redis://:${'RedisPassword'.repeat(4)}@127.0.0.1:6379`;
    expect(() => validateEnvironment(loopback)).toThrow('REDIS_URL must not point to a loopback host');

    const mismatch = validProductionEnvironment();
    mismatch.REDIS_URL = `redis://:OtherRedisPassword12345678901234567890@redis:6379`;
    expect(() => validateEnvironment(mismatch)).toThrow('REDIS_URL password must match REDIS_PASSWORD.');
  });

  it('rejects database loopback addresses in production', () => {
    const localhost = validProductionEnvironment();
    localhost.DATABASE_URL = 'postgresql://karban:DbPasswordDbPasswordDbPasswordDbPassword@localhost:5432/karban';
    expect(() => validateEnvironment(localhost)).toThrow('DATABASE_URL host still contains a placeholder');

    for (const host of ['127.0.0.1', '127.0.0.2', '[::1]']) {
      const environment = validProductionEnvironment();
      environment.DATABASE_URL = `postgresql://karban:DbPasswordDbPasswordDbPasswordDbPassword@${host}:5432/karban`;
      expect(() => validateEnvironment(environment)).toThrow('DATABASE_URL must not point to a loopback host');
    }
  });

  it('rejects an invalid PostgreSQL URL or weak URL password', () => {
    const invalidProtocol = validProductionEnvironment();
    invalidProtocol.DATABASE_URL = 'mysql://user:password@db:3306/karban';
    expect(() => validateEnvironment(invalidProtocol)).toThrow('DATABASE_URL must use the PostgreSQL protocol.');

    const weakPassword = validProductionEnvironment();
    weakPassword.DATABASE_URL = 'postgresql://karban:short@postgres:5432/karban';
    expect(() => validateEnvironment(weakPassword)).toThrow('DATABASE_URL password must contain at least 32 bytes.');

    const mismatchedPassword = validProductionEnvironment();
    mismatchedPassword.DATABASE_URL = 'postgresql://karban:AnotherPassword'.concat('12345678901234567890@postgres:5432/karban');
    expect(() => validateEnvironment(mismatchedPassword)).toThrow('DATABASE_URL password must match POSTGRES_PASSWORD.');
  });

  it('rejects HTTP, wildcard, or non-origin CORS values in production', () => {
    const httpOrigin = validProductionEnvironment();
    httpOrigin.WEB_ORIGIN = 'http://karban-production.com';
    expect(() => validateEnvironment(httpOrigin)).toThrow('WEB_ORIGIN must use HTTPS in production.');

    const wildcardOrigin = validProductionEnvironment();
    wildcardOrigin.WEB_ORIGIN = '*';
    expect(() => validateEnvironment(wildcardOrigin)).toThrow('WEB_ORIGIN must contain a valid HTTPS origin');

    const pathOrigin = validProductionEnvironment();
    pathOrigin.WEB_ORIGIN = 'https://karban-production.com/app';
    expect(() => validateEnvironment(pathOrigin)).toThrow('WEB_ORIGIN must contain an HTTPS origin without path');
  });

  it('requires a public HTTPS web URL for verification and password-reset emails', () => {
    const environment = validProductionEnvironment();
    environment.WEB_PUBLIC_URL = 'http://karban-production.com';
    expect(() => validateEnvironment(environment)).toThrow('WEB_PUBLIC_URL must use HTTPS');

    const pathUrl = validProductionEnvironment();
    pathUrl.WEB_PUBLIC_URL = 'https://karban-production.com/app';
    expect(() => validateEnvironment(pathUrl)).toThrow('WEB_PUBLIC_URL must contain an HTTPS origin without path');
  });

  it('rejects placeholder SMTP hosts and sender addresses', () => {
    const host = validProductionEnvironment();
    host.SMTP_HOST = 'smtp.example.com';
    expect(() => validateEnvironment(host)).toThrow('SMTP_HOST still contains a placeholder');

    const sender = validProductionEnvironment();
    sender.MAIL_FROM = 'Karban <no-reply@karban.example>';
    expect(() => validateEnvironment(sender)).toThrow('MAIL_FROM still contains a placeholder');
  });

  it('rejects loopback SMTP hosts in production', () => {
    const localhost = validProductionEnvironment();
    localhost.SMTP_HOST = 'localhost';
    expect(() => validateEnvironment(localhost)).toThrow('SMTP_HOST still contains a placeholder');

    const loopbackIp = validProductionEnvironment();
    loopbackIp.SMTP_HOST = '127.0.0.2';
    expect(() => validateEnvironment(loopbackIp)).toThrow('SMTP_HOST must not point to a loopback address');

    const ipv6Loopback = validProductionEnvironment();
    ipv6Loopback.SMTP_HOST = '::1';
    expect(() => validateEnvironment(ipv6Loopback)).toThrow('SMTP_HOST must not point to a loopback address');
  });

  it('rejects SMTP URLs and malformed hostnames', () => {
    const urlHost = validProductionEnvironment();
    urlHost.SMTP_HOST = 'https://smtp.karban-production.com';
    expect(() => validateEnvironment(urlHost)).toThrow('SMTP_HOST must be a valid hostname or IP address');

    const malformedHost = validProductionEnvironment();
    malformedHost.SMTP_HOST = 'smtp..karban-production.com';
    expect(() => validateEnvironment(malformedHost)).toThrow('SMTP_HOST must be a valid hostname or IP address');
  });

  it('requires SMTP username and password and rejects weak SMTP passwords', () => {
    const missingPassword = validProductionEnvironment();
    delete missingPassword.SMTP_PASSWORD;
    expect(() => validateEnvironment(missingPassword)).toThrow('SMTP_PASSWORD is required in production.');

    const missingUser = validProductionEnvironment();
    delete missingUser.SMTP_USER;
    expect(() => validateEnvironment(missingUser)).toThrow('SMTP_USER is required in production.');

    const weakPassword = validProductionEnvironment();
    weakPassword.SMTP_PASSWORD = 'short';
    expect(() => validateEnvironment(weakPassword)).toThrow('SMTP_PASSWORD must contain at least 16 bytes');
  });

  it('requires the public email link origin to be one of the allowed browser origins', () => {
    const environment = validProductionEnvironment();
    environment.WEB_PUBLIC_URL = 'https://other-production.com';

    expect(() => validateEnvironment(environment)).toThrow('WEB_PUBLIC_URL must be included in WEB_ORIGIN.');
  });

  it('rejects reserved test domains in production configuration', () => {
    const environment = validProductionEnvironment();
    environment.WEB_ORIGIN = 'https://karban.test';
    environment.WEB_PUBLIC_URL = 'https://karban.test';

    expect(() => validateEnvironment(environment)).toThrow('WEB_ORIGIN still contains a placeholder');
  });

  it('validates SMTP port, TLS setting, and sender format', () => {
    const invalidPort = validProductionEnvironment();
    invalidPort.SMTP_PORT = '70000';
    expect(() => validateEnvironment(invalidPort)).toThrow('SMTP_PORT must be an integer');

    const invalidTls = validProductionEnvironment();
    invalidTls.SMTP_SECURE = 'yes';
    expect(() => validateEnvironment(invalidTls)).toThrow('SMTP_SECURE must be true or false.');

    const invalidSender = validProductionEnvironment();
    invalidSender.MAIL_FROM = 'not-an-email';
    expect(() => validateEnvironment(invalidSender)).toThrow('MAIL_FROM must be a valid email address');
  });
});
