import { Module } from '@nestjs/common';
import { ClamAvScannerService } from './clamav-scanner.service.js';
import { S3StorageService } from './s3-storage.service.js';
import { PrivateFilesService } from './private-files.service.js';

@Module({
  providers: [S3StorageService, ClamAvScannerService, PrivateFilesService],
  exports: [S3StorageService, ClamAvScannerService, PrivateFilesService],
})
export class StorageModule {}
