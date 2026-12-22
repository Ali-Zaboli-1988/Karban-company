import { Module } from '@nestjs/common';
import { ClamAvScannerService } from './clamav-scanner.service.js';
import { FILE_SCANNER } from './file-scanner.js';
import { S3StorageService } from './s3-storage.service.js';
import { PrivateFilesService } from './private-files.service.js';

@Module({
  providers: [
    S3StorageService,
    ClamAvScannerService,
    { provide: FILE_SCANNER, useExisting: ClamAvScannerService },
    PrivateFilesService,
  ],
  exports: [S3StorageService, FILE_SCANNER, PrivateFilesService],
})
export class StorageModule {}
