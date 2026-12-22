import { ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { KarbanDatabase } from '../database/database.module.js';
import type { FileScanner } from '../storage/file-scanner.js';
import { S3StorageService } from '../storage/s3-storage.service.js';
import { HealthController } from './health.controller.js';

describe('HealthController readiness', () => {
  const databaseExecute = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  const storageConfigured = vi.fn<() => boolean>();
  const storageCheck = vi.fn<() => Promise<void>>();
  const scannerConfigured = vi.fn<() => boolean>();
  const scannerCheck = vi.fn<() => Promise<void>>();
  const getEnvironment = vi.fn<() => string>();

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

  beforeEach(() => {
    vi.clearAllMocks();
    storageConfigured.mockReturnValue(true);
    scannerConfigured.mockReturnValue(true);
    storageCheck.mockResolvedValue(undefined);
    scannerCheck.mockResolvedValue(undefined);
  });

  it('keeps local development readiness independent from optional storage', async () => {
    getEnvironment.mockReturnValue('development');
    storageConfigured.mockReturnValue(false);
    scannerConfigured.mockReturnValue(false);
    const controller = new HealthController(database, config, storage, scanner);

    await expect(controller.getReadiness()).resolves.toEqual({ status: 'ready', database: 'ok' });
    expect(storageCheck).not.toHaveBeenCalled();
    expect(scannerCheck).not.toHaveBeenCalled();
  });

  it('requires both S3 and ClamAV in production readiness', async () => {
    getEnvironment.mockReturnValue('production');
    storageConfigured.mockReturnValue(false);
    const controller = new HealthController(database, config, storage, scanner);

    await expect(controller.getReadiness()).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(storageCheck).not.toHaveBeenCalled();
  });

  it('checks live storage and scanner connections before marking production ready', async () => {
    getEnvironment.mockReturnValue('production');
    const controller = new HealthController(database, config, storage, scanner);

    await expect(controller.getReadiness()).resolves.toEqual({
      status: 'ready', database: 'ok', privateStorage: 'ok', malwareScanner: 'ok',
    });
    expect(storageCheck).toHaveBeenCalledOnce();
    expect(scannerCheck).toHaveBeenCalledOnce();
  });

  it('fails production readiness when either external dependency is unhealthy', async () => {
    getEnvironment.mockReturnValue('production');
    scannerCheck.mockRejectedValue(new Error('offline'));
    const controller = new HealthController(database, config, storage, scanner);

    await expect(controller.getReadiness()).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(storageCheck).toHaveBeenCalledOnce();
    expect(scannerCheck).toHaveBeenCalledOnce();
  });

  it('reports database failures as service unavailable without probing downstream dependencies', async () => {
    getEnvironment.mockReturnValue('production');
    databaseExecute.mockRejectedValueOnce(new Error('database offline'));
    const controller = new HealthController(database, config, storage, scanner);

    await expect(controller.getReadiness()).rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(storageCheck).not.toHaveBeenCalled();
    expect(scannerCheck).not.toHaveBeenCalled();
  });

  it('starts the storage and scanner probes concurrently', async () => {
    getEnvironment.mockReturnValue('production');
    storageCheck.mockRejectedValueOnce(new Error('S3 offline'));
    const controller = new HealthController(database, config, storage, scanner);

    await expect(controller.getReadiness()).rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(storageCheck).toHaveBeenCalledOnce();
    expect(scannerCheck).toHaveBeenCalledOnce();
  });
});
