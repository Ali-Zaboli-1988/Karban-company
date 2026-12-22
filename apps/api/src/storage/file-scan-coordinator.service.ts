import { Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Pool, PoolClient } from 'pg';
import { DATABASE_POOL } from '../database/database.module.js';
import {
  FILE_SCANNER_ENGINE,
  type FileScanner,
  type ScanResult,
  type ScanSource,
} from './file-scanner.js';

const SCAN_LOCK_NAMESPACE = 1_312_902_468;
const SCAN_LOCK_ID = 1;
const DEFAULT_QUEUE_LIMIT = 1;
const DEFAULT_QUEUE_TIMEOUT_MS = 60_000;
const DEFAULT_LOCK_TIMEOUT_MS = 60_000;
const DEFAULT_LOCK_POLL_MS = 250;

type ScanWaiter = {
  resolve: (release: () => void) => void;
  reject: (error: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
};

@Injectable()
export class FileScanCoordinator implements FileScanner {
  private readonly logger = new Logger(FileScanCoordinator.name);
  private readonly queueLimit: number;
  private readonly queueTimeoutMs: number;
  private readonly lockTimeoutMs: number;
  private readonly lockPollMs: number;
  private slotOccupied = false;
  private readonly waiters: ScanWaiter[] = [];

  constructor(
    @Inject(FILE_SCANNER_ENGINE) private readonly scanner: FileScanner,
    @Inject(DATABASE_POOL) private readonly pool: Pool,
    config: ConfigService,
  ) {
    this.queueLimit = this.readInteger(
      config.get<string>('FILE_SCAN_QUEUE_LIMIT', String(DEFAULT_QUEUE_LIMIT)),
      DEFAULT_QUEUE_LIMIT,
      0,
      10,
    );
    this.queueTimeoutMs = this.readInteger(
      config.get<string>('FILE_SCAN_QUEUE_TIMEOUT_MS', String(DEFAULT_QUEUE_TIMEOUT_MS)),
      DEFAULT_QUEUE_TIMEOUT_MS,
      1000,
      120_000,
    );
    this.lockTimeoutMs = this.readInteger(
      config.get<string>('FILE_SCAN_LOCK_TIMEOUT_MS', String(DEFAULT_LOCK_TIMEOUT_MS)),
      DEFAULT_LOCK_TIMEOUT_MS,
      1000,
      120_000,
    );
    this.lockPollMs = this.readInteger(
      config.get<string>('FILE_SCAN_LOCK_POLL_MS', String(DEFAULT_LOCK_POLL_MS)),
      DEFAULT_LOCK_POLL_MS,
      25,
      1000,
    );
  }

  isConfigured(): boolean {
    return this.scanner.isConfigured();
  }

  checkConnection(): Promise<void> {
    return this.scanner.checkConnection();
  }

  async scan(source: ScanSource, maxBytes: number): Promise<ScanResult> {
    const releaseLocalSlot = await this.acquireLocalSlot();
    let client: PoolClient | undefined;
    let lockAcquired = false;
    let destroyClient = false;

    try {
      client = await this.acquireGlobalLock();
      lockAcquired = true;
      const lockLostController = new AbortController();
      const markLockLost = (error?: Error): void => {
        destroyClient = true;
        lockLostController.abort(error ?? new Error('PostgreSQL scan lock connection was lost.'));
      };
      const onClientError = (error: Error): void => markLockLost(error);
      const onClientEnd = (): void => markLockLost();
      client.on('error', onClientError);
      client.on('end', onClientEnd);
      try {
        return await this.scanner.scan(
          (signal) => source(AbortSignal.any([signal, lockLostController.signal])),
          maxBytes,
        );
      } finally {
        client.off('error', onClientError);
        client.off('end', onClientEnd);
      }
    } finally {
      if (client) {
        if (lockAcquired && !destroyClient) {
          try {
            const result = await client.query<{ unlocked: boolean }>(
              'SELECT pg_advisory_unlock($1, $2) AS unlocked',
              [SCAN_LOCK_NAMESPACE, SCAN_LOCK_ID],
            );
            if (!result.rows[0]?.unlocked) {
              destroyClient = true;
              this.logger.error('Global file-scan lock could not be released; discarding its PostgreSQL connection.');
            }
          } catch {
            destroyClient = true;
            this.logger.error('Global file-scan lock release failed; discarding its PostgreSQL connection.');
          }
        }
        client.release(destroyClient);
      }
      releaseLocalSlot();
    }
  }

  private acquireLocalSlot(): Promise<() => void> {
    if (!this.slotOccupied) {
      this.slotOccupied = true;
      return Promise.resolve(() => this.releaseLocalSlot());
    }

    if (this.waiters.length >= this.queueLimit) {
      return Promise.reject(new ServiceUnavailableException('ظرفیت بررسی فایل تکمیل است؛ کمی بعد دوباره تلاش کنید.'));
    }

    return new Promise((resolve, reject) => {
      const waiter: ScanWaiter = {
        resolve,
        reject,
      };
      waiter.timer = setTimeout(() => {
        const index = this.waiters.indexOf(waiter);
        if (index < 0) return;
        this.waiters.splice(index, 1);
        reject(new ServiceUnavailableException('صف بررسی فایل شلوغ است؛ درخواست را دوباره ارسال کنید.'));
      }, this.queueTimeoutMs);
      waiter.timer.unref();
      this.waiters.push(waiter);
    });
  }

  private releaseLocalSlot(): void {
    const next = this.waiters.shift();
    if (next) {
      if (next.timer) clearTimeout(next.timer);
      next.resolve(() => this.releaseLocalSlot());
      return;
    }
    this.slotOccupied = false;
  }

  private async acquireGlobalLock(): Promise<PoolClient> {
    let client: PoolClient;
    try {
      client = await this.pool.connect();
    } catch {
      throw new ServiceUnavailableException('ارتباط پایگاه داده برای هماهنگی بررسی فایل در دسترس نیست.');
    }

    try {
      const deadline = Date.now() + this.lockTimeoutMs;
      while (true) {
        const result = await client.query<{ locked: boolean }>(
          'SELECT pg_try_advisory_lock($1, $2) AS locked',
          [SCAN_LOCK_NAMESPACE, SCAN_LOCK_ID],
        );
        if (result.rows[0]?.locked) return client;
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          throw new ServiceUnavailableException('سرویس بررسی فایل مشغول است؛ کمی بعد دوباره تلاش کنید.');
        }
        await new Promise<void>((resolve) => setTimeout(resolve, Math.min(this.lockPollMs, remaining)));
      }
    } catch (error) {
      client.release(true);
      if (error instanceof ServiceUnavailableException) throw error;
      throw new ServiceUnavailableException('هماهنگی سرویس بررسی فایل انجام نشد؛ فایل در قرنطینه باقی می‌ماند.');
    }
  }

  private readInteger(value: string, fallback: number, min: number, max: number): number {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
  }
}
