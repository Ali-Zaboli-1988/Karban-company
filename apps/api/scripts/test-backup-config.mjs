import assert from 'node:assert/strict';
import { createBackupConfig } from './backup-config.mjs';

const names = [
  'BACKUP_S3_ENDPOINT', 'BACKUP_S3_BUCKET', 'BACKUP_S3_ACCESS_KEY_ID',
  'BACKUP_S3_SECRET_ACCESS_KEY', 'BACKUP_S3_PREFIX', 'BACKUP_ENCRYPTION_KEY',
  'BACKUP_ENCRYPTION_KEY_ID', 'BACKUP_S3_REGION', 'BACKUP_S3_FORCE_PATH_STYLE', 'S3_BUCKET',
  'BACKUP_RESTORE_S3_ACCESS_KEY_ID', 'BACKUP_RESTORE_S3_SECRET_ACCESS_KEY', 'BACKUP_APP_FILES_BUCKET',
];
const original = new Map(names.map((name) => [name, process.env[name]]));

function configure(overrides = {}) {
  delete process.env.BACKUP_RESTORE_S3_ACCESS_KEY_ID;
  delete process.env.BACKUP_RESTORE_S3_SECRET_ACCESS_KEY;
  Object.assign(process.env, {
    BACKUP_S3_ENDPOINT: 'https://s3.example.invalid',
    BACKUP_S3_BUCKET: 'karban-db-backups',
    BACKUP_S3_ACCESS_KEY_ID: 'test-access-key',
    BACKUP_S3_SECRET_ACCESS_KEY: 'test-secret-key',
    BACKUP_S3_PREFIX: 'karban/database',
    BACKUP_ENCRYPTION_KEY: '11'.repeat(32),
    BACKUP_ENCRYPTION_KEY_ID: 'backup-key-test-01',
    BACKUP_S3_REGION: 'auto',
    BACKUP_S3_FORCE_PATH_STYLE: 'true',
    BACKUP_APP_FILES_BUCKET: 'karban-user-files',
    ...overrides,
  });
}

try {
  configure();
  const config = createBackupConfig();
  assert.equal(config.bucket, 'karban-db-backups');
  assert.equal(config.key.length, 32);
  assert.equal(config.keyId, 'backup-key-test-01');
  config.client.destroy();
  config.key.fill(0);

  configure({ BACKUP_RESTORE_S3_ACCESS_KEY_ID: 'restore-access-key', BACKUP_RESTORE_S3_SECRET_ACCESS_KEY: 'restore-secret-key' });
  const restoreConfig = createBackupConfig({ restore: true });
  restoreConfig.client.destroy();
  restoreConfig.key.fill(0);

  configure();
  assert.throws(() => createBackupConfig({ restore: true }), /BACKUP_RESTORE_S3_ACCESS_KEY_ID is required/);

  configure({ BACKUP_S3_ENDPOINT: 'http://s3.example.invalid' });
  assert.throws(() => createBackupConfig(), /HTTPS URL/);

  configure({ BACKUP_S3_BUCKET: 'karban-user-files' });
  assert.throws(() => createBackupConfig(), /dedicated bucket/);

  configure({ BACKUP_S3_PREFIX: 'karban/../private' });
  assert.throws(() => createBackupConfig(), /invalid path segments/);

  configure({ BACKUP_ENCRYPTION_KEY: 'too-short' });
  assert.throws(() => createBackupConfig(), /64 hexadecimal characters/);

  configure({ BACKUP_ENCRYPTION_KEY_ID: 'invalid key id' });
  assert.throws(() => createBackupConfig(), /safe identifier characters/);

  process.stdout.write('Backup configuration tests passed: separate upload/restore credentials, HTTPS enforcement, bucket separation, prefix validation, key length, and key ID validation.\n');
} finally {
  for (const [name, value] of original) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}
