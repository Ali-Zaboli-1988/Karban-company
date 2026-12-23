import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { decryptBackupFile, encryptBackupStream, parseBackupKey } from './backup-crypto.mjs';

const directory = await mkdtemp(resolve(tmpdir(), 'karban-backup-crypto-test-'));
const sourcePath = resolve(directory, 'source.dump');
const encryptedPath = resolve(directory, 'source.dump.krbk');
const restoredPath = resolve(directory, 'restored.dump');
const tamperedPath = resolve(directory, 'tampered.dump.krbk');
const rejectedPath = resolve(directory, 'must-not-exist.dump');
const collisionPath = resolve(directory, 'existing.dump');
const key = randomBytes(32);
const original = randomBytes(1024 * 1024 + 37);

try {
  await writeFile(sourcePath, original, { mode: 0o600 });
  await writeFile(collisionPath, Buffer.from('preserve-existing'), { mode: 0o600 });
  await assert.rejects(() => encryptBackupStream(createReadStream(sourcePath), collisionPath, key));
  assert.equal((await readFile(collisionPath)).toString(), 'preserve-existing');
  assert.equal(parseBackupKey(key.toString('hex')).length, 32);
  assert.throws(() => parseBackupKey('not-a-key'), /64 hexadecimal characters/);

  const encryptedStat = await encryptBackupStream(createReadStream(sourcePath), encryptedPath, key);
  assert.ok(encryptedStat.size > original.length);
  await decryptBackupFile(encryptedPath, restoredPath, key);
  assert.deepEqual(await readFile(restoredPath), original);

  const tampered = await readFile(encryptedPath);
  tampered[tampered.length - 1] ^= 0x01;
  await writeFile(tamperedPath, tampered, { mode: 0o600 });
  await assert.rejects(() => decryptBackupFile(tamperedPath, rejectedPath, key), /authentication\/decryption failed/);

  const wrongKeyPath = resolve(directory, 'wrong-key.dump');
  await assert.rejects(() => decryptBackupFile(encryptedPath, wrongKeyPath, randomBytes(32)), /authentication\/decryption failed/);

  await assert.rejects(() => decryptBackupFile(encryptedPath, collisionPath, key));
  assert.equal((await readFile(collisionPath)).toString(), 'preserve-existing');

  process.stdout.write('Backup crypto tests passed: key validation, streaming AES-256-GCM round-trip, tamper rejection, wrong-key rejection, and collision safety.\n');
} finally {
  key.fill(0);
  await rm(directory, { recursive: true, force: true });
}
