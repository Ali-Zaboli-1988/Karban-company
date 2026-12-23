import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NextRequest, NextResponse } from 'next/server';

type CspHashManifest = {
  version: number;
  scriptHashes: string[];
  styleElementHashes: string[];
  styleAttributeHashes: string[];
};

let cachedManifest: CspHashManifest | undefined;

function readHashList(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || !value.every((entry) =>
    typeof entry === 'string' && /^'sha256-[A-Za-z0-9+/]{43}='$/.test(entry)
  )) {
    throw new Error(`Invalid CSP hash manifest field: ${field}`);
  }
  return value;
}

function getHashManifest(): CspHashManifest {
  if (cachedManifest) return cachedManifest;

  const manifestPath = join(process.cwd(), '.next', 'server', 'csp-hashes.json');
  const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>;
  if (parsed.version !== 1) throw new Error('Unsupported CSP hash manifest version.');

  const scriptHashes = readHashList(parsed.scriptHashes, 'scriptHashes');
  const styleElementHashes = readHashList(parsed.styleElementHashes, 'styleElementHashes');
  const styleAttributeHashes = readHashList(parsed.styleAttributeHashes, 'styleAttributeHashes');
  if (scriptHashes.length === 0) throw new Error('CSP hash manifest has no script hashes.');

  cachedManifest = { version: 1, scriptHashes, styleElementHashes, styleAttributeHashes };
  return cachedManifest;
}

function getConnectOrigins(): string[] {
  const configured = process.env.WEB_CSP_CONNECT_ORIGINS ?? '';
  const origins = configured.split(',').map((value) => value.trim()).filter(Boolean);

  return [...new Set(origins.map((origin) => {
    let parsed: URL;
    try {
      parsed = new URL(origin);
    } catch {
      throw new Error('WEB_CSP_CONNECT_ORIGINS must contain absolute HTTPS origins.');
    }

    if (parsed.protocol !== 'https:' || parsed.origin !== origin || parsed.pathname !== '/' ||
        parsed.search || parsed.hash || parsed.username || parsed.password) {
      throw new Error('WEB_CSP_CONNECT_ORIGINS must contain canonical HTTPS origins without paths or credentials.');
    }
    return parsed.origin;
  }))];
}

export function proxy(request: NextRequest) {
  if (process.env.NODE_ENV !== 'production') return NextResponse.next();

  const manifest = getHashManifest();
  const nonce = randomBytes(18).toString('base64');
  const connectOrigins = getConnectOrigins();
  const connectSources = ["'self'", ...connectOrigins].join(' ');
  const policy = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' ${manifest.scriptHashes.join(' ')}`,
    "script-src-attr 'none'",
    "style-src 'self'",
    `style-src-elem 'self' ${manifest.styleElementHashes.join(' ')}`,
    `style-src-attr 'unsafe-hashes' ${manifest.styleAttributeHashes.join(' ')}`,
    "img-src 'self' data: blob:",
    "font-src 'self'",
    `connect-src ${connectSources}`,
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');

  // Next.js reads the nonce from this request header and applies it to scripts
  // emitted while rendering or streaming. Build-time hashes authorize static HTML.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('Content-Security-Policy-Report-Only', policy);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('Content-Security-Policy-Report-Only', policy);
  return response;
}

export const config = {
  matcher: [
    {
      source: '/((?!api|_next/static|_next/image|favicon.ico|icon.svg|manifest.webmanifest|sw.js).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
