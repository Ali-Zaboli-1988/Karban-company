import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  type GetObjectCommandOutput,
} from '@aws-sdk/client-s3';
import { Injectable, OnModuleDestroy, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { NodeHttpHandler } from '@smithy/node-http-handler';

export type StorageObjectHead = {
  contentLength?: number;
  contentType?: string;
  metadata?: Record<string, string>;
  etag?: string;
};

export type StorageObjectSummary = {
  key: string;
  lastModified?: Date;
  size?: number;
};

export type StorageObjectPage = {
  objects: StorageObjectSummary[];
  nextContinuationToken?: string;
  isTruncated: boolean;
};

@Injectable()
export class S3StorageService implements OnModuleDestroy {
  private readonly client?: S3Client;
  private readonly bucket?: string;
  private readonly uploadUrlTtlSeconds: number;
  private readonly downloadUrlTtlSeconds: number;

  constructor(config: ConfigService) {
    const endpoint = config.get<string>('S3_ENDPOINT')?.trim();
    const region = config.get<string>('S3_REGION', 'auto').trim();
    const bucket = config.get<string>('S3_BUCKET')?.trim();
    const accessKeyId = config.get<string>('S3_ACCESS_KEY_ID')?.trim();
    const secretAccessKey = config.get<string>('S3_SECRET_ACCESS_KEY');
    const forcePathStyleValue = config.get<string>('S3_FORCE_PATH_STYLE', 'true');
    const production = config.get<string>('NODE_ENV') === 'production';
    const forcePathStyle = forcePathStyleValue === 'true';
    const required = production || config.get<string>('S3_REQUIRED', 'false') === 'true';

    this.uploadUrlTtlSeconds = this.readTtl(config.get<string>('S3_UPLOAD_URL_TTL_SECONDS', '300'), 300);
    this.downloadUrlTtlSeconds = this.readTtl(config.get<string>('S3_DOWNLOAD_URL_TTL_SECONDS', '120'), 120);

    const configured = [endpoint, bucket, accessKeyId, secretAccessKey].filter(Boolean).length;
    if (configured === 0 && !required) return;
    if (configured !== 4 || !endpoint || !bucket || !accessKeyId || !secretAccessKey) {
      throw new Error('S3 storage configuration is incomplete.');
    }
    if (!['true', 'false'].includes(forcePathStyleValue)) {
      throw new Error('S3_FORCE_PATH_STYLE must be true or false.');
    }

    let endpointUrl: URL;
    try {
      endpointUrl = new URL(endpoint);
    } catch {
      throw new Error('S3_ENDPOINT must be a valid absolute URL.');
    }
    if (!['http:', 'https:'].includes(endpointUrl.protocol) || endpointUrl.username || endpointUrl.password ||
        endpointUrl.search || endpointUrl.hash) {
      throw new Error('S3_ENDPOINT must use HTTP(S) and must not include credentials, query parameters, or fragments.');
    }
    if (config.get<string>('NODE_ENV') === 'production' && endpointUrl.protocol !== 'https:') {
      throw new Error('S3_ENDPOINT must use HTTPS in production.');
    }
    if (!region || !/^[a-zA-Z0-9-]+$/.test(region)) {
      throw new Error('S3_REGION contains invalid characters.');
    }
    if (!/^[a-z0-9](?:[a-z0-9.-]{1,61}[a-z0-9])$/.test(bucket)) {
      throw new Error('S3_BUCKET has an invalid name.');
    }
    if (accessKeyId.startsWith('REPLACE_WITH_') || secretAccessKey.startsWith('REPLACE_WITH_') ||
        !/^[A-Za-z0-9+/=_-]{12,256}$/.test(accessKeyId) || secretAccessKey.length < 16) {
      throw new Error('S3 credentials do not meet the minimum format requirements.');
    }

    this.bucket = bucket;
    this.client = new S3Client({
      region,
      endpoint: endpointUrl.origin + endpointUrl.pathname.replace(/\/$/, ''),
      forcePathStyle,
      requestChecksumCalculation: 'WHEN_REQUIRED',
      credentials: { accessKeyId, secretAccessKey },
      requestHandler: new NodeHttpHandler({ connectionTimeout: 3_000, requestTimeout: 5_000 }),
      maxAttempts: 2,
    });
  }

  isConfigured(): boolean {
    return Boolean(this.client && this.bucket);
  }

  getUploadUrlTtlSeconds(): number {
    return this.uploadUrlTtlSeconds;
  }

  getDownloadUrlTtlSeconds(): number {
    return this.downloadUrlTtlSeconds;
  }

  async checkConnection(): Promise<void> {
    const { client, bucket } = this.requireConfiguration();
    await client.send(new HeadBucketCommand({ Bucket: bucket }));
  }

  async createUploadUrl(input: {
    key: string;
    contentType: string;
    contentLength: number;
    metadata: Record<string, string>;
  }): Promise<string> {
    const { client, bucket } = this.requireConfiguration();
    return getSignedUrl(client, new PutObjectCommand({
      Bucket: bucket,
      Key: input.key,
      ContentType: input.contentType,
      ContentLength: input.contentLength,
      Metadata: input.metadata,
    }), {
      expiresIn: this.uploadUrlTtlSeconds,
      signableHeaders: new Set(['content-type']),
      unhoistableHeaders: new Set([
        'x-amz-meta-fileid',
        'x-amz-meta-ownerid',
        'x-amz-meta-purpose',
      ]),
    });
  }

  async headObject(key: string): Promise<StorageObjectHead> {
    const { client, bucket } = this.requireConfiguration();
    const result = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return {
      contentLength: result.ContentLength,
      contentType: result.ContentType,
      metadata: result.Metadata,
      etag: result.ETag,
    };
  }

  async getObject(key: string, range?: string, abortSignal?: AbortSignal): Promise<GetObjectCommandOutput> {
    const { client, bucket } = this.requireConfiguration();
    return client.send(
      new GetObjectCommand({ Bucket: bucket, Key: key, ...(range ? { Range: range } : {}) }),
      abortSignal ? { abortSignal } : undefined,
    );
  }

  async copyToPrivate(input: {
    sourceKey: string;
    destinationKey: string;
    sourceEtag: string;
    contentType: string;
    metadata: Record<string, string>;
  }): Promise<void> {
    const { client, bucket } = this.requireConfiguration();
    const encodedSource = input.sourceKey.split('/').map(encodeURIComponent).join('/');
    await client.send(new CopyObjectCommand({
      Bucket: bucket,
      Key: input.destinationKey,
      CopySource: `${bucket}/${encodedSource}`,
      CopySourceIfMatch: input.sourceEtag,
      MetadataDirective: 'REPLACE',
      ContentType: input.contentType,
      Metadata: input.metadata,
    }));
  }

  async createDownloadUrl(key: string, filename: string, contentType: string, expiresInSeconds = this.downloadUrlTtlSeconds): Promise<string> {
    const { client, bucket } = this.requireConfiguration();
    const safeAsciiName = filename.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'download';
    const encodedName = encodeURIComponent(filename).replace(/['()*]/g, (char) => '%' + char.charCodeAt(0).toString(16).toUpperCase());
    return getSignedUrl(client, new GetObjectCommand({
      Bucket: bucket,
      Key: key,
      ResponseContentType: contentType,
      ResponseContentDisposition: `attachment; filename="${safeAsciiName}"; filename*=UTF-8''${encodedName}`,
      ResponseCacheControl: 'private, no-store, max-age=0',
    }), { expiresIn: expiresInSeconds });
  }

  async listObjectsPage(input: {
    prefix: 'staging/' | 'private/';
    continuationToken?: string;
    maxKeys?: number;
  }): Promise<StorageObjectPage> {
    const { client, bucket } = this.requireConfiguration();
    const maxKeys = input.maxKeys ?? 100;
    if (!Number.isInteger(maxKeys) || maxKeys < 1 || maxKeys > 1000) {
      throw new Error('S3 listing maxKeys must be an integer between 1 and 1000.');
    }

    const result = await client.send(new ListObjectsV2Command({
      Bucket: bucket,
      Prefix: input.prefix,
      ContinuationToken: input.continuationToken,
      MaxKeys: maxKeys,
    }));

    const objects = (result.Contents ?? []).flatMap((item) =>
      item.Key ? [{ key: item.Key, lastModified: item.LastModified, size: item.Size }] : [],
    );

    if (result.IsTruncated && !result.NextContinuationToken) {
      throw new Error('S3 returned a truncated listing without a continuation token.');
    }

    return {
      objects,
      isTruncated: result.IsTruncated ?? false,
      ...(result.IsTruncated && result.NextContinuationToken
        ? { nextContinuationToken: result.NextContinuationToken }
        : {}),
    };
  }

  async deleteObject(key: string): Promise<void> {
    const { client, bucket } = this.requireConfiguration();
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  }

  async onModuleDestroy(): Promise<void> {
    this.client?.destroy();
  }

  private requireConfiguration(): { client: S3Client; bucket: string } {
    if (!this.client || !this.bucket) {
      throw new ServiceUnavailableException('فضای ذخیره‌سازی خصوصی هنوز پیکربندی نشده است.');
    }
    return { client: this.client, bucket: this.bucket };
  }

  private readTtl(value: string, fallback: number): number {
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed < 30 || parsed > 900) {
      return fallback;
    }
    return parsed;
  }
}
