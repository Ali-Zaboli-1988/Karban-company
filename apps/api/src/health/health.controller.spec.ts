import { ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { KarbanDatabase } from '../database/database.module.js';
import type { FileScanner } from '../storage/file-scanner.js';
import { S3StorageService } from '../storage/s3-storage.service.js';
import type { RedisThrottlerStorage } from '../rate-limit/redis-throttler.storage.js';
import { HealthController } from './health.controller.js';

describe('HealthController readiness', () => {
  const databaseExecute = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const storageConfigured = vi.fn<() => boolean>();
  const storageCheck = vi.fn<() => Promise<void>>();
  const scannerConfigured = vi.fn<() => boolean>();
  const scannerCheck = vi.fn<() => Promise<void>>();
  const getEnvironment = vi.fn<() => string>();
  const redisConfigured = vi.fn<() => boolean>();
  const redisCheck = vi.fn<() => Promise<void>>();

  const database = { execute: databaseExecute } as unknown as KarbanDatabase;
  const storage = {
    isConfigured: storageConfigured,
    checkConnection: storageCheck,
  } as unknown as S3StorageService;
  const scanner = {
    isConfigured: scannerConfigured,
    checkConnection: scannerCheck,
  } as unknown as FileScanner;
  const config = { get: getEnvironment } as unknown as ConfigService;
  const redis = { isConfigured: redisConfigured, checkConnection: redisCheck } as unknown as RedisThrottlerStorage;

  beforeEach(() => {
    vi.clearAllMocks();
    storageConfigured.mockReturnValue(true);
    scannerConfigured.mockReturnValue(true);
    storageCheck.mockResolvedValue(undefined);
    scannerCheck.mockResolvedValue(undefined);
    redisConfigured.mockReturnValue(true);
    redisCheck.mockResolvedValue(undefined);
  });

  it('exposes only an aggregate public status when dependencies are healthy', async () => {
    getEnvironment.mockReturnValue('development');
    const controller = new HealthController(database, config, storage, scanner, redis);

    await expect(controller.getPublicStatus()).resolves.toMatchObject({
      status: 'operational', checkedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    });
  });

  it('returns an aggregate degraded state without leaking dependency details', async () => {
    getEnvironment.mockReturnValue('production');
    storageConfigured.mockReturnValue(false);
    const controller = new HealthController(database, config, storage, scanner, redis);

    await expect(controller.getPublicStatus()).resolves.toMatchObject({
      status: 'degraded', checkedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    });
  });

  it('keeps local development readiness independent from optional storage', async () => {
    getEnvironment.mockReturnValue('development');
    storageConfigured.mockReturnValue(false);
    scannerConfigured.mockReturnValue(false);
    const controller = new HealthController(database, config, storage, scanner, redis);

    await expect(controller.getReadiness()).resolves.toEqual({ status: 'ready' });
    expect(storageCheck).not.toHaveBeenCalled();
    expect(scannerCheck).not.toHaveBeenCalled();
  });

  it('requires S3, ClamAV, and Redis in production readiness', async () => {
    getEnvironment.mockReturnValue('production');
    storageConfigured.mockReturnValue(false);
    const controller = new HealthController(database, config, storage, scanner, redis);

    await expect(controller.getReadiness()).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(storageCheck).not.toHaveBeenCalled();
  });

  it('checks live storage and scanner connections before marking production ready', async () => {
    getEnvironment.mockReturnValue('production');
    const controller = new HealthController(database, config, storage, scanner, redis);

    await expect(controller.getReadiness()).resolves.toEqual({ status: 'ready' });
    expect(storageCheck).toHaveBeenCalledOnce();
    expect(scannerCheck).toHaveBeenCalledOnce();
  });

  it('fails production readiness when either external dependency is unhealthy', async () => {
    getEnvironment.mockReturnValue('production');
    scannerCheck.mockRejectedValue(new Error('offline'));
    const controller = new HealthController(database, config, storage, scanner, redis);

    await expect(controller.getReadiness()).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(storageCheck).toHaveBeenCalledOnce();
    expect(scannerCheck).toHaveBeenCalledOnce();
    expect(redisCheck).toHaveBeenCalledOnce();
  });

  it('reports database failures as service unavailable without probing downstream dependencies', async () => {
    getEnvironment.mockReturnValue('production');
    databaseExecute.mockRejectedValueOnce(new Error('database offline'));
    const controller = new HealthController(database, config, storage, scanner, redis);

    await expect(controller.getReadiness()).rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(storageCheck).not.toHaveBeenCalled();
    expect(scannerCheck).not.toHaveBeenCalled();
    expect(redisCheck).not.toHaveBeenCalled();
  });

  it('starts the storage and scanner probes concurrently', async () => {
    getEnvironment.mockReturnValue('production');
    storageCheck.mockRejectedValueOnce(new Error('S3 offline'));
    const controller = new HealthController(database, config, storage, scanner, redis);

    await expect(controller.getReadiness()).rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(storageCheck).toHaveBeenCalledOnce();
    expect(scannerCheck).toHaveBeenCalledOnce();
    expect(redisCheck).toHaveBeenCalledOnce();
  });

  it('fails production readiness when Redis becomes unavailable after startup', async () => {
    getEnvironment.mockReturnValue('production');
    redisCheck.mockRejectedValue(new Error('redis offline'));
    const controller = new HealthController(database, config, storage, scanner, redis);

    await expect(controller.getReadiness()).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(redisCheck).toHaveBeenCalledOnce();
  });

  it('reuses a short-lived aggregate status result for concurrent public requests', async () => {
    getEnvironment.mockReturnValue('development');
    const controller = new HealthController(database, config, storage, scanner, redis);

    const first = await controller.getPublicStatus();
    const second = await controller.getPublicStatus();
    expect(second).toEqual(first);
    expect(databaseExecute).toHaveBeenCalledOnce();
  });
});
