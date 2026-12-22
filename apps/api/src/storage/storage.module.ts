import { Module } from '@nestjs/common';
import { ClamAvScannerService } from './clamav-scanner.service.js';
import { FILE_SCANNER, FILE_SCANNER_ENGINE } from './file-scanner.js';
import { FileScanCoordinator } from './file-scan-coordinator.service.js';
import { S3StorageService } from './s3-storage.service.js';
import { PrivateFilesService } from './private-files.service.js';
import { PrivateFilesMaintenanceService } from './private-files-maintenance.service.js';

@Module({
  providers: [
    S3StorageService,
    ClamAvScannerService,
    { provide: FILE_SCANNER_ENGINE, useExisting: ClamAvScannerService },
    FileScanCoordinator,
    { provide: FILE_SCANNER, useExisting: FileScanCoordinator },
    PrivateFilesService,
    PrivateFilesMaintenanceService,
  ],
  exports: [S3StorageService, FILE_SCANNER, PrivateFilesService],
})
export class StorageModule {}
