import { GetObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { describe, expect, it, vi } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import { ServiceUnavailableException } from '@nestjs/common';
import { S3StorageService } from './s3-storage.service.js';

function fakeConfig(values: Record<string, string>): ConfigService {
  return {
    get: (key: string, fallback?: string) => values[key] ?? fallback,
  } as ConfigService;
}

const validStorageConfig = {
  NODE_ENV: 'development',
  S3_ENDPOINT: 'https://s3.example.net',
  S3_REGION: 'auto',
  S3_BUCKET: 'karban-private',
  S3_ACCESS_KEY_ID: 'AKIAIOSFODNN7EXAMPLE',
  S3_SECRET_ACCESS_KEY: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  S3_FORCE_PATH_STYLE: 'false',
};

describe('S3StorageService configuration', () => {
  it('allows the API to start in development when storage is intentionally absent', async () => {
    const storage = new S3StorageService(fakeConfig({ NODE_ENV: 'development' }));
    expect(storage.isConfigured()).toBe(false);
    await expect(storage.checkConnection()).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('fails fast when only part of the storage credentials are configured', () => {
    expect(() => new S3StorageService(fakeConfig({
      NODE_ENV: 'development', S3_ENDPOINT: validStorageConfig.S3_ENDPOINT,
    }))).toThrow('S3 storage configuration is incomplete.');
  });

  it('requires storage configuration in production', () => {
    expect(() => new S3StorageService(fakeConfig({ NODE_ENV: 'production' })))
      .toThrow('S3 storage configuration is incomplete.');
  });

  it('does not allow S3_REQUIRED=false to bypass production storage requirements', () => {
    expect(() => new S3StorageService(fakeConfig({
      NODE_ENV: 'production', S3_REQUIRED: 'false',
    }))).toThrow('S3 storage configuration is incomplete.');
  });

  it('rejects placeholder credentials before production startup', () => {
    expect(() => new S3StorageService(fakeConfig({
      ...validStorageConfig,
      NODE_ENV: 'production',
      S3_REQUIRED: 'true',
      S3_ACCESS_KEY_ID: 'REPLACE_WITH_STORAGE_ACCESS_KEY_ID',
      S3_SECRET_ACCESS_KEY: 'REPLACE_WITH_STORAGE_SECRET_ACCESS_KEY',
    }))).toThrow('S3 credentials do not meet the minimum format requirements.');
  });

  it('rejects plaintext HTTP endpoints in production', () => {
    expect(() => new S3StorageService(fakeConfig({
      ...validStorageConfig,
      NODE_ENV: 'production',
      S3_ENDPOINT: 'http://s3.example.net',
      S3_REQUIRED: 'true',
    }))).toThrow('S3_ENDPOINT must use HTTPS in production.');
  });

  it('accepts complete S3-compatible configuration and does not require public URLs', () => {
    const storage = new S3StorageService(fakeConfig(validStorageConfig));
    expect(storage.isConfigured()).toBe(true);
    expect(storage.getUploadUrlTtlSeconds()).toBe(300);
    expect(storage.getDownloadUrlTtlSeconds()).toBe(120);
  });

  it('signs upload length, content type, and server-assigned metadata headers', async () => {
    const storage = new S3StorageService(fakeConfig(validStorageConfig));
    const url = await storage.createUploadUrl({
      key: 'staging/candidate_resume/user/file',
      contentType: 'application/pdf',
      contentLength: 123,
      metadata: { fileid: 'file', ownerid: 'user', purpose: 'candidate_resume' },
    });
    const signedHeaders = new URL(url).searchParams.get('X-Amz-SignedHeaders') ?? '';
    expect(signedHeaders.split(';')).toEqual(expect.arrayContaining([
      'content-length', 'content-type', 'x-amz-meta-fileid', 'x-amz-meta-ownerid', 'x-amz-meta-purpose',
    ]));
    expect(url).not.toContain('x-amz-sdk-checksum-algorithm');
    expect(signedHeaders).not.toContain('x-amz-checksum-');
    await storage.onModuleDestroy();
  });

  it('supports a stricter per-link expiry for sensitive administrative downloads', async () => {
    const storage = new S3StorageService(fakeConfig(validStorageConfig));
    const url = await storage.createDownloadUrl(
      'private/candidate_resume/user/file', 'resume.pdf', 'application/pdf', 60,
    );
    expect(new URL(url).searchParams.get('X-Amz-Expires')).toBe('60');
    await storage.onModuleDestroy();
  });

  it('passes scan cancellation signals to S3 object reads', async () => {
    const storage = new S3StorageService(fakeConfig(validStorageConfig));
    const client = (storage as unknown as {
      client: { send: (command: unknown, options?: unknown) => Promise<unknown> };
    }).client;
    const send = vi.spyOn(client, 'send').mockResolvedValue({ Body: undefined });
    const controller = new AbortController();

    await storage.getObject('private/candidate_resume/file-a', undefined, controller.signal);

    const request = send.mock.calls[0];
    expect(request?.[0]).toBeInstanceOf(GetObjectCommand);
    expect(request?.[1]).toMatchObject({ abortSignal: controller.signal });
    await storage.onModuleDestroy();
  });

  it('lists a bounded page only under an approved private prefix', async () => {
    const storage = new S3StorageService(fakeConfig(validStorageConfig));
    const client = (storage as unknown as {
      client: { send: (command: unknown) => Promise<unknown> };
    }).client;
    const send = vi.spyOn(client, 'send').mockResolvedValue({
      Contents: [
        { Key: 'private/candidate_resume/file-a', LastModified: new Date('2026-01-01T00:00:00.000Z'), Size: 100 },
        { LastModified: new Date('2026-01-01T00:00:00.000Z'), Size: 0 },
      ],
      IsTruncated: true,
      NextContinuationToken: 'next-page-token',
    });

    const result = await storage.listObjectsPage({
      prefix: 'private/',
      continuationToken: 'previous-page-token',
      maxKeys: 25,
    });

    expect(result).toEqual({
      objects: [{
        key: 'private/candidate_resume/file-a',
        lastModified: new Date('2026-01-01T00:00:00.000Z'),
        size: 100,
      }],
      isTruncated: true,
      nextContinuationToken: 'next-page-token',
    });
    expect(send).toHaveBeenCalledOnce();
    const listedCommand = send.mock.calls[0]?.[0];
    expect(listedCommand).toBeInstanceOf(ListObjectsV2Command);
    if (!(listedCommand instanceof ListObjectsV2Command)) {
      throw new Error('Expected S3 ListObjectsV2 command.');
    }
    expect(listedCommand.input).toMatchObject({
      Bucket: 'karban-private',
      Prefix: 'private/',
      ContinuationToken: 'previous-page-token',
      MaxKeys: 25,
    });
    await storage.onModuleDestroy();
  });

  it('rejects unbounded or invalid S3 listing page sizes', async () => {
    const storage = new S3StorageService(fakeConfig(validStorageConfig));
    await expect(storage.listObjectsPage({ prefix: 'staging/', maxKeys: 1001 }))
      .rejects.toThrow('S3 listing maxKeys must be an integer between 1 and 1000.');
    await storage.onModuleDestroy();
  });

  it('rejects truncated S3 pages without a continuation token', async () => {
    const storage = new S3StorageService(fakeConfig(validStorageConfig));
    const client = (storage as unknown as {
      client: { send: (command: unknown) => Promise<unknown> };
    }).client;
    vi.spyOn(client, 'send').mockResolvedValue({ Contents: [], IsTruncated: true });
    await expect(storage.listObjectsPage({ prefix: 'staging/' }))
      .rejects.toThrow('S3 returned a truncated listing without a continuation token.');
    await storage.onModuleDestroy();
  });

  it('rejects non-DNS-compatible bucket names', () => {
    expect(() => new S3StorageService(fakeConfig({
      ...validStorageConfig,
      S3_BUCKET: 'Karban_Private',
    }))).toThrow('S3_BUCKET has an invalid name.');
  });
});
