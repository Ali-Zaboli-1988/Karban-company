import { spawn } from 'node:child_process';
import { createWriteStream, createReadStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { pipeline } from 'node:stream/promises';
import { decryptBackupFile } from './backup-crypto.mjs';
import { createBackupConfig } from './backup-config.mjs';

process.umask(0o077);

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

function runDocker(args, options = {}) {
  const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
  return spawn('docker', ['compose', ...args], {
    cwd: projectRoot,
    stdio: options.stdio || ['ignore', 'pipe', 'inherit'],
    env: process.env,
  });
}

async function runAndWait(child) {
  await new Promise((resolveExit, rejectExit) => {
    child.once('error', rejectExit);
    child.once('close', (code, signal) => {
      if (code === 0) resolveExit();
      else rejectExit(new Error(`Docker/PostgreSQL restore command failed (code=${code}, signal=${signal || 'none'}).`));
    });
  });
}

async function pipeToDocker(source, child) {
  const exit = runAndWait(child).then(
    () => ({ ok: true }),
    (error) => ({ ok: false, error }),
  );
  try {
    await pipeline(source, child.stdin);
    const result = await exit;
    if (!result.ok) throw result.error;
  } catch (error) {
    child.kill('SIGTERM');
    await exit;
    throw error;
  }
}

async function main() {
  if (required('BACKUP_RESTORE_CONFIRM') !== 'RESTORE_TO_SEPARATE_DATABASE') {
    throw new Error('Set BACKUP_RESTORE_CONFIRM=RESTORE_TO_SEPARATE_DATABASE to confirm an isolated restore.');
  }
  const targetDatabase = required('BACKUP_RESTORE_DATABASE');
  if (!/^karban_restore_[a-z0-9_]{1,49}$/.test(targetDatabase)) {
    throw new Error('BACKUP_RESTORE_DATABASE must be a new, isolated database name beginning with karban_restore_.');
  }

  const config = createBackupConfig({ restore: true });
  let workDir;
  try {
    workDir = await mkdtemp(resolve(tmpdir(), 'karban-db-restore-'));
  } catch (error) {
    config.client.destroy();
    config.key.fill(0);
    throw error;
  }

  const encryptedPath = resolve(workDir, 'database.dump.krbk');
  const dumpPath = resolve(workDir, 'database.dump');
  try {
    const objectKey = required('BACKUP_OBJECT_KEY');
    if (!objectKey.startsWith(`${config.prefix}/`) || !objectKey.endsWith('.dump.krbk') || objectKey.includes('\\') || objectKey.split('/').some((part) => part === '.' || part === '..')) {
      throw new Error('BACKUP_OBJECT_KEY must reference an object under the configured backup prefix.');
    }

    const response = await config.client.send(new GetObjectCommand({ Bucket: config.bucket, Key: objectKey }));
    if (response.ContentLength === undefined || response.ContentLength < 33 || response.ContentLength > 5 * 1024 ** 3) {
      throw new Error('Backup object size is invalid or exceeds the supported 5 GiB limit.');
    }
    if (response.Metadata?.format !== 'karban-aes-256-gcm-v1' || response.Metadata?.['key-id'] !== config.keyId) {
      throw new Error('Backup metadata format/key ID does not match the configured decryption key.');
    }
    if (!response.Body) throw new Error('Backup object has no response body.');
    await pipeline(response.Body, createWriteStream(encryptedPath, { flags: 'wx', mode: 0o600 }));
    await decryptBackupFile(encryptedPath, dumpPath, config.key);

    const validate = runDocker([
      'exec', '-T', 'postgres', 'sh', '-ec',
      'tmp=$(mktemp /tmp/karban-restore-check.XXXXXX); trap "rm -f $tmp" EXIT; cat > "$tmp"; pg_restore --list "$tmp" >/dev/null',
    ], { stdio: ['pipe', 'ignore', 'inherit'] });
    await pipeToDocker(createReadStream(dumpPath), validate);

    const createDatabase = runDocker(['exec', '-T', 'postgres', 'createdb', '-U', 'karban', targetDatabase]);
    await runAndWait(createDatabase);

    const restore = runDocker([
      'exec', '-T', 'postgres', 'pg_restore', '-U', 'karban', '-d', targetDatabase,
      '--no-owner', '--no-acl', '--exit-on-error',
    ], { stdio: ['pipe', 'ignore', 'inherit'] });
    await pipeToDocker(createReadStream(dumpPath), restore);

    process.stdout.write(`Backup restored successfully into isolated database ${targetDatabase}. The source database was not modified.\n`);
  } finally {
    config.client.destroy();
    config.key.fill(0);
    await rm(workDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  process.stderr.write(`PostgreSQL restore failed: ${error instanceof Error ? error.message : 'unknown error'}\n`);
  process.exitCode = 1;
});
