import { S3Client } from '@aws-sdk/client-s3';
import { parseBackupKey } from './backup-crypto.mjs';

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

export function createBackupConfig({ restore = false } = {}) {
  const endpoint = new URL(required('BACKUP_S3_ENDPOINT'));
  if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new Error('BACKUP_S3_ENDPOINT must be a clean HTTPS URL without embedded credentials, query, or fragment.');
  }

  const bucket = required('BACKUP_S3_BUCKET');
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) {
    throw new Error('BACKUP_S3_BUCKET is not a valid S3 bucket name.');
  }
  const appFilesBucket = required('BACKUP_APP_FILES_BUCKET');
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(appFilesBucket)) {
    throw new Error('BACKUP_APP_FILES_BUCKET must match the configured application S3 bucket name.');
  }
  if (bucket === appFilesBucket) {
    throw new Error('Database backups must use a dedicated bucket, separate from the application file bucket.');
  }

  const prefix = (process.env.BACKUP_S3_PREFIX || 'karban/database').replace(/^\/+|\/+$/g, '');
  if (prefix.split('/').some((part) => part === '.' || part === '..') || !/^[a-zA-Z0-9/_-]+$/.test(prefix)) {
    throw new Error('BACKUP_S3_PREFIX contains invalid path segments or characters.');
  }

  const keyId = required('BACKUP_ENCRYPTION_KEY_ID');
  const accessKeyId = required(restore ? 'BACKUP_RESTORE_S3_ACCESS_KEY_ID' : 'BACKUP_S3_ACCESS_KEY_ID');
  const secretAccessKey = required(restore ? 'BACKUP_RESTORE_S3_SECRET_ACCESS_KEY' : 'BACKUP_S3_SECRET_ACCESS_KEY');
  const key = parseBackupKey(required('BACKUP_ENCRYPTION_KEY'));
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(keyId)) {
    key.fill(0);
    throw new Error('BACKUP_ENCRYPTION_KEY_ID must be 1-64 safe identifier characters.');
  }

  try {
    const client = new S3Client({
      endpoint: endpoint.toString().replace(/\/$/, ''),
      region: process.env.BACKUP_S3_REGION?.trim() || 'auto',
      forcePathStyle: process.env.BACKUP_S3_FORCE_PATH_STYLE !== 'false',
      credentials: {
        accessKeyId,
        secretAccessKey,
      },
    });
    return { bucket, prefix, key, keyId, client };
  } catch (error) {
    key.fill(0);
    throw error;
  }
}
