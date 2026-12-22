import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { DATABASE } from '../database/database.module.js';
import { ClamAvScannerService } from './clamav-scanner.service.js';
import { FILE_SCANNER } from './file-scanner.js';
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
  providers: [{ provide: DATABASE, useValue: {} }],
  exports: [DATABASE],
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

      expect(scanner).toBe(clamAv);
      expect(scanner).toBeInstanceOf(ClamAvScannerService);
      expect(scanner.isConfigured()).toBe(false);
    } finally {
      await moduleRef.close();
    }
  });
});
