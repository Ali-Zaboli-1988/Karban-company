import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { encryptBackupStream } from './backup-crypto.mjs';
import { createBackupConfig } from './backup-config.mjs';

process.umask(0o077);

function runPgDump() {
  const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
  const child = spawn('docker', [
    'compose', 'exec', '-T', 'postgres',
    'pg_dump', '-U', 'karban', '-d', 'karban',
    '--format=custom', '--no-owner', '--no-acl',
  ], { cwd: projectRoot, stdio: ['ignore', 'pipe', 'inherit'], env: process.env });

  const exit = new Promise((resolveExit, rejectExit) => {
    child.once('error', rejectExit);
    child.once('close', (code, signal) => {
      if (code === 0) resolveExit();
      else rejectExit(new Error(`pg_dump exited unsuccessfully (code=${code}, signal=${signal || 'none'}).`));
    });
  });

  return { stdout: child.stdout, exit };
}

async function main() {
  const config = createBackupConfig();
  let workDir;
  try {
    workDir = await mkdtemp(resolve(tmpdir(), 'karban-db-backup-'));
  } catch (error) {
    config.client.destroy();
    config.key.fill(0);
    throw error;
  }
  const encryptedPath = resolve(workDir, 'database.dump.krbk');
  const createdAt = new Date();
  const datePath = createdAt.toISOString().slice(0, 10).replaceAll('-', '/');
  const objectKey = `${config.prefix}/${datePath}/karban-${createdAt.toISOString().replaceAll(':', '').replaceAll('.', '-')}-${randomUUID()}.dump.krbk`;

  try {
    const dump = runPgDump();
    try {
      await encryptBackupStream(dump.stdout, encryptedPath, config.key);
      await dump.exit;
    } catch (error) {
      await dump.exit.catch(() => undefined);
      throw error;
    }

    const { size } = await stat(encryptedPath);
    if (size > 5 * 1024 ** 3) {
      throw new Error('Encrypted backup exceeds the 5 GiB single-request S3 upload limit. Configure multipart backup upload before this database grows further.');
    }
    await config.client.send(new PutObjectCommand({
      Bucket: config.bucket,
      Key: objectKey,
      Body: createReadStream(encryptedPath),
      ContentLength: size,
      ContentType: 'application/vnd.karban.encrypted-postgresql-backup',
      Metadata: {
        format: 'karban-aes-256-gcm-v1',
        'key-id': config.keyId,
        'created-at': createdAt.toISOString(),
        source: 'postgresql-custom-dump',
      },
    }));

    process.stdout.write(`Encrypted PostgreSQL backup uploaded: s3://${config.bucket}/${objectKey} (${size} bytes).\n`);
  } finally {
    config.client.destroy();
    await rm(workDir, { recursive: true, force: true });
    config.key.fill(0);
  }
}

main().catch((error) => {
  process.stderr.write(`PostgreSQL backup failed: ${error instanceof Error ? error.message : 'unknown error'}\n`);
  process.exitCode = 1;
});
