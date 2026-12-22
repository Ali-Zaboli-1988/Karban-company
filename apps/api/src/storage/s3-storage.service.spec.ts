import { describe, expect, it } from 'vitest';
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
    await storage.onModuleDestroy();
  });

  it('rejects non-DNS-compatible bucket names', () => {
    expect(() => new S3StorageService(fakeConfig({
      ...validStorageConfig,
      S3_BUCKET: 'Karban_Private',
    }))).toThrow('S3_BUCKET has an invalid name.');
  });
});
