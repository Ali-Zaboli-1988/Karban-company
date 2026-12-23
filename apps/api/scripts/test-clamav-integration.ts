import type { ConfigService } from '@nestjs/config';
import { ClamAvScannerService } from '../src/storage/clamav-scanner.service.js';

const host = process.env.CLAMAV_HOST?.trim() || '127.0.0.1';
const port = Number(process.env.CLAMAV_PORT || '3310');
const timeoutMs = Number(process.env.CLAMAV_TIMEOUT_MS || '45000');
const scanner = new ClamAvScannerService({
  get: (key: string, fallback?: string) => {
    if (key === 'CLAMAV_HOST') return host;
    if (key === 'CLAMAV_PORT') return String(port);
    if (key === 'CLAMAV_TIMEOUT_MS') return String(timeoutMs);
    return fallback;
  },
} as ConfigService);

const cleanSample = Buffer.from(
  '%PDF-1.7\nKarban ClamAV integration test\n%%EOF\n',
  'utf8',
);
const eicarSample = Buffer.from(
  'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*',
  'ascii',
);

async function* oneChunk(value: Buffer): AsyncGenerator<Uint8Array> {
  yield value;
}

async function main(): Promise<void> {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('CLAMAV_PORT must be a valid TCP port.');
  }
  if (!scanner.isConfigured())
    throw new Error('CLAMAV_HOST is required for integration testing.');

  await scanner.checkConnection();
  process.stdout.write(`ClamAV daemon is responding at ${host}:${port}.\n`);

  const clean = await scanner.scan(async () => oneChunk(cleanSample), 1024);
  if (
    !clean.clean ||
    clean.infected ||
    clean.bytesScanned !== cleanSample.length
  ) {
    throw new Error(
      'ClamAV did not classify the harmless integration sample as clean.',
    );
  }
  process.stdout.write(
    `Clean stream scan passed (${clean.bytesScanned} bytes).\n`,
  );

  const infected = await scanner.scan(async () => oneChunk(eicarSample), 1024);
  if (
    infected.clean ||
    !infected.infected ||
    !infected.signature?.toLowerCase().includes('eicar')
  ) {
    throw new Error(
      'ClamAV did not detect the standard EICAR antivirus test signature.',
    );
  }
  process.stdout.write(`EICAR detection passed (${infected.signature}).\n`);
}

await main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? error.stack || error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});
