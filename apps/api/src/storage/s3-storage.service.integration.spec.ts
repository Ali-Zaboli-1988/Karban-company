import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import { S3StorageService } from './s3-storage.service.js';

const listedKey =
  'staging/candidate_resume/11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222';
const lastModified = '2026-12-20T10:00:00.000Z';

describe('S3StorageService HTTP protocol integration', () => {
  let server: Server;
  let endpoint: string;
  const requests: Array<{
    method: string;
    url: string;
    authorization?: string;
    amzDate?: string;
    headers: Record<string, string | string[] | undefined>;
  }> = [];

  beforeAll(async () => {
    server = createServer((request, response) => {
      requests.push({
        method: request.method ?? '',
        url: request.url ?? '',
        authorization: request.headers.authorization,
        amzDate: request.headers['x-amz-date'],
        headers: request.headers as Record<
          string,
          string | string[] | undefined
        >,
      });

      if (
        request.method === 'GET' &&
        request.url?.startsWith('/karban-test/?')
      ) {
        response.writeHead(200, { 'content-type': 'application/xml' });
        response.end(
          '<?xml version="1.0" encoding="UTF-8"?>' +
            '<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">' +
            '<Name>karban-test</Name><Prefix>staging/</Prefix><KeyCount>1</KeyCount>' +
            '<MaxKeys>100</MaxKeys><IsTruncated>false</IsTruncated><Contents>' +
            `<Key>${listedKey}</Key><LastModified>${lastModified}</LastModified>` +
            '<ETag>&quot;test-etag&quot;</ETag><Size>42</Size><StorageClass>STANDARD</StorageClass>' +
            '</Contents></ListBucketResult>',
        );
        return;
      }

      if (
        request.method === 'HEAD' &&
        new URL(request.url ?? '/', 'http://127.0.0.1').pathname ===
          `/karban-test/${listedKey}`
      ) {
        response.writeHead(200, {
          'content-length': '42',
          'content-type': 'application/pdf',
          etag: '"test-etag"',
          'x-amz-meta-fileid': '22222222-2222-4222-8222-222222222222',
          'x-amz-meta-ownerid': '11111111-1111-4111-8111-111111111111',
          'x-amz-meta-purpose': 'candidate_resume',
        });
        response.end();
        return;
      }

      if (
        request.method === 'PUT' &&
        new URL(request.url ?? '/', 'http://127.0.0.1').pathname ===
          '/karban-test/private/candidate_resume/11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222'
      ) {
        response.writeHead(200, { 'content-type': 'application/xml' });
        response.end(
          '<CopyObjectResult><ETag>&quot;copied-etag&quot;</ETag></CopyObjectResult>',
        );
        return;
      }

      if (
        request.method === 'DELETE' &&
        new URL(request.url ?? '/', 'http://127.0.0.1').pathname ===
          `/karban-test/${listedKey}`
      ) {
        response.writeHead(204);
        response.end();
        return;
      }

      response.writeHead(404, { 'content-type': 'application/xml' });
      response.end(
        `<Error><Code>NoSuchKey</Code><Message>${request.method} ${request.url}</Message></Error>`,
      );
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        if (!address || typeof address === 'string') {
          reject(
            new Error(
              'Could not determine local S3 protocol test server port.',
            ),
          );
          return;
        }
        endpoint = `http://127.0.0.1:${address.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  });

  it('sends signed listing, metadata, conditional copy, and delete requests through the AWS SDK', async () => {
    const values: Record<string, string> = {
      NODE_ENV: 'development',
      S3_ENDPOINT: endpoint,
      S3_REGION: 'us-east-1',
      S3_BUCKET: 'karban-test',
      S3_ACCESS_KEY_ID: 'TESTACCESSKEY123456',
      S3_SECRET_ACCESS_KEY: 'test-secret-access-key-with-at-least-16-chars',
      S3_FORCE_PATH_STYLE: 'true',
    };
    const config = {
      get: (key: string, fallback?: string) => values[key] ?? fallback,
    } as ConfigService;
    const storage = new S3StorageService(config);

    try {
      expect(storage.isConfigured()).toBe(true);
      const page = await storage.listObjectsPage({
        prefix: 'staging/',
        maxKeys: 100,
      });
      expect(page).toEqual({
        objects: [
          { key: listedKey, lastModified: new Date(lastModified), size: 42 },
        ],
        isTruncated: false,
      });

      const head = await storage.headObject(listedKey);
      expect(head).toEqual({
        contentLength: 42,
        contentType: 'application/pdf',
        metadata: {
          fileid: '22222222-2222-4222-8222-222222222222',
          ownerid: '11111111-1111-4111-8111-111111111111',
          purpose: 'candidate_resume',
        },
        etag: '"test-etag"',
      });

      await storage.copyToPrivate({
        sourceKey: listedKey,
        destinationKey:
          'private/candidate_resume/11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222',
        sourceEtag: '"test-etag"',
        contentType: 'application/pdf',
        metadata: {
          fileid: '22222222-2222-4222-8222-222222222222',
          ownerid: '11111111-1111-4111-8111-111111111111',
          purpose: 'candidate_resume',
        },
      });
      await storage.deleteObject(listedKey);

      expect(requests).toHaveLength(4);
      expect(requests[0]).toMatchObject({ method: 'GET' });
      expect(requests[0]?.url).toContain('list-type=2');
      expect(requests[0]?.url).toContain('prefix=staging%2F');
      expect(requests[1]?.method).toBe('HEAD');
      expect(requests[1]?.url).toContain(`/karban-test/${listedKey}`);
      expect(requests[2]?.method).toBe('PUT');
      expect(requests[2]?.headers['x-amz-copy-source']).toBe(
        `karban-test/${listedKey}`,
      );
      expect(requests[2]?.headers['x-amz-copy-source-if-match']).toBe(
        '"test-etag"',
      );
      expect(requests[2]?.headers['x-amz-metadata-directive']).toBe('REPLACE');
      expect(requests[2]?.headers['x-amz-meta-fileid']).toBe(
        '22222222-2222-4222-8222-222222222222',
      );
      expect(requests[3]?.method).toBe('DELETE');
      expect(requests[3]?.url).toContain(`/karban-test/${listedKey}`);
      for (const request of requests) {
        expect(request.authorization).toMatch(
          /^AWS4-HMAC-SHA256 Credential=TESTACCESSKEY123456\//,
        );
        expect(request.amzDate).toMatch(/^\d{8}T\d{6}Z$/);
      }
    } finally {
      await storage.onModuleDestroy();
    }
  });
});
