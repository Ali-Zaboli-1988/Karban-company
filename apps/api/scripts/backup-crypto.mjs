import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { appendFile, open, stat, unlink, writeFile } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';

const MAGIC = Buffer.from('KRBK\x01', 'binary');
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = MAGIC.length + NONCE_BYTES;

export function parseBackupKey(value) {
  if (typeof value !== 'string' || !/^[a-fA-F0-9]{64}$/.test(value)) {
    throw new Error('BACKUP_ENCRYPTION_KEY must be exactly 64 hexadecimal characters (32 bytes).');
  }
  return Buffer.from(value, 'hex');
}

export async function encryptBackupStream(source, outputPath, key) {
  if (!Buffer.isBuffer(key) || key.length !== 32) {
    throw new Error('Backup encryption requires a 256-bit key.');
  }

  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const header = Buffer.concat([MAGIC, nonce]);
  let outputCreated = false;

  try {
    await writeFile(outputPath, header, { flag: 'wx', mode: 0o600 });
    outputCreated = true;
    await pipeline(source, cipher, createWriteStream(outputPath, { flags: 'a', mode: 0o600 }));
    await appendFile(outputPath, cipher.getAuthTag(), { mode: 0o600 });
    return await stat(outputPath);
  } catch (error) {
    if (outputCreated) await unlink(outputPath).catch(() => undefined);
    throw error;
  }
}

export async function decryptBackupFile(inputPath, outputPath, key) {
  if (!Buffer.isBuffer(key) || key.length !== 32) {
    throw new Error('Backup decryption requires a 256-bit key.');
  }

  const inputStat = await stat(inputPath);
  if (inputStat.size < HEADER_BYTES + TAG_BYTES) {
    throw new Error('Encrypted backup is truncated.');
  }

  const handle = await open(inputPath, 'r');
  let header;
  let tag;
  try {
    header = Buffer.alloc(HEADER_BYTES);
    tag = Buffer.alloc(TAG_BYTES);
    const headerRead = await handle.read(header, 0, HEADER_BYTES, 0);
    const tagRead = await handle.read(tag, 0, TAG_BYTES, inputStat.size - TAG_BYTES);
    if (headerRead.bytesRead !== HEADER_BYTES || tagRead.bytesRead !== TAG_BYTES) {
      throw new Error('Encrypted backup is truncated.');
    }
  } finally {
    await handle.close();
  }

  if (!header.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('Encrypted backup format or version is unsupported.');
  }

  const decipher = createDecipheriv('aes-256-gcm', key, header.subarray(MAGIC.length));
  decipher.setAuthTag(tag);
  const outputHandle = await open(outputPath, 'wx', 0o600);

  try {
    await pipeline(
      createReadStream(inputPath, { start: HEADER_BYTES, end: inputStat.size - TAG_BYTES - 1 }),
      decipher,
      createWriteStream(outputPath, { fd: outputHandle.fd, autoClose: false }),
    );
    await outputHandle.close();
    return await stat(outputPath);
  } catch (error) {
    await outputHandle.close().catch(() => undefined);
    await unlink(outputPath).catch(() => undefined);
    throw new Error('Backup authentication/decryption failed.', { cause: error });
  }
}
