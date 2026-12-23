import { isIP } from 'node:net';

type Environment = Record<string, unknown>;

function requiredString(env: Environment, key: string): string {
  const value = env[key];
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`${key} is required in production.`);
  }
  return value.trim();
}

function rejectPlaceholder(value: string, key: string): void {
  const normalized = value.toLowerCase();
  if (
    normalized.startsWith('replace_with_') ||
    normalized.includes('.example') ||
    normalized.includes('example.com') ||
    normalized.includes('example.net') ||
    normalized.includes('example.org') ||
    normalized.endsWith('.test') ||
    normalized.endsWith('.invalid') ||
    normalized.endsWith('.localhost') ||
    normalized.includes('localhost')
  ) {
    throw new Error(`${key} still contains a placeholder or local development value.`);
  }
}

function isLoopbackHost(value: string): boolean {
  const host = value.replace(/^\[|\]$/g, '').toLowerCase();
  const ipVersion = isIP(host);
  if (ipVersion === 4) return host.startsWith('127.');
  if (ipVersion === 6) return host === '::1';
  return host === 'localhost' || host.endsWith('.localhost');
}

function validateStrongSecret(env: Environment, key: string, minBytes = 32): void {
  const value = requiredString(env, key);
  rejectPlaceholder(value, key);
  if (Buffer.byteLength(value, 'utf8') < minBytes) {
    throw new Error(`${key} must contain at least ${minBytes} bytes.`);
  }
  if (value.trim() !== value || /\s/.test(value)) {
    throw new Error(`${key} must not contain whitespace.`);
  }
}

function validateHttpsOrigin(value: string, key: string): void {
  rejectPlaceholder(value, key);
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${key} must contain a valid HTTPS origin.`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`${key} must use HTTPS in production.`);
  }
  if (
    parsed.origin !== value ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.pathname !== '/' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    throw new Error(`${key} must contain an HTTPS origin without path, credentials, query, or fragment.`);
  }
}

function validateDatabaseUrl(env: Environment): void {
  const raw = requiredString(env, 'DATABASE_URL');
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('DATABASE_URL must be a valid PostgreSQL connection URL.');
  }
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
    throw new Error('DATABASE_URL must use the PostgreSQL protocol.');
  }
  if (!parsed.username || !parsed.password) {
    throw new Error('DATABASE_URL must include a database username and password.');
  }
  const databaseHost = parsed.hostname.replace(/^\[|\]$/g, '');
  rejectPlaceholder(databaseHost, 'DATABASE_URL host');
  if (isLoopbackHost(databaseHost)) {
    throw new Error('DATABASE_URL must not point to a loopback host in production.');
  }
  let password: string;
  try {
    password = decodeURIComponent(parsed.password);
  } catch {
    throw new Error('DATABASE_URL contains an invalid encoded password.');
  }
  rejectPlaceholder(password, 'DATABASE_URL password');
  if (Buffer.byteLength(password, 'utf8') < 32) {
    throw new Error('DATABASE_URL password must contain at least 32 bytes.');
  }
  if (password !== requiredString(env, 'POSTGRES_PASSWORD')) {
    throw new Error('DATABASE_URL password must match POSTGRES_PASSWORD.');
  }
}

function validateRedisUrl(env: Environment): void {
  const raw = requiredString(env, 'REDIS_URL');
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('REDIS_URL must be a valid Redis connection URL.');
  }
  if (!['redis:', 'rediss:'].includes(parsed.protocol)) {
    throw new Error('REDIS_URL must use the redis or rediss protocol.');
  }
  if (!parsed.hostname || parsed.search || parsed.hash || (parsed.pathname !== '' && parsed.pathname !== '/')) {
    throw new Error('REDIS_URL must contain a host and must not include a database path, query, or fragment.');
  }
  rejectPlaceholder(parsed.hostname, 'REDIS_URL host');
  if (isLoopbackHost(parsed.hostname)) {
    throw new Error('REDIS_URL must not point to a loopback host in production.');
  }
  let password: string;
  try {
    password = decodeURIComponent(parsed.password);
  } catch {
    throw new Error('REDIS_URL contains an invalid encoded password.');
  }
  rejectPlaceholder(password, 'REDIS_URL password');
  if (!password || password !== requiredString(env, 'REDIS_PASSWORD')) {
    throw new Error('REDIS_URL password must match REDIS_PASSWORD.');
  }
  if (parsed.port && (!/^\d+$/.test(parsed.port) || Number(parsed.port) < 1 || Number(parsed.port) > 65535)) {
    throw new Error('REDIS_URL port must be between 1 and 65535.');
  }
}

function validateSmtp(env: Environment): void {
  const host = requiredString(env, 'SMTP_HOST');
  const from = requiredString(env, 'MAIL_FROM');
  rejectPlaceholder(host, 'SMTP_HOST');
  rejectPlaceholder(from, 'MAIL_FROM');

  const normalizedHost = host.endsWith('.') ? host.slice(0, -1) : host;
  if (isLoopbackHost(normalizedHost)) {
    throw new Error('SMTP_HOST must not point to a loopback address in production.');
  }
  const hostLabels = normalizedHost.split('.');
  if (
    isIP(normalizedHost) === 0 &&
    (
      normalizedHost.length > 253 ||
      hostLabels.some((label) => (
        label.length === 0 ||
        label.length > 63 ||
        !/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(label)
      ))
    )
  ) {
    throw new Error('SMTP_HOST must be a valid hostname or IP address, not a URL.');
  }

  const angleAddress = /^(.+?)\s*<([^<>]+)>$/.exec(from);
  const address = (angleAddress?.[2] ?? from).trim();
  if (
    (from.includes('<') !== Boolean(angleAddress)) ||
    (from.includes('>') !== Boolean(angleAddress)) ||
    !/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(address)
  ) {
    throw new Error('MAIL_FROM must be a valid email address or display-name email address.');
  }

  const port = Number(env.SMTP_PORT ?? 587);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('SMTP_PORT must be an integer between 1 and 65535.');
  }

  const secure = env.SMTP_SECURE ?? 'false';
  if (secure !== 'true' && secure !== 'false') {
    throw new Error('SMTP_SECURE must be true or false.');
  }

  const user = requiredString(env, 'SMTP_USER');
  const password = requiredString(env, 'SMTP_PASSWORD');
  rejectPlaceholder(user, 'SMTP_USER');
  rejectPlaceholder(password, 'SMTP_PASSWORD');
  if (/\s/.test(user)) {
    throw new Error('SMTP_USER must not contain whitespace.');
  }
  if (Buffer.byteLength(password, 'utf8') < 16 || /[\r\n]/.test(password)) {
    throw new Error('SMTP_PASSWORD must contain at least 16 bytes and no line breaks.');
  }
}

export function validateEnvironment<T extends Environment>(input: T): T {
  if (input.NODE_ENV !== 'production') return input;

  validateStrongSecret(input, 'JWT_ACCESS_SECRET');
  validateStrongSecret(input, 'POSTGRES_PASSWORD');
  validateStrongSecret(input, 'REDIS_PASSWORD');
  const refreshTokenTtlDays = Number(input.REFRESH_TOKEN_TTL_DAYS ?? 30);
  if (!Number.isSafeInteger(refreshTokenTtlDays) || refreshTokenTtlDays < 1 || refreshTokenTtlDays > 365) {
    throw new Error('REFRESH_TOKEN_TTL_DAYS must be an integer between 1 and 365.');
  }
  validateRedisUrl(input);
  const mfaEncryptionKey = requiredString(input, 'MFA_ENCRYPTION_KEY');
  if (!/^[a-fA-F0-9]{64}$/.test(mfaEncryptionKey)) {
    throw new Error('MFA_ENCRYPTION_KEY must be exactly 64 hexadecimal characters.');
  }
  validateDatabaseUrl(input);

  const origins = requiredString(input, 'WEB_ORIGIN')
    .split(',')
    .map((origin) => origin.trim());
  if (origins.length === 0 || origins.some((origin) => origin.length === 0)) {
    throw new Error('WEB_ORIGIN must contain one or more HTTPS origins.');
  }
  for (const origin of origins) validateHttpsOrigin(origin, 'WEB_ORIGIN');

  const webPublicUrl = requiredString(input, 'WEB_PUBLIC_URL');
  validateHttpsOrigin(webPublicUrl, 'WEB_PUBLIC_URL');
  if (!origins.includes(webPublicUrl)) {
    throw new Error('WEB_PUBLIC_URL must be included in WEB_ORIGIN.');
  }

  validateSmtp(input);
  return input;
}
