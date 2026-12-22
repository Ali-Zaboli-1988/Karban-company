import { EventEmitter } from 'node:events';
import type { ConfigService } from '@nestjs/config';
import type { Pool, PoolClient } from 'pg';
import { ServiceUnavailableException } from '@nestjs/common';
import { FileScanCoordinator } from './file-scan-coordinator.service.js';
import type { FileScanner, ScanResult } from './file-scanner.js';

const scanResult: ScanResult = {
  clean: true,
  infected: false,
  bytesScanned: 4,
  sha256: 'a'.repeat(64),
  signature: null,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function config(overrides: Record<string, string> = {}): ConfigService {
  return {
    get: (key: string, fallback?: string) => overrides[key] ?? fallback,
  } as ConfigService;
}

function postgresClient(
  query: PoolClient['query'] = vi.fn(async () => ({ rows: [{ locked: true, unlocked: true }] })) as unknown as PoolClient['query'],
) {
  const client = new EventEmitter() as EventEmitter & {
    query: PoolClient['query'];
    release: ReturnType<typeof vi.fn>;
  };
  client.query = query;
  client.release = vi.fn();
  return client as unknown as PoolClient & { release: ReturnType<typeof vi.fn> };
}

function scanner(overrides: Partial<FileScanner> = {}): FileScanner {
  return {
    isConfigured: vi.fn(() => true),
    checkConnection: vi.fn(async () => undefined),
    scan: vi.fn(async (source) => {
      await source(new AbortController().signal);
      return scanResult;
    }),
    ...overrides,
  };
}

describe('FileScanCoordinator', () => {
  it('serializes scans, bounds the local queue, and opens streams only after a slot is granted', async () => {
    const firstScanGate = deferred<ScanResult>();
    const firstStarted = deferred<void>();
    let activeScans = 0;
    let maxActiveScans = 0;
    const engine = scanner({
      scan: vi.fn(async (source) => {
        activeScans += 1;
        maxActiveScans = Math.max(maxActiveScans, activeScans);
        await source(new AbortController().signal);
        if (activeScans === 1) firstStarted.resolve();
        const result = activeScans === 1 ? await firstScanGate.promise : scanResult;
        activeScans -= 1;
        return result;
      }),
    });
    const clients: Array<ReturnType<typeof postgresClient>> = [];
    const connect = vi.fn(async () => {
      const client = postgresClient();
      clients.push(client);
      return client;
    });
    const pool = { connect } as unknown as Pool;
    const coordinator = new FileScanCoordinator(
      engine,
      pool,
      config({ FILE_SCAN_QUEUE_LIMIT: '1', FILE_SCAN_QUEUE_TIMEOUT_MS: '5000' }),
    );

    let firstSourceOpened = false;
    let secondSourceOpened = false;
    const first = coordinator.scan(async () => {
      firstSourceOpened = true;
      return [];
    }, 10);
    await firstStarted.promise;

    const second = coordinator.scan(async () => {
      secondSourceOpened = true;
      return [];
    }, 10);

    await expect(coordinator.scan(async () => [], 10))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(firstSourceOpened).toBe(true);
    expect(secondSourceOpened).toBe(false);
    expect(connect).toHaveBeenCalledTimes(1);

    firstScanGate.resolve(scanResult);
    await expect(first).resolves.toEqual(scanResult);
    await expect(second).resolves.toEqual(scanResult);

    expect(secondSourceOpened).toBe(true);
    expect(maxActiveScans).toBe(1);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(clients.every((client) => client.release.mock.calls.length === 1)).toBe(true);
  });

  it('waits for the deployment-wide PostgreSQL lock before opening the S3 stream', async () => {
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [{ locked: false }] })
      .mockResolvedValueOnce({ rows: [{ locked: true }] })
      .mockResolvedValueOnce({ rows: [{ unlocked: true }] });
    const client = postgresClient(query as unknown as PoolClient['query']);
    const pool = { connect: vi.fn(async () => client) } as unknown as Pool;
    const engine = scanner();
    const source = vi.fn(async () => []);
    const coordinator = new FileScanCoordinator(
      engine,
      pool,
      config({ FILE_SCAN_LOCK_POLL_MS: '25', FILE_SCAN_LOCK_TIMEOUT_MS: '1000' }),
    );

    await expect(coordinator.scan(source, 10)).resolves.toEqual(scanResult);

    expect(query).toHaveBeenCalledTimes(3);
    expect(source).toHaveBeenCalledOnce();
    expect(client.release).toHaveBeenCalledWith(false);
  });

  it('aborts the S3 source when the PostgreSQL lock connection is lost during scanning', async () => {
    const query = vi.fn(async () => ({ rows: [{ locked: true }] }));
    const client = postgresClient(query as unknown as PoolClient['query']);
    const pool = { connect: vi.fn(async () => client) } as unknown as Pool;
    const source = vi.fn((signal: AbortSignal) => new Promise<never>((_resolve, reject) => {
      if (signal.aborted) {
        reject(new Error('global scan lock lost'));
        return;
      }
      signal.addEventListener('abort', () => reject(new Error('global scan lock lost')), { once: true });
    }));
    const engine = scanner({
      scan: vi.fn(async (scanSource) => {
        const controller = new AbortController();
        const pending = scanSource(controller.signal);
        client.emit('error', new Error('PostgreSQL scan-lock connection lost.'));
        await pending;
        return scanResult;
      }),
    });
    const coordinator = new FileScanCoordinator(engine, pool, config());

    await expect(coordinator.scan(source, 10)).rejects.toThrow('global scan lock lost');

    expect(source).toHaveBeenCalledOnce();
    expect(query).toHaveBeenCalledOnce();
    expect(client.release).toHaveBeenCalledWith(true);
  });

  it('releases the deployment-wide lock when the scanner fails', async () => {
    const query = vi.fn(async () => ({ rows: [{ locked: true, unlocked: true }] }));
    const client = postgresClient(query as unknown as PoolClient['query']);
    const pool = { connect: vi.fn(async () => client) } as unknown as Pool;
    const engine = scanner({
      scan: vi.fn(async () => {
        throw new Error('scanner connection lost');
      }),
    });
    const coordinator = new FileScanCoordinator(engine, pool, config());

    await expect(coordinator.scan(async () => [], 10)).rejects.toThrow('scanner connection lost');

    expect(query).toHaveBeenCalledTimes(2);
    expect(client.release).toHaveBeenCalledWith(false);
  });

  it('discards a database connection when it cannot release the advisory lock', async () => {
    const client = postgresClient(vi.fn()
      .mockResolvedValueOnce({ rows: [{ locked: true }] })
      .mockRejectedValueOnce(new Error('connection lost')) as unknown as PoolClient['query']);
    const pool = { connect: vi.fn(async () => client) } as unknown as Pool;
    const coordinator = new FileScanCoordinator(
      scanner(),
      pool,
      config(),
    );

    await expect(coordinator.scan(async () => [], 10)).resolves.toEqual(scanResult);

    expect(client.release).toHaveBeenCalledWith(true);
  });

  it('fails closed when the global scan lock cannot be acquired', async () => {
    const client = postgresClient(vi.fn(async () => ({ rows: [{ locked: false }] })) as unknown as PoolClient['query']);
    const pool = { connect: vi.fn(async () => client) } as unknown as Pool;
    const source = vi.fn(async () => []);
    const coordinator = new FileScanCoordinator(
      scanner(),
      pool,
      config({ FILE_SCAN_LOCK_TIMEOUT_MS: '1000', FILE_SCAN_LOCK_POLL_MS: '1000' }),
    );

    await expect(coordinator.scan(source, 10)).rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(source).not.toHaveBeenCalled();
    expect(client.release).toHaveBeenCalledWith(true);
  });
});
