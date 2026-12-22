import { createHash } from 'node:crypto';
import { createConnection, type Socket } from 'node:net';
import { once } from 'node:events';
import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { FileScanner, ScanResult, ScanSource, ScanStream } from './file-scanner.js';

@Injectable()
export class ClamAvScannerService implements FileScanner {
  private readonly host?: string;
  private readonly port: number;
  private readonly timeoutMs: number;

  constructor(config: ConfigService) {
    this.host = config.get<string>('CLAMAV_HOST')?.trim() || undefined;
    this.port = this.readInteger(config.get<string>('CLAMAV_PORT', '3310'), 3310, 1, 65535);
    this.timeoutMs = this.readInteger(config.get<string>('CLAMAV_TIMEOUT_MS', '45000'), 45000, 1000, 120000);
  }

  isConfigured(): boolean {
    return Boolean(this.host);
  }

  async checkConnection(): Promise<void> {
    if (!this.host) {
      throw new ServiceUnavailableException('بررسی امنیتی فایل هنوز پیکربندی نشده است.');
    }
    const socket = createConnection({ host: this.host, port: this.port });
    socket.setTimeout(Math.min(this.timeoutMs, 5000));
    socket.once('timeout', () => socket.destroy(new Error('ClamAV ping timed out.')));
    try {
      await once(socket, 'connect');
      const response = new Promise<string>((resolve, reject) => {
        let buffer = Buffer.alloc(0);
        socket.on('data', (chunk: Buffer) => {
          buffer = Buffer.concat([buffer, chunk]);
          const terminator = buffer.indexOf(0);
          if (terminator >= 0) resolve(buffer.subarray(0, terminator).toString('utf8').trim());
          if (buffer.length > 128) reject(new Error('Unexpected ClamAV ping response.'));
        });
        socket.once('error', reject);
        socket.once('timeout', () => reject(new Error('ClamAV ping timed out.')));
      });
      socket.write(Buffer.from('zPING\0', 'binary'));
      if (await response !== 'zPONG') throw new Error('ClamAV daemon did not answer PONG.');
    } catch {
      throw new ServiceUnavailableException('سرویس بررسی امنیتی فایل در دسترس نیست.');
    } finally {
      if (!socket.destroyed) socket.end();
    }
  }

  async scan(source: ScanSource, maxBytes: number): Promise<ScanResult> {
    if (!this.host) {
      throw new ServiceUnavailableException('بررسی امنیتی فایل هنوز پیکربندی نشده است.');
    }

    const socket = createConnection({ host: this.host, port: this.port });
    socket.setTimeout(this.timeoutMs);

    let sourceStream: ScanStream | undefined;
    const abortController = new AbortController();
    let rejectAbort!: (error: Error) => void;
    let abortRaised = false;
    const abortPromise = new Promise<never>((_resolve, reject) => {
      rejectAbort = reject;
    });
    void abortPromise.catch(() => undefined);
    const abort = (error: Error): void => {
      if (!abortRaised) {
        abortRaised = true;
        rejectAbort(error);
      }
      abortController.abort(error);
      sourceStream?.destroy?.(error);
      if (!socket.destroyed) socket.destroy(error);
    };
    socket.once('timeout', () => abort(new Error('ClamAV scanner timed out.')));
    const scanTimer = setTimeout(
      () => abort(new Error('ClamAV scan exceeded its maximum duration.')),
      this.timeoutMs,
    );

    let responseBuffer = Buffer.alloc(0);
    let resolveResponse!: (value: string) => void;
    let rejectResponse!: (error: Error) => void;
    const responsePromise = new Promise<string>((resolve, reject) => {
      resolveResponse = resolve;
      rejectResponse = reject;
    });
    void responsePromise.catch(() => undefined);

    socket.on('data', (chunk: Buffer) => {
      responseBuffer = Buffer.concat([responseBuffer, chunk]);
      const terminator = responseBuffer.indexOf(0);
      if (terminator >= 0) resolveResponse(responseBuffer.subarray(0, terminator).toString('utf8').trim());
      if (responseBuffer.length > 4096) rejectResponse(new Error('ClamAV response exceeded the allowed size.'));
    });
    socket.on('error', (error) => {
      rejectResponse(error);
      abort(error);
    });
    socket.on('timeout', () => rejectResponse(new Error('ClamAV scanner timed out.')));
    socket.on('end', () => {
      if (responseBuffer.indexOf(0) < 0) rejectResponse(new Error('ClamAV closed the connection without a complete response.'));
    });

    const hash = createHash('sha256');
    let bytesScanned = 0;

    try {
      await once(socket, 'connect');
      await this.writeSocket(socket, Buffer.from('zINSTREAM\0', 'binary'));
      sourceStream = await Promise.race([source(abortController.signal), abortPromise]);

      for await (const value of this.iterateWithAbort(sourceStream, abortPromise)) {
        const chunk = Buffer.from(value);
        if (chunk.length === 0) continue;
        bytesScanned += chunk.length;
        if (bytesScanned > maxBytes) throw new Error('Uploaded object exceeded the declared size limit.');
        hash.update(chunk);
        const length = Buffer.allocUnsafe(4);
        length.writeUInt32BE(chunk.length, 0);
        await this.writeSocket(socket, length);
        await this.writeSocket(socket, chunk);
      }

      await this.writeSocket(socket, Buffer.alloc(4));
      const response = await responsePromise;
      const infected = /\bFOUND\s*$/.test(response);
      const clean = /:\s*OK$/.test(response);
      if (!infected && !clean) throw new Error('ClamAV returned an unexpected scan response.');

      return {
        clean,
        infected,
        bytesScanned,
        sha256: hash.digest('hex'),
        signature: infected ? response.replace(/^stream:\s*/, '').replace(/\s+FOUND$/, '') : null,
      };
    } catch (error) {
      abort(error instanceof Error ? error : new Error('Unexpected ClamAV scan failure.'));
      if (error instanceof ServiceUnavailableException) throw error;
      throw new ServiceUnavailableException('بررسی امنیتی فایل انجام نشد؛ فایل تا زمان بررسی قابل استفاده نخواهد بود.');
    } finally {
      clearTimeout(scanTimer);
      if (!socket.destroyed) socket.end();
    }
  }

  private async *iterateWithAbort(
    stream: ScanStream,
    abortPromise: Promise<never>,
  ): AsyncGenerator<Uint8Array> {
    const iterator = stream[Symbol.asyncIterator]();
    try {
      while (true) {
        const next = await Promise.race([iterator.next(), abortPromise]);
        if (next.done) return;
        yield next.value;
      }
    } finally {
      try {
        await iterator.return?.();
      } catch {
        // The stream may already have been destroyed by the scan timeout.
      }
    }
  }

  private async writeSocket(socket: Socket, value: Buffer): Promise<void> {
    if (socket.destroyed) throw new Error('ClamAV connection was closed.');
    if (!socket.write(value)) await once(socket, 'drain');
  }

  private readInteger(value: string, fallback: number, min: number, max: number): number {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
  }
}
