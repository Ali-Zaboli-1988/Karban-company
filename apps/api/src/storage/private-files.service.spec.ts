import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { KarbanDatabase } from '../database/database.module.js';
import { auditLogs, candidateProfiles, privateFiles } from '../database/schema.js';
import type { FileScanner } from './file-scanner.js';
import { PrivateFilesService } from './private-files.service.js';
import { S3StorageService } from './s3-storage.service.js';

type InsertCall = { table: unknown; values: unknown };

function database(selectResults: unknown[][] = [], updateResults: unknown[][] = []) {
  const insertCalls: InsertCall[] = [];
  const deleteCalls: unknown[] = [];
  const updateCalls: Array<{ table: unknown; values: unknown }> = [];
  const db = {
    select: vi.fn(() => ({
      from: vi.fn((_table: unknown) => ({
        where: vi.fn(() => ({
          limit: vi.fn(async () => selectResults.shift() ?? []),
        })),
      })),
    })),
    insert: vi.fn((table: unknown) => ({
      values: vi.fn(async (values: unknown) => {
        insertCalls.push({ table, values });
      }),
    })),
    update: vi.fn((table: unknown) => ({
      set: vi.fn((values: unknown) => ({
        where: vi.fn(() => {
          updateCalls.push({ table, values });
          return Object.assign(Promise.resolve(undefined), {
            returning: vi.fn(async () => updateResults.shift() ?? []),
          });
        }),
      })),
    })),
    delete: vi.fn((table: unknown) => ({
      where: vi.fn(async () => {
        deleteCalls.push(table);
      }),
    })),
  };
  return {
    db: db as unknown as KarbanDatabase,
    insertCalls,
    deleteCalls,
    updateCalls,
  };
}

function transactionalDatabase(selectResults: unknown[][]) {
  const insertCalls: unknown[] = [];
  const tx = {
    select: vi.fn(() => {
      const query = {
        for: vi.fn(() => query),
        limit: vi.fn(async () => selectResults.shift() ?? []),
      };
      return { from: vi.fn(() => ({ where: vi.fn(() => query) })) };
    }),
    insert: vi.fn(() => ({
      values: vi.fn(async (values: unknown) => { insertCalls.push(values); }),
    })),
  };
  const db = {
    transaction: vi.fn(async (callback: (value: unknown) => Promise<unknown>) => callback(tx)),
  } as unknown as KarbanDatabase;
  return { db, tx, insertCalls };
}


function employerDownloadHarness(rows: unknown[][]) {
  const lockModes: string[] = [];
  const insertCalls: Array<{ table: unknown; values: unknown }> = [];
  const query = {
    from: vi.fn(),
    innerJoin: vi.fn(),
    where: vi.fn(),
    for: vi.fn(),
    limit: vi.fn(),
  };
  query.from.mockReturnValue(query);
  query.innerJoin.mockReturnValue(query);
  query.where.mockReturnValue(query);
  query.for.mockImplementation((mode: string) => {
    lockModes.push(mode);
    return query;
  });
  query.limit.mockImplementation(async () => rows.shift() ?? []);
  const tx = {
    select: vi.fn(() => query),
    insert: vi.fn((table: unknown) => ({
      values: vi.fn(async (values: unknown) => { insertCalls.push({ table, values }); }),
    })),
  };
  const transaction = vi.fn(async (callback: (value: unknown) => Promise<unknown>) => callback(tx));
  return {
    db: { transaction } as unknown as KarbanDatabase,
    transaction,
    tx,
    query,
    lockModes,
    insertCalls,
  };
}

function dependencies(overrides: {
  storage?: Partial<S3StorageService>;
  scanner?: Partial<FileScanner>;
} = {}) {
  const storageMock = {
    isConfigured: vi.fn(() => true),
    checkConnection: vi.fn(async () => undefined),
    getUploadUrlTtlSeconds: vi.fn(() => 300),
    createUploadUrl: vi.fn(async () => 'https://storage.example/signed-put'),
    headObject: vi.fn(async () => ({
      contentLength: 1024,
      contentType: 'application/pdf',
      metadata: { fileid: 'file-1', ownerid: 'candidate-1', purpose: 'candidate_resume' },
      etag: '"etag-1"',
    })),
    getObject: vi.fn(async () => ({
      Body: { transformToByteArray: async () => Buffer.from('%PDD-1.7 invalid signature') },
    })),
    copyToPrivate: vi.fn(async () => undefined),
    deleteObject: vi.fn(async () => undefined),
    getDownloadUrlTtlSeconds: vi.fn(() => 120),
    createDownloadUrl: vi.fn(async () => 'https://storage.example/signed-get'),
    ...overrides.storage,
  };
  const scannerMock = {
    isConfigured: vi.fn(() => true),
    checkConnection: vi.fn(async () => undefined),
    scan: vi.fn(),
    ...overrides.scanner,
  };
  return {
    storage: storageMock as unknown as S3StorageService,
    scanner: scannerMock as unknown as FileScanner,
    storageMock,
    scannerMock,
  };
}

describe('PrivateFilesService upload intents', () => {
  it('creates a private resume upload intent only after profile and infrastructure checks', async () => {
    const db = database([[{ userId: 'candidate-1' }]]);
    const { storage, scanner, storageMock, scannerMock } = dependencies();
    const service = new PrivateFilesService(db.db, storage, scanner);

    const result = await service.createCandidateResumeUpload('candidate-1', {
      filename: 'resume.pdf',
      contentType: 'application/pdf',
      sizeBytes: 1024,
    });

    expect(result).toMatchObject({
      uploadUrl: 'https://storage.example/signed-put',
      method: 'PUT',
      headers: {
        'Content-Type': 'application/pdf',
        'x-amz-meta-ownerid': 'candidate-1',
        'x-amz-meta-purpose': 'candidate_resume',
      },
    });
    expect(result.id).toMatch(/^[0-9a-f-]{36}$/i);
    expect(result.expiresAt.getTime()).toBeGreaterThan(Date.now());
    expect(storageMock.checkConnection).toHaveBeenCalledOnce();
    expect(scannerMock.checkConnection).toHaveBeenCalledOnce();
    expect(db.insertCalls).toHaveLength(1);
    expect(db.insertCalls[0]?.table).toBe(privateFiles);
    expect(db.insertCalls[0]?.values).toMatchObject({
      id: result.id,
      ownerUserId: 'candidate-1',
      companyId: null,
      purpose: 'candidate_resume',
      stagingObjectKey: `staging/candidate_resume/candidate-1/${result.id}`,
      status: 'upload_pending',
      scanStatus: 'pending',
      contentType: 'application/pdf',
      sizeBytes: 1024,
    });
    expect(storageMock.createUploadUrl).toHaveBeenCalledWith(expect.objectContaining({
      key: `staging/candidate_resume/candidate-1/${result.id}`,
      contentType: 'application/pdf',
      contentLength: 1024,
      metadata: { fileid: result.id, ownerid: 'candidate-1', purpose: 'candidate_resume' },
    }));
  });

  it('does not reveal or create an upload for an account without a candidate profile', async () => {
    const db = database([[]]);
    const { storage, scanner, storageMock, scannerMock } = dependencies();
    const service = new PrivateFilesService(db.db, storage, scanner);

    await expect(service.createCandidateResumeUpload('candidate-1', {
      filename: 'resume.pdf',
      contentType: 'application/pdf',
      sizeBytes: 1024,
    })).rejects.toBeInstanceOf(NotFoundException);

    expect(storageMock.checkConnection).not.toHaveBeenCalled();
    expect(scannerMock.checkConnection).not.toHaveBeenCalled();
    expect(db.insertCalls).toHaveLength(0);
  });

  it('rejects disallowed extensions and sizes before creating a file record', async () => {
    const db = database([[{ userId: 'candidate-1' }], [{ userId: 'candidate-1' }]]);
    const { storage, scanner } = dependencies();
    const service = new PrivateFilesService(db.db, storage, scanner);

    await expect(service.createCandidateResumeUpload('candidate-1', {
      filename: 'resume.exe',
      contentType: 'application/pdf',
      sizeBytes: 1024,
    })).rejects.toBeInstanceOf(BadRequestException);

    await expect(service.createCandidateResumeUpload('candidate-1', {
      filename: 'resume.pdf',
      contentType: 'application/pdf',
      sizeBytes: 10 * 1024 * 1024 + 1,
    })).rejects.toBeInstanceOf(BadRequestException);

    expect(db.insertCalls).toHaveLength(0);
  });

  it('fails closed and creates no intent when storage health checks fail', async () => {
    const db = database([[{ userId: 'candidate-1' }]]);
    const { storage, scanner, scannerMock } = dependencies({
      storage: { checkConnection: vi.fn(async () => { throw new Error('S3 unavailable'); }) },
    });
    const service = new PrivateFilesService(db.db, storage, scanner);

    await expect(service.createCandidateResumeUpload('candidate-1', {
      filename: 'resume.pdf',
      contentType: 'application/pdf',
      sizeBytes: 1024,
    })).rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(scannerMock.checkConnection).not.toHaveBeenCalled();
    expect(db.insertCalls).toHaveLength(0);
  });

  it('rejects a PDF whose actual file signature does not match its declared type', async () => {
    const db = database([[
      {
        id: 'file-1',
        ownerUserId: 'candidate-1',
        companyId: null,
        purpose: 'candidate_resume',
        stagingObjectKey: 'staging/candidate_resume/candidate-1/file-1',
        objectKey: null,
        originalFilename: 'resume.pdf',
        contentType: 'application/pdf',
        sizeBytes: 1024,
        status: 'upload_pending',
        scanStatus: 'pending',
        uploadExpiresAt: new Date(Date.now() + 60_000),
      },
    ], [{ status: 'upload_pending' }]], [[{ id: 'file-1' }]]);
    const { storage, scanner, storageMock, scannerMock } = dependencies();
    const service = new PrivateFilesService(db.db, storage, scanner);

    await expect(service.completeCandidateResumeUpload('candidate-1', 'file-1'))
      .rejects.toBeInstanceOf(BadRequestException);

    expect(storageMock.headObject).toHaveBeenCalledWith('staging/candidate_resume/candidate-1/file-1');
    expect(storageMock.getObject).toHaveBeenCalledWith(
      'staging/candidate_resume/candidate-1/file-1',
      'bytes=0-15',
    );
    expect(storageMock.copyToPrivate).not.toHaveBeenCalled();
    expect(storageMock.deleteObject).toHaveBeenCalledTimes(2);
    expect(storageMock.deleteObject).toHaveBeenNthCalledWith(
      1,
      'staging/candidate_resume/candidate-1/file-1',
    );
    expect(storageMock.deleteObject).toHaveBeenNthCalledWith(
      2,
      'private/candidate_resume/candidate-1/file-1',
    );
    expect(db.updateCalls).toEqual(expect.arrayContaining([
      expect.objectContaining({
        table: privateFiles,
        values: expect.objectContaining({ status: 'rejected', scanStatus: 'failed' }),
      }),
    ]));
    expect(scannerMock.scan).not.toHaveBeenCalled();
  });

  it('rejects and deletes a file when ClamAV reports malware', async () => {
    const file = {
      id: 'file-1',
      ownerUserId: 'candidate-1',
      companyId: null,
      purpose: 'candidate_resume',
      stagingObjectKey: 'staging/candidate_resume/candidate-1/file-1',
      objectKey: null,
      originalFilename: 'resume.pdf',
      contentType: 'application/pdf',
      sizeBytes: 1024,
      status: 'upload_pending',
      scanStatus: 'pending',
      uploadExpiresAt: new Date(Date.now() + 60_000),
    };
    const db = database([[file]], [[{ id: 'file-1' }], [{ id: 'file-1' }]]);
    const storageMockBody = {
      transformToByteArray: async () => Buffer.from('%PDF-1.7'),
    };
    const objectBody = (async function* () {
      yield Buffer.alloc(1024, 0x20);
    })();
    const { storage, scanner, storageMock, scannerMock } = dependencies({
      storage: {
        getObject: vi.fn(async (_key: string, range?: string) => ({
          Body: range ? storageMockBody : objectBody,
        })),
      },
      scanner: {
        scan: vi.fn(async (source: (signal: AbortSignal) => Promise<AsyncIterable<Uint8Array>>) => {
          await source(new AbortController().signal);
          return {
            clean: false,
            infected: true,
            bytesScanned: 1024,
            sha256: 'b'.repeat(64),
            signature: 'Known-Test-Malware',
          };
        }),
      },
    });
    const service = new PrivateFilesService(db.db, storage, scanner);

    await expect(service.completeCandidateResumeUpload('candidate-1', 'file-1'))
      .rejects.toBeInstanceOf(BadRequestException);

    expect(scannerMock.scan).toHaveBeenCalledOnce();
    expect(db.updateCalls).toEqual(expect.arrayContaining([
      expect.objectContaining({
        table: privateFiles,
        values: expect.objectContaining({
          status: 'rejected',
          scanStatus: 'infected',
        }),
      }),
    ]));
    expect(db.updateCalls).not.toEqual(expect.arrayContaining([
      expect.objectContaining({
        table: candidateProfiles,
        values: expect.objectContaining({ resumeObjectKey: expect.any(String) }),
      }),
    ]));
    expect(storageMock.copyToPrivate).toHaveBeenCalledOnce();
    expect(storageMock.deleteObject).toHaveBeenCalledTimes(2);
    expect(storageMock.deleteObject).toHaveBeenCalledWith('private/candidate_resume/candidate-1/file-1');
  });

  it('rolls back the pending metadata if presigned PUT creation fails', async () => {
    const db = database([[{ userId: 'candidate-1' }]]);
    const { storage, scanner } = dependencies({
      storage: { createUploadUrl: vi.fn(async () => { throw new Error('presigner failed'); }) },
    });
    const service = new PrivateFilesService(db.db, storage, scanner);

    await expect(service.createCandidateResumeUpload('candidate-1', {
      filename: 'resume.pdf',
      contentType: 'application/pdf',
      sizeBytes: 1024,
    })).rejects.toThrow('presigner failed');

    expect(db.insertCalls).toHaveLength(1);
    expect(db.deleteCalls).toEqual([privateFiles]);
  });
});

describe('PrivateFilesService clean resume promotion', () => {
  it('promotes, scans, and activates a resume only after a clean scan result', async () => {
    const payload = Buffer.alloc(1024, 0x20);
    Buffer.from('%PDF-1.7').copy(payload, 0);
    const selectResults: unknown[][] = [
      [{
        id: 'file-1',
        ownerUserId: 'candidate-1',
        companyId: null,
        purpose: 'candidate_resume',
        stagingObjectKey: 'staging/candidate_resume/candidate-1/file-1',
        objectKey: null,
        originalFilename: 'resume.pdf',
        contentType: 'application/pdf',
        sizeBytes: payload.length,
        status: 'upload_pending',
        scanStatus: 'pending',
        uploadExpiresAt: new Date(Date.now() + 60_000),
      }],
      [{ resumeObjectKey: null }],
    ];
    const outerUpdateResults: unknown[][] = [[{ id: 'file-1' }], [{ id: 'file-1' }]];
    const transactionUpdateResults: unknown[][] = [[{ id: 'file-1' }]];
    const updateCalls: Array<{ table: unknown; values: unknown; scope: string }> = [];
    const makeUpdate = (table: unknown, results: unknown[][], scope: string) => ({
      set: vi.fn((values: unknown) => ({
        where: vi.fn(() => {
          updateCalls.push({ table, values, scope });
          return Object.assign(Promise.resolve(undefined), {
            returning: vi.fn(async () => results.shift() ?? []),
          });
        }),
      })),
    });
    const tx = {
      select: vi.fn(() => ({
        from: vi.fn((_table: unknown) => ({
          where: vi.fn(() => ({
            for: vi.fn(() => ({
              limit: vi.fn(async () => selectResults.shift() ?? []),
            })),
          })),
        })),
      })),
      update: vi.fn((table: unknown) => makeUpdate(table, transactionUpdateResults, 'transaction')),
    };
    const transaction = vi.fn(async (callback: (value: unknown) => Promise<unknown>) => callback(tx));
    const db = {
      select: vi.fn(() => ({
        from: vi.fn((_table: unknown) => ({
          where: vi.fn(() => ({
            limit: vi.fn(async () => selectResults.shift() ?? []),
          })),
        })),
      })),
      update: vi.fn((table: unknown) => makeUpdate(table, outerUpdateResults, 'outer')),
      transaction,
    } as unknown as KarbanDatabase;

    const getObject = vi.fn(async (_key: string, range?: string) => {
      if (range) {
        return { Body: { transformToByteArray: async () => payload.subarray(0, 16) } };
      }
      return {
        Body: (async function* () {
          yield payload.subarray(0, 256);
          yield payload.subarray(256, 768);
          yield payload.subarray(768);
        })(),
      };
    });
    const deleteObject = vi.fn(async () => undefined);
    const storage = {
      isConfigured: vi.fn(() => true),
      checkConnection: vi.fn(async () => undefined),
      headObject: vi.fn(async () => ({
        contentLength: payload.length,
        contentType: 'application/pdf',
        metadata: { fileid: 'file-1', ownerid: 'candidate-1', purpose: 'candidate_resume' },
        etag: '"etag-1"',
      })),
      getObject,
      copyToPrivate: vi.fn(async () => undefined),
      deleteObject,
    } as unknown as S3StorageService & {
      getObject: ReturnType<typeof vi.fn>;
      copyToPrivate: ReturnType<typeof vi.fn>;
      deleteObject: ReturnType<typeof vi.fn>;
    };
    const scan = vi.fn(async (source: (signal: AbortSignal) => Promise<AsyncIterable<Uint8Array>>) => {
      const stream = await source(new AbortController().signal);
      let bytesScanned = 0;
      for await (const chunk of stream) bytesScanned += chunk.byteLength;
      return {
        clean: true,
        infected: false,
        bytesScanned,
        sha256: 'a'.repeat(64),
        signature: null,
      };
    });
    const scanner = {
      isConfigured: vi.fn(() => true),
      checkConnection: vi.fn(async () => undefined),
      scan,
    } as unknown as FileScanner;
    const service = new PrivateFilesService(db, storage, scanner);

    const result = await service.completeCandidateResumeUpload('candidate-1', 'file-1');

    expect(result).toMatchObject({
      id: 'file-1',
      status: 'approved',
      scanStatus: 'clean',
    });
    expect(storage.copyToPrivate).toHaveBeenCalledWith(expect.objectContaining({
      sourceKey: 'staging/candidate_resume/candidate-1/file-1',
      destinationKey: 'private/candidate_resume/candidate-1/file-1',
      sourceEtag: '"etag-1"',
      contentType: 'application/pdf',
    }));
    expect(getObject).toHaveBeenNthCalledWith(
      1,
      'staging/candidate_resume/candidate-1/file-1',
      'bytes=0-15',
    );
    expect(getObject).toHaveBeenNthCalledWith(
      2,
      'private/candidate_resume/candidate-1/file-1',
      undefined,
      expect.any(AbortSignal),
    );
    expect(scan).toHaveBeenCalledOnce();
    expect(updateCalls).toEqual(expect.arrayContaining([
      expect.objectContaining({
        table: privateFiles,
        scope: 'outer',
        values: expect.objectContaining({
          objectKey: 'private/candidate_resume/candidate-1/file-1',
          status: 'quarantined',
          scanStatus: 'scanning',
        }),
      }),
      expect.objectContaining({
        table: privateFiles,
        scope: 'transaction',
        values: expect.objectContaining({
          status: 'approved',
          scanStatus: 'clean',
          sha256: 'a'.repeat(64),
        }),
      }),
      expect.objectContaining({
        table: candidateProfiles,
        scope: 'transaction',
        values: expect.objectContaining({
          resumeObjectKey: 'private/candidate_resume/candidate-1/file-1',
        }),
      }),
    ]));
    expect(transaction).toHaveBeenCalledOnce();
    expect(deleteObject).toHaveBeenCalledOnce();
    expect(deleteObject).toHaveBeenCalledWith('staging/candidate_resume/candidate-1/file-1');
  });
});

describe('PrivateFilesService upload completion state', () => {
  it('returns the existing result for an already-clean approved resume without rescanning', async () => {
    const db = database([[
      {
        id: 'file-1',
        ownerUserId: 'candidate-1',
        purpose: 'candidate_resume',
        status: 'approved',
        scanStatus: 'clean',
        objectKey: 'private/candidate_resume/candidate-1/current',
      },
    ]]);
    const { storage, scanner, storageMock, scannerMock } = dependencies();
    const service = new PrivateFilesService(db.db, storage, scanner);

    await expect(service.completeCandidateResumeUpload('candidate-1', 'file-1'))
      .resolves.toEqual({ id: 'file-1', status: 'approved', scanStatus: 'clean' });

    expect(storageMock.checkConnection).not.toHaveBeenCalled();
    expect(scannerMock.checkConnection).not.toHaveBeenCalled();
    expect(scannerMock.scan).not.toHaveBeenCalled();
  });

  it('does not allow a rejected or deleted upload to be completed again', async () => {
    for (const status of ['rejected', 'deleted'] as const) {
      const db = database([[
        {
          id: `file-${status}`,
          ownerUserId: 'candidate-1',
          purpose: 'candidate_resume',
          status,
          scanStatus: status === 'rejected' ? 'infected' : 'failed',
          objectKey: null,
        },
      ]]);
      const { storage, scanner, storageMock, scannerMock } = dependencies();
      const service = new PrivateFilesService(db.db, storage, scanner);

      await expect(service.completeCandidateResumeUpload('candidate-1', `file-${status}`))
        .rejects.toBeInstanceOf(ConflictException);

      expect(storageMock.checkConnection).not.toHaveBeenCalled();
      expect(scannerMock.scan).not.toHaveBeenCalled();
    }
  });

  it('returns not found for an upload owned by a different account', async () => {
    const db = database([[]]);
    const { storage, scanner, storageMock, scannerMock } = dependencies();
    const service = new PrivateFilesService(db.db, storage, scanner);

    await expect(service.completeCandidateResumeUpload('candidate-2', 'file-1'))
      .rejects.toBeInstanceOf(NotFoundException);

    expect(storageMock.checkConnection).not.toHaveBeenCalled();
    expect(scannerMock.scan).not.toHaveBeenCalled();
  });
});

describe('PrivateFilesService resume download authorization', () => {
  it('refuses a file record that does not match the active resume object key', async () => {
    const db = database([
      [{ objectKey: 'private/candidate_resume/candidate-1/current' }],
      [{
        id: 'file-1',
        ownerUserId: 'candidate-1',
        purpose: 'candidate_resume',
        objectKey: 'private/candidate_resume/candidate-1/old',
        originalFilename: 'resume.pdf',
        contentType: 'application/pdf',
      }],
    ]);
    const { storage, scanner, storageMock } = dependencies();
    const service = new PrivateFilesService(db.db, storage, scanner);

    await expect(service.createCandidateResumeDownload('candidate-1', 'file-1'))
      .rejects.toBeInstanceOf(NotFoundException);

    expect(storageMock.createDownloadUrl).not.toHaveBeenCalled();
    expect(db.insertCalls).toHaveLength(0);
  });

  it('issues a short-lived download URL and audit record only for the active resume', async () => {
    const db = database([
      [{ objectKey: 'private/candidate_resume/candidate-1/current' }],
      [{
        id: 'file-1',
        objectKey: 'private/candidate_resume/candidate-1/current',
        originalFilename: 'resume.pdf',
        contentType: 'application/pdf',
      }],
    ]);
    const { storage, scanner, storageMock } = dependencies();
    const service = new PrivateFilesService(db.db, storage, scanner);

    await expect(service.createCandidateResumeDownload('candidate-1', 'file-1'))
      .resolves.toEqual({
        url: 'https://storage.example/signed-get',
        expiresInSeconds: 120,
      });

    expect(storageMock.createDownloadUrl).toHaveBeenCalledWith(
      'private/candidate_resume/candidate-1/current',
      'resume.pdf',
      'application/pdf',
    );
    expect(db.insertCalls).toHaveLength(1);
    expect(db.insertCalls[0]?.table).toBe(auditLogs);
    expect(db.insertCalls[0]?.values).toMatchObject({
      actorUserId: 'candidate-1',
      action: 'private_file.download_url_issued',
      entityType: 'private_file',
      entityId: 'file-1',
      metadata: {
        purpose: 'candidate_resume',
        audience: 'owner',
        expiresInSeconds: 120,
      },
    });
  });
});


describe('PrivateFilesService admin resume case access', () => {
  const activeProfile = { objectKey: 'private/candidate_resume/candidate-1/current' };
  const activeFile = {
    id: 'file-1',
    objectKey: activeProfile.objectKey,
    originalFilename: 'resume.pdf',
    contentType: 'application/pdf',
  };

  it('allows a documented access for an open profile report and caps the URL lifetime at 120 seconds', async () => {
    const db = transactionalDatabase([[
      { id: 'report-1', targetType: 'profile', targetId: 'candidate-1', status: 'open' },
    ], [activeProfile], [activeFile]]);
    const { storage, scanner, storageMock } = dependencies({
      storage: { getDownloadUrlTtlSeconds: vi.fn(() => 600) },
    });
    const service = new PrivateFilesService(db.db, storage, scanner);

    await expect(service.createAdminCandidateResumeDownload(
      'admin-1', 'report-1', 'بررسی گزارش محتوای پروفایل', '203.0.113.10',
    )).resolves.toEqual({ url: 'https://storage.example/signed-get', expiresInSeconds: 120 });

    expect(storageMock.createDownloadUrl).toHaveBeenCalledWith(
      activeFile.objectKey, 'resume.pdf', 'application/pdf', 120,
    );
    expect(db.insertCalls).toHaveLength(1);
    expect(db.insertCalls[0]).toMatchObject({
      actorUserId: 'admin-1',
      action: 'private_file.admin_resume_url_issued',
      entityType: 'private_file',
      entityId: 'file-1',
      ipAddress: '203.0.113.10',
      metadata: {
        audience: 'admin_case_review',
        accessType: 'report_review',
        reportId: 'report-1',
        candidateUserId: 'candidate-1',
        reason: 'بررسی گزارش محتوای پروفایل',
        expiresInSeconds: 120,
      },
    });
  });

  it('allows access during an open appeal for an actioned profile report', async () => {
    const db = transactionalDatabase([
      [{ id: 'report-1', targetType: 'user', targetId: 'candidate-1', status: 'actioned' }],
      [{ id: 'appeal-1' }],
      [activeProfile],
      [activeFile],
    ]);
    const { storage, scanner } = dependencies();
    const service = new PrivateFilesService(db.db, storage, scanner);

    await expect(service.createAdminCandidateResumeDownload(
      'admin-1', 'report-1', 'رسیدگی به اعتراض کارجو',
    )).resolves.toMatchObject({ expiresInSeconds: 120 });
    expect(db.insertCalls[0]).toMatchObject({
      metadata: { accessType: 'appeal_review', reportId: 'report-1' },
    });
  });

  it('denies access for report targets other than a candidate profile or account', async () => {
    const db = transactionalDatabase([[
      { id: 'report-1', targetType: 'job', targetId: 'job-1', status: 'open' },
    ]]);
    const { storage, scanner, storageMock } = dependencies();
    const service = new PrivateFilesService(db.db, storage, scanner);

    await expect(service.createAdminCandidateResumeDownload(
      'admin-1', 'report-1', 'بررسی گزارش آگهی',
    )).rejects.toBeInstanceOf(NotFoundException);
    expect(db.tx.select).toHaveBeenCalledOnce();
    expect(storageMock.createDownloadUrl).not.toHaveBeenCalled();
    expect(db.insertCalls).toHaveLength(0);
  });

  it('denies access when the candidate has no active approved clean resume', async () => {
    const db = transactionalDatabase([
      [{ id: 'report-1', targetType: 'profile', targetId: 'candidate-1', status: 'open' }],
      [activeProfile],
      [],
    ]);
    const { storage, scanner, storageMock } = dependencies();
    const service = new PrivateFilesService(db.db, storage, scanner);

    await expect(service.createAdminCandidateResumeDownload(
      'admin-1', 'report-1', 'بررسی گزارش پروفایل کارجو',
    )).rejects.toBeInstanceOf(NotFoundException);
    expect(storageMock.createDownloadUrl).not.toHaveBeenCalled();
    expect(db.insertCalls).toHaveLength(0);
  });

  it('denies access when an actioned report has no open appeal', async () => {
    const db = transactionalDatabase([[
      { id: 'report-1', targetType: 'profile', targetId: 'candidate-1', status: 'actioned' },
    ], []]);
    const { storage, scanner, storageMock } = dependencies();
    const service = new PrivateFilesService(db.db, storage, scanner);

    await expect(service.createAdminCandidateResumeDownload(
      'admin-1', 'report-1', 'بررسی پرونده بسته شده',
    )).rejects.toBeInstanceOf(NotFoundException);
    expect(storageMock.createDownloadUrl).not.toHaveBeenCalled();
    expect(db.insertCalls).toHaveLength(0);
  });

  it('rejects a missing or too-short access reason before querying the database', async () => {
    const db = transactionalDatabase([]);
    const { storage, scanner, storageMock } = dependencies();
    const service = new PrivateFilesService(db.db, storage, scanner);

    await expect(service.createAdminCandidateResumeDownload('admin-1', 'report-1', '   '))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(db.tx.select).not.toHaveBeenCalled();
    expect(storageMock.createDownloadUrl).not.toHaveBeenCalled();
  });
});


describe('PrivateFilesService employer resume download authorization', () => {
  it('locks authorization rows and atomically audits a short-lived employer resume URL', async () => {
    const harness = employerDownloadHarness([[
      {
        id: 'file-1',
        objectKey: 'private/candidate_resume/candidate-1/current',
        originalFilename: 'resume.pdf',
        contentType: 'application/pdf',
      },
    ]]);
    const { storage, scanner, storageMock } = dependencies();
    const service = new PrivateFilesService(harness.db, storage, scanner);

    await expect(service.createEmployerResumeDownload('employer-1', 'application-1'))
      .resolves.toEqual({ url: 'https://storage.example/signed-get', expiresInSeconds: 120 });

    expect(harness.transaction).toHaveBeenCalledOnce();
    expect(harness.lockModes).toEqual(['update']);
    expect(harness.query.where).toHaveBeenCalledWith(expect.anything());
    expect(storageMock.createDownloadUrl).toHaveBeenCalledWith(
      'private/candidate_resume/candidate-1/current', 'resume.pdf', 'application/pdf', 120,
    );
    expect(harness.insertCalls).toEqual([expect.objectContaining({
      table: auditLogs,
      values: expect.objectContaining({
        actorUserId: 'employer-1',
        action: 'private_file.download_url_issued',
        entityType: 'private_file',
        entityId: 'file-1',
        metadata: {
          purpose: 'candidate_resume',
          audience: 'employer_application',
          expiresInSeconds: 120,
          applicationId: 'application-1',
        },
      }),
    })]);
  });

  it('does not issue a resume URL when the company-role predicate excludes a viewer', async () => {
    const harness = employerDownloadHarness([[]]);
    const { storage, scanner, storageMock } = dependencies();
    const service = new PrivateFilesService(harness.db, storage, scanner);

    await expect(service.createEmployerResumeDownload('viewer-1', 'application-1'))
      .rejects.toBeInstanceOf(NotFoundException);
    expect(harness.query.where).toHaveBeenCalledOnce();
    expect(storageMock.createDownloadUrl).not.toHaveBeenCalled();
    expect(harness.insertCalls).toHaveLength(0);
  });

  it('fails closed without issuing a URL or audit event when authorization no longer matches', async () => {
    const harness = employerDownloadHarness([[]]);
    const { storage, scanner, storageMock } = dependencies();
    const service = new PrivateFilesService(harness.db, storage, scanner);

    await expect(service.createEmployerResumeDownload('employer-1', 'application-1'))
      .rejects.toBeInstanceOf(NotFoundException);

    expect(harness.lockModes).toEqual(['update']);
    expect(storageMock.createDownloadUrl).not.toHaveBeenCalled();
    expect(harness.insertCalls).toHaveLength(0);
  });
});

describe('PrivateFilesService company verification document authorization', () => {
  function companyMemberHarness(rows: unknown[][]) {
    const query = {
      from: vi.fn(),
      innerJoin: vi.fn(),
      where: vi.fn(),
      limit: vi.fn(),
      orderBy: vi.fn(),
    };
    query.from.mockReturnValue(query);
    query.innerJoin.mockReturnValue(query);
    query.where.mockReturnValue(query);
    query.limit.mockImplementation(async () => rows.shift() ?? []);
    query.orderBy.mockImplementation(async () => []);
    const selectMock = vi.fn(() => query);
    const db = { select: selectMock } as unknown as KarbanDatabase;
    return { db, query, selectMock };
  }

  it('blocks non-owner members from creating company verification upload intents', async () => {
    const harness = companyMemberHarness([[
      { companyId: 'company-1', verificationStatus: 'pending', memberRole: 'member' },
    ]]);
    const { storage, scanner, storageMock, scannerMock } = dependencies();
    const service = new PrivateFilesService(harness.db, storage, scanner);

    await expect(service.createCompanyVerificationUpload('member-1', {
      filename: 'registration.pdf', contentType: 'application/pdf', sizeBytes: 1024,
    })).rejects.toBeInstanceOf(ForbiddenException);

    expect(storageMock.checkConnection).not.toHaveBeenCalled();
    expect(scannerMock.checkConnection).not.toHaveBeenCalled();
  });

  it('blocks non-owner members from completing company verification uploads', async () => {
    const harness = companyMemberHarness([[
      { companyId: 'company-1', verificationStatus: 'pending', memberRole: 'member' },
    ]]);
    const { storage, scanner, storageMock } = dependencies();
    const service = new PrivateFilesService(harness.db, storage, scanner);

    await expect(service.completeCompanyVerificationUpload('member-1', 'file-1'))
      .rejects.toBeInstanceOf(ForbiddenException);

    expect(storageMock.headObject).not.toHaveBeenCalled();
  });

  it('blocks non-owner members from listing or downloading company verification documents', async () => {
    const harness = companyMemberHarness([
      [{ companyId: 'company-1', memberRole: 'member' }],
      [{ companyId: 'company-1', memberRole: 'member' }],
    ]);
    const { storage, scanner, storageMock } = dependencies();
    const service = new PrivateFilesService(harness.db, storage, scanner);

    await expect(service.listCompanyDocuments('member-1')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.createCompanyDocumentDownload('member-1', 'file-1'))
      .rejects.toBeInstanceOf(ForbiddenException);

    expect(harness.selectMock).toHaveBeenCalledTimes(2);
    expect(storageMock.createDownloadUrl).not.toHaveBeenCalled();
  });

  it('returns no company membership when the caller has no membership', async () => {
    const harness = companyMemberHarness([[]]);
    const { storage, scanner } = dependencies();
    const service = new PrivateFilesService(harness.db, storage, scanner);

    await expect(service.listCompanyDocuments('outsider-1')).rejects.toBeInstanceOf(NotFoundException);
    expect(harness.selectMock).toHaveBeenCalledOnce();
  });
});
