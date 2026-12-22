import { createServer, type Socket } from 'node:net';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { ClamAvScannerService } from './clamav-scanner.service.js';

const servers: Array<ReturnType<typeof createServer>> = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
});

async function fakeClamAv(response: string): Promise<{ host: string; port: number }> {
  const server = createServer((socket: Socket) => {
    let data = Buffer.alloc(0);
    let headerRead = false;
    socket.on('data', (chunk) => {
      data = Buffer.concat([data, chunk]);
      if (!headerRead && data.indexOf(Buffer.from('zPING\0', 'binary')) >= 0) {
        socket.end(Buffer.from('zPONG\0'));
        return;
      }
      if (!headerRead) {
        const marker = data.indexOf(Buffer.from('zINSTREAM\0', 'binary'));
        if (marker < 0) return;
        data = data.subarray(marker + 10);
        headerRead = true;
      }
      let offset = 0;
      while (data.length - offset >= 4) {
        const length = data.readUInt32BE(offset);
        if (length === 0) {
          socket.end(Buffer.from(response + '\0'));
          return;
        }
        if (data.length - offset < 4 + length) break;
        offset += 4 + length;
      }
      data = data.subarray(offset);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Fake ClamAV server did not bind a TCP port.');
  return { host: '127.0.0.1', port: address.port };
}

function scannerConfig(host?: string, port?: number, timeoutMs = 3000): ConfigService {
  return {
    get: (key: string, fallback?: string) => {
      if (key === 'CLAMAV_HOST') return host;
      if (key === 'CLAMAV_PORT') return String(port ?? 3310);
      if (key === 'CLAMAV_TIMEOUT_MS') return String(timeoutMs);
      return fallback;
    },
  } as ConfigService;
}

describe('ClamAvScannerService', () => {
  it('confirms daemon availability before upload intent creation', async () => {
    const server = await fakeClamAv('stream: OK');
    const scanner = new ClamAvScannerService(scannerConfig(server.host, server.port));
    await expect(scanner.checkConnection()).resolves.toBeUndefined();
  });

  it('streams content to ClamAV and returns its SHA-256 digest', async () => {
    const server = await fakeClamAv('stream: OK');
    const scanner = new ClamAvScannerService(scannerConfig(server.host, server.port));
    const chunks = [Buffer.from('PDF header '), Buffer.from('and body')];
    const result = await scanner.scan(async () => (async function* () {
      yield* chunks;
    })(), 1024);
    const expectedHash = createHash('sha256').update(Buffer.concat(chunks)).digest('hex');

    expect(result).toEqual({
      clean: true,
      infected: false,
      bytesScanned: Buffer.concat(chunks).length,
      sha256: expectedHash,
      signature: null,
    });
  });

  it('identifies malware without treating it as a clean file', async () => {
    const server = await fakeClamAv('stream: Eicar-Test-Signature FOUND');
    const scanner = new ClamAvScannerService(scannerConfig(server.host, server.port));
    const result = await scanner.scan(async () => (async function* () { yield Buffer.from('test file'); })(), 1024);

    expect(result.clean).toBe(false);
    expect(result.infected).toBe(true);
    expect(result.signature).toBe('Eicar-Test-Signature');
  });

  it('fails closed when no scanner is configured', async () => {
    const scanner = new ClamAvScannerService(scannerConfig());
    await expect(scanner.scan(async () => [Buffer.from('test')], 1024)).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('rejects content that exceeds the server-declared maximum size', async () => {
    const server = await fakeClamAv('stream: OK');
    const scanner = new ClamAvScannerService(scannerConfig(server.host, server.port));
    await expect(scanner.scan(async () => (async function* () { yield Buffer.from('1234'); yield Buffer.from('5678'); })(), 7))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('aborts a stalled S3 stream and its source request when the scan deadline expires', async () => {
    const server = await fakeClamAv('stream: OK');
    const scanner = new ClamAvScannerService(scannerConfig(server.host, server.port, 1000));
    let rejectNext: ((error: Error) => void) | undefined;
    let destroyed = false;
    let scanSignal: AbortSignal | undefined;
    const stream = {
      [Symbol.asyncIterator]() {
        return {
          next: () => new Promise<IteratorResult<Uint8Array>>((_resolve, reject) => {
            rejectNext = reject;
          }),
          return: async () => ({ done: true, value: new Uint8Array() }),
        };
      },
      destroy(error?: Error) {
        destroyed = true;
        rejectNext?.(error ?? new Error('stream aborted'));
      },
    };

    await expect(scanner.scan(async (signal) => {
      scanSignal = signal;
      return stream;
    }, 1024)).rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(destroyed).toBe(true);
    expect(scanSignal?.aborted).toBe(true);
  });
});
