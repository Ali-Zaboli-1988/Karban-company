import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { DATABASE, DATABASE_POOL } from '../database/database.module.js';
import { ClamAvScannerService } from './clamav-scanner.service.js';
import { FILE_SCANNER, FILE_SCANNER_ENGINE } from './file-scanner.js';
import { FileScanCoordinator } from './file-scan-coordinator.service.js';
import { StorageModule } from './storage.module.js';

const config = {
  get: (_key: string, fallback?: string) => fallback,
};

@Global()
@Module({
  providers: [{ provide: ConfigService, useValue: config }],
  exports: [ConfigService],
})
class TestConfigModule {}

@Global()
@Module({
  providers: [
    { provide: DATABASE, useValue: {} },
    { provide: DATABASE_POOL, useValue: { connect: vi.fn() } },
  ],
  exports: [DATABASE, DATABASE_POOL],
})
class TestDatabaseModule {}

describe('StorageModule scanner binding', () => {
  it('exposes the configured ClamAV adapter through the provider-neutral token', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [TestConfigModule, TestDatabaseModule, StorageModule],
    }).compile();

    try {
      const scanner = moduleRef.get(FILE_SCANNER);
      const clamAv = moduleRef.get(ClamAvScannerService);

      expect(scanner).toBeInstanceOf(FileScanCoordinator);
      expect(moduleRef.get(FILE_SCANNER_ENGINE)).toBe(clamAv);
      expect(scanner).not.toBe(clamAv);
      expect(scanner.isConfigured()).toBe(false);
    } finally {
      await moduleRef.close();
    }
  });
});
