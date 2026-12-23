import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { and, desc, eq, inArray, lt, ne, notInArray, or } from 'drizzle-orm';
import { DATABASE, type KarbanDatabase } from '../database/database.module.js';
import { applications, auditLogs, candidateProfiles, companies, companyMembers, jobs, privateFiles, reportAppeals, reports } from '../database/schema.js';
import { FILE_SCANNER, type FileScanner, type ScanStream } from './file-scanner.js';
import { S3StorageService } from './s3-storage.service.js';

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const ALLOWED_TYPES: Record<'candidate_resume' | 'company_verification', Record<string, string>> = {
  candidate_resume: { '.pdf': 'application/pdf' },
  company_verification: {
    '.pdf': 'application/pdf',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
  },
};

type UploadInput = {
  filename: string;
  contentType: string;
  sizeBytes: number;
};

type FilePurpose = 'candidate_resume' | 'company_verification';

@Injectable()
export class PrivateFilesService {
  private readonly logger = new Logger(PrivateFilesService.name);

  constructor(
    @Inject(DATABASE) private readonly db: KarbanDatabase,
    private readonly storage: S3StorageService,
    @Inject(FILE_SCANNER) private readonly scanner: FileScanner,
  ) {}

  async createCandidateResumeUpload(userId: string, input: UploadInput) {
    const [profile] = await this.db.select({ userId: candidateProfiles.userId })
      .from(candidateProfiles).where(eq(candidateProfiles.userId, userId)).limit(1);
    if (!profile) throw new NotFoundException('پروفایل کارجو پیدا نشد.');
    return this.createUploadIntent(userId, null, 'candidate_resume', input);
  }

  async createCompanyVerificationUpload(userId: string, input: UploadInput) {
    const [membership] = await this.db.select({ companyId: companies.id, verificationStatus: companies.verificationStatus, memberRole: companyMembers.memberRole })
      .from(companyMembers)
      .innerJoin(companies, eq(companyMembers.companyId, companies.id))
      .where(eq(companyMembers.userId, userId)).limit(1);
    if (!membership) throw new NotFoundException('شرکتی برای این حساب پیدا نشد.');
    if (membership.memberRole !== 'owner') throw new ForbiddenException('فقط مالک شرکت اجازه مدیریت مدارک تأیید را دارد.');
    if (membership.verificationStatus === 'verified') {
      throw new ConflictException('شرکت قبلاً تأیید شده است؛ برای تغییر مدارک با پشتیبانی تماس بگیرید.');
    }
    if (membership.verificationStatus === 'rejected') {
      throw new ConflictException('درخواست تأیید شرکت رد شده است؛ برای ثبت اعتراض یا بررسی مجدد با پشتیبانی تماس بگیرید.');
    }
    return this.createUploadIntent(userId, membership.companyId, 'company_verification', input);
  }

  async completeCandidateResumeUpload(userId: string, fileId: string) {
    return this.completeUpload(userId, fileId, 'candidate_resume');
  }

  async completeCompanyVerificationUpload(userId: string, fileId: string) {
    const [membership] = await this.db.select({
      companyId: companies.id,
      verificationStatus: companies.verificationStatus,
      memberRole: companyMembers.memberRole,
    }).from(companyMembers)
      .innerJoin(companies, eq(companyMembers.companyId, companies.id))
      .where(eq(companyMembers.userId, userId)).limit(1);
    if (!membership) throw new NotFoundException('شرکتی برای این حساب پیدا نشد.');
    if (membership.memberRole !== 'owner') throw new ForbiddenException('فقط مالک شرکت اجازه مدیریت مدارک تأیید را دارد.');
    if (membership.verificationStatus === 'verified' || membership.verificationStatus === 'rejected') {
      throw new ConflictException('وضعیت شرکت برای تکمیل بارگذاری مدرک قابل تغییر نیست.');
    }
    return this.completeUpload(userId, fileId, 'company_verification', membership.companyId);
  }

  async getCandidateResume(userId: string) {
    const [profile] = await this.db.select({ objectKey: candidateProfiles.resumeObjectKey })
      .from(candidateProfiles).where(eq(candidateProfiles.userId, userId)).limit(1);
    if (!profile) throw new NotFoundException('پروفایل کارجو پیدا نشد.');
    if (!profile.objectKey) return null;

    const [file] = await this.db.select({
      id: privateFiles.id,
      originalFilename: privateFiles.originalFilename,
      contentType: privateFiles.contentType,
      sizeBytes: privateFiles.sizeBytes,
      createdAt: privateFiles.createdAt,
    }).from(privateFiles).where(and(
      eq(privateFiles.ownerUserId, userId),
      eq(privateFiles.purpose, 'candidate_resume'),
      eq(privateFiles.objectKey, profile.objectKey),
      eq(privateFiles.status, 'approved'),
      eq(privateFiles.scanStatus, 'clean'),
    )).limit(1);
    return file ?? null;
  }

  async createCandidateResumeDownload(userId: string, fileId: string) {
    const [profile] = await this.db.select({ objectKey: candidateProfiles.resumeObjectKey })
      .from(candidateProfiles).where(eq(candidateProfiles.userId, userId)).limit(1);
    if (!profile) throw new NotFoundException('پروفایل کارجو پیدا نشد.');
    const [file] = await this.db.select().from(privateFiles).where(and(
      eq(privateFiles.id, fileId),
      eq(privateFiles.ownerUserId, userId),
      eq(privateFiles.purpose, 'candidate_resume'),
      eq(privateFiles.status, 'approved'),
      eq(privateFiles.scanStatus, 'clean'),
    )).limit(1);
    if (!file || !file.objectKey || profile.objectKey !== file.objectKey) {
      throw new NotFoundException('رزومه قابل دریافت نیست.');
    }
    return this.issueDownloadUrl({ actorUserId: userId, fileId: file.id, objectKey: file.objectKey, filename: file.originalFilename, contentType: file.contentType, purpose: 'candidate_resume', audience: 'owner' });
  }

  async createEmployerResumeDownload(employerId: string, applicationId: string) {
    return this.db.transaction(async (tx) => {
      // Lock the application and candidate profile while checking consent. This serializes
      // link issuance with application closure and candidate consent changes.
      const [file] = await tx.select({
        id: privateFiles.id,
        objectKey: privateFiles.objectKey,
        originalFilename: privateFiles.originalFilename,
        contentType: privateFiles.contentType,
      }).from(applications)
        .innerJoin(jobs, eq(applications.jobId, jobs.id))
        .innerJoin(companies, eq(companies.id, jobs.companyId))
        .innerJoin(companyMembers, eq(companyMembers.companyId, jobs.companyId))
        .innerJoin(candidateProfiles, eq(candidateProfiles.userId, applications.candidateId))
        .innerJoin(privateFiles, and(
          eq(privateFiles.ownerUserId, applications.candidateId),
          eq(privateFiles.objectKey, candidateProfiles.resumeObjectKey),
          eq(privateFiles.purpose, 'candidate_resume'),
          eq(privateFiles.status, 'approved'),
          eq(privateFiles.scanStatus, 'clean'),
        ))
        .where(and(
          eq(applications.id, applicationId),
          notInArray(applications.status, ['withdrawn', 'rejected']),
          eq(companyMembers.userId, employerId),
          inArray(companyMembers.memberRole, ['owner', 'recruiter']),
          eq(companies.verificationStatus, 'verified'),
          eq(candidateProfiles.shareResumeWithEmployers, true),
        )).for('update').limit(1);
      if (!file?.objectKey) throw new NotFoundException('رزومه برای این درخواست در دسترس نیست.');

      const expiresInSeconds = this.storage.getDownloadUrlTtlSeconds();
      const url = await this.storage.createDownloadUrl(
        file.objectKey, file.originalFilename, file.contentType, expiresInSeconds,
      );
      await tx.insert(auditLogs).values({
        actorUserId: employerId,
        action: 'private_file.download_url_issued',
        entityType: 'private_file',
        entityId: file.id,
        metadata: {
          purpose: 'candidate_resume',
          audience: 'employer_application',
          expiresInSeconds,
          applicationId,
        },
      });
      return { url, expiresInSeconds };
    });
  }

  async listCompanyDocuments(userId: string) {
    const companyId = await this.getOwnerCompanyId(userId);
    return this.db.select({
      id: privateFiles.id,
      originalFilename: privateFiles.originalFilename,
      contentType: privateFiles.contentType,
      sizeBytes: privateFiles.sizeBytes,
      status: privateFiles.status,
      scanStatus: privateFiles.scanStatus,
      createdAt: privateFiles.createdAt,
    }).from(privateFiles).where(and(
      eq(privateFiles.companyId, companyId),
      eq(privateFiles.purpose, 'company_verification'),
      ne(privateFiles.status, 'deleted'),
    )).orderBy(desc(privateFiles.createdAt));
  }

  async createCompanyDocumentDownload(userId: string, fileId: string) {
    const companyId = await this.getOwnerCompanyId(userId);
    const [file] = await this.db.select().from(privateFiles).where(and(
      eq(privateFiles.id, fileId),
      eq(privateFiles.companyId, companyId),
      eq(privateFiles.purpose, 'company_verification'),
      eq(privateFiles.scanStatus, 'clean'),
      ne(privateFiles.status, 'deleted'),
      ne(privateFiles.status, 'rejected'),
    )).limit(1);
    if (!file?.objectKey) throw new NotFoundException('مدرک قابل دریافت نیست.');
    return this.issueDownloadUrl({ actorUserId: userId, fileId: file.id, objectKey: file.objectKey, filename: file.originalFilename, contentType: file.contentType, purpose: 'company_verification', audience: 'company_member' });
  }

  async listCompanyDocumentsForAdmin(companyId: string) {
    return this.db.select({
      id: privateFiles.id,
      originalFilename: privateFiles.originalFilename,
      contentType: privateFiles.contentType,
      sizeBytes: privateFiles.sizeBytes,
      status: privateFiles.status,
      scanStatus: privateFiles.scanStatus,
      createdAt: privateFiles.createdAt,
      ownerUserId: privateFiles.ownerUserId,
    }).from(privateFiles).where(and(
      eq(privateFiles.companyId, companyId),
      eq(privateFiles.purpose, 'company_verification'),
      ne(privateFiles.status, 'deleted'),
    )).orderBy(desc(privateFiles.createdAt));
  }

  async createAdminCompanyDocumentDownload(adminId: string, fileId: string) {
    const [file] = await this.db.select().from(privateFiles).where(and(
      eq(privateFiles.id, fileId),
      eq(privateFiles.purpose, 'company_verification'),
      eq(privateFiles.scanStatus, 'clean'),
      ne(privateFiles.status, 'deleted'),
      ne(privateFiles.status, 'rejected'),
    )).limit(1);
    if (!file?.objectKey) throw new NotFoundException('مدرک قابل دریافت نیست.');
    return this.issueDownloadUrl({ actorUserId: adminId, fileId: file.id, objectKey: file.objectKey, filename: file.originalFilename, contentType: file.contentType, purpose: 'company_verification', audience: 'admin_review' });
  }


  async createAdminCandidateResumeDownload(adminId: string, reportId: string, reason: string, ipAddress?: string) {
    const normalizedReason = reason.normalize('NFKC').trim();
    if (normalizedReason.length < 10 || normalizedReason.length > 500) {
      throw new BadRequestException('دلیل دسترسی باید بین ۱۰ تا ۵۰۰ نویسه باشد.');
    }

    return this.db.transaction(async (tx) => {
      const [report] = await tx.select({
        id: reports.id,
        targetType: reports.targetType,
        targetId: reports.targetId,
        status: reports.status,
      }).from(reports).where(eq(reports.id, reportId)).for('update').limit(1);
      if (!report || !['profile', 'user'].includes(report.targetType)) {
        throw new NotFoundException('پروندهٔ معتبر مربوط به پروفایل کارجو پیدا نشد.');
      }

      let accessType: 'report_review' | 'appeal_review';
      if (report.status === 'open') {
        accessType = 'report_review';
      } else if (report.status === 'actioned') {
        const [openAppeal] = await tx.select({ id: reportAppeals.id }).from(reportAppeals).where(and(
          eq(reportAppeals.reportId, report.id),
          eq(reportAppeals.status, 'open'),
        )).limit(1);
        if (!openAppeal) throw new NotFoundException('پروندهٔ گزارش یا اعتراض باز برای بررسی پیدا نشد.');
        accessType = 'appeal_review';
      } else {
        throw new NotFoundException('پروندهٔ گزارش یا اعتراض باز برای بررسی پیدا نشد.');
      }

      const [profile] = await tx.select({ objectKey: candidateProfiles.resumeObjectKey })
        .from(candidateProfiles).where(eq(candidateProfiles.userId, report.targetId)).limit(1);
      if (!profile?.objectKey) throw new NotFoundException('رزومهٔ فعال کارجو در دسترس نیست.');

      const [file] = await tx.select({
        id: privateFiles.id,
        objectKey: privateFiles.objectKey,
        originalFilename: privateFiles.originalFilename,
        contentType: privateFiles.contentType,
      }).from(privateFiles).where(and(
        eq(privateFiles.ownerUserId, report.targetId),
        eq(privateFiles.purpose, 'candidate_resume'),
        eq(privateFiles.objectKey, profile.objectKey),
        eq(privateFiles.status, 'approved'),
        eq(privateFiles.scanStatus, 'clean'),
      )).limit(1);
      if (!file?.objectKey) throw new NotFoundException('رزومهٔ فعال و تأییدشده برای مشاهده پیدا نشد.');

      const expiresInSeconds = Math.min(120, this.storage.getDownloadUrlTtlSeconds());
      const url = await this.storage.createDownloadUrl(file.objectKey, file.originalFilename, file.contentType, expiresInSeconds);
      await tx.insert(auditLogs).values({
        actorUserId: adminId,
        action: 'private_file.admin_resume_url_issued',
        entityType: 'private_file',
        entityId: file.id,
        ipAddress,
        metadata: {
          purpose: 'candidate_resume',
          audience: 'admin_case_review',
          accessType,
          reportId: report.id,
          candidateUserId: report.targetId,
          reason: normalizedReason,
          expiresInSeconds,
        },
      });
      return { url, expiresInSeconds };
    });
  }


  private async issueDownloadUrl(input: {
    actorUserId: string;
    fileId: string;
    objectKey: string;
    filename: string;
    contentType: string;
    purpose: FilePurpose;
    audience: 'owner' | 'employer_application' | 'company_member' | 'admin_review';
  }) {
    const url = await this.storage.createDownloadUrl(input.objectKey, input.filename, input.contentType);
    await this.db.insert(auditLogs).values({
      actorUserId: input.actorUserId,
      action: 'private_file.download_url_issued',
      entityType: 'private_file',
      entityId: input.fileId,
      metadata: { purpose: input.purpose, audience: input.audience, expiresInSeconds: this.storage.getDownloadUrlTtlSeconds() },
    });
    return { url, expiresInSeconds: this.storage.getDownloadUrlTtlSeconds() };
  }

  private async createUploadIntent(ownerUserId: string, companyId: string | null, purpose: FilePurpose, input: UploadInput) {
    await this.assertUploadInfrastructure();
    const filename = this.validateFile(input, purpose);
    const id = randomUUID();
    const stagingObjectKey = `staging/${purpose}/${ownerUserId}/${id}`;
    const uploadExpiresAt = new Date(Date.now() + this.storage.getUploadUrlTtlSeconds() * 1000);

    await this.db.insert(privateFiles).values({
      id,
      ownerUserId,
      companyId,
      purpose,
      stagingObjectKey,
      originalFilename: filename,
      contentType: input.contentType,
      sizeBytes: input.sizeBytes,
      status: 'upload_pending',
      scanStatus: 'pending',
      uploadExpiresAt,
    });

    try {
      const uploadUrl = await this.storage.createUploadUrl({
        key: stagingObjectKey,
        contentType: input.contentType,
        contentLength: input.sizeBytes,
        metadata: { fileid: id, ownerid: ownerUserId, purpose },
      });
      return {
        id,
        uploadUrl,
        method: 'PUT' as const,
        headers: {
          'Content-Type': input.contentType,
          'x-amz-meta-fileid': id,
          'x-amz-meta-ownerid': ownerUserId,
          'x-amz-meta-purpose': purpose,
        },
        expiresAt: uploadExpiresAt,
      };
    } catch (error) {
      await this.db.delete(privateFiles).where(eq(privateFiles.id, id));
      throw error;
    }
  }

  private async completeUpload(userId: string, fileId: string, purpose: FilePurpose, companyId?: string) {
    const [file] = await this.db.select().from(privateFiles).where(and(
      eq(privateFiles.id, fileId),
      eq(privateFiles.ownerUserId, userId),
      eq(privateFiles.purpose, purpose),
      ...(companyId ? [eq(privateFiles.companyId, companyId)] : []),
    )).limit(1);
    if (!file) throw new NotFoundException('درخواست بارگذاری پیدا نشد.');

    if ((file.status === 'approved' || file.status === 'quarantined') && file.scanStatus === 'clean' && file.objectKey) {
      return { id: file.id, status: file.status, scanStatus: file.scanStatus };
    }
    if (file.status === 'rejected' || file.status === 'deleted') {
      throw new ConflictException('این فایل قابل تکمیل نیست.');
    }

    await this.assertUploadInfrastructure();

    const staleScanBefore = new Date(Date.now() - 5 * 60 * 1000);
    const [scanClaim] = await this.db.update(privateFiles).set({
      scanStatus: 'scanning',
      updatedAt: new Date(),
    }).where(and(
      eq(privateFiles.id, file.id),
      or(
        eq(privateFiles.scanStatus, 'pending'),
        eq(privateFiles.scanStatus, 'failed'),
        and(eq(privateFiles.scanStatus, 'scanning'), lt(privateFiles.updatedAt, staleScanBefore)),
      ),
      ne(privateFiles.status, 'deleted'),
      ne(privateFiles.status, 'rejected'),
    )).returning({ id: privateFiles.id });

    if (!scanClaim) {
      const [current] = await this.db.select({ status: privateFiles.status, scanStatus: privateFiles.scanStatus })
        .from(privateFiles).where(eq(privateFiles.id, file.id)).limit(1);
      if (current?.scanStatus === 'clean' && (current.status === 'approved' || current.status === 'quarantined')) {
        return { id: file.id, status: current.status, scanStatus: current.scanStatus };
      }
      throw new ConflictException('بررسی امنیتی این فایل در حال انجام است یا وضعیت آن تغییر کرده است.');
    }

    let objectKey = file.objectKey;
    if (file.status === 'upload_pending') {
      if (file.uploadExpiresAt <= new Date()) {
        await this.db.update(privateFiles).set({ status: 'rejected', scanStatus: 'failed', updatedAt: new Date() })
          .where(eq(privateFiles.id, file.id));
        await this.deleteObjectSafely(file.stagingObjectKey, 'expired staging upload');
        throw new BadRequestException('مهلت بارگذاری فایل به پایان رسیده است.');
      }

      objectKey = `private/${purpose}/${userId}/${file.id}`;
      try {
        const head = await this.storage.headObject(file.stagingObjectKey);
        if (head.contentLength !== file.sizeBytes || head.contentType !== file.contentType ||
            head.metadata?.fileid !== file.id || head.metadata?.ownerid !== file.ownerUserId ||
            head.metadata?.purpose !== purpose || !head.etag) {
          await this.db.update(privateFiles).set({ status: 'rejected', scanStatus: 'failed', updatedAt: new Date() })
            .where(eq(privateFiles.id, file.id));
          await this.deleteObjectSafely(file.stagingObjectKey, 'invalid staging upload');
          throw new BadRequestException('محتوای بارگذاری‌شده با مشخصات مجاز مطابقت ندارد.');
        }

        const prefix = await this.readFilePrefix(file.stagingObjectKey);
        this.assertFileSignature(file.contentType, prefix);
        await this.storage.copyToPrivate({
          sourceKey: file.stagingObjectKey,
          destinationKey: objectKey,
          sourceEtag: head.etag,
          contentType: file.contentType,
          metadata: { fileid: file.id, ownerid: file.ownerUserId, purpose },
        });
        const [persisted] = await this.db.update(privateFiles).set({
          objectKey,
          status: 'quarantined',
          scanStatus: 'scanning',
          updatedAt: new Date(),
        }).where(and(
          eq(privateFiles.id, file.id),
          eq(privateFiles.status, 'upload_pending'),
          eq(privateFiles.scanStatus, 'scanning'),
        )).returning({ id: privateFiles.id });
        if (!persisted) {
          await this.deleteObjectSafely(objectKey, 'unreferenced private object after state conflict');
          throw new ConflictException('وضعیت درخواست بارگذاری در حین تکمیل تغییر کرد.');
        }
        await this.deleteObjectSafely(file.stagingObjectKey, 'completed staging object');
      } catch (error) {
        const [current] = await this.db.select({ status: privateFiles.status })
          .from(privateFiles).where(eq(privateFiles.id, file.id)).limit(1);
        if (current?.status === 'upload_pending') {
          await this.db.update(privateFiles).set({
            ...(error instanceof BadRequestException ? { status: 'rejected' as const } : {}),
            scanStatus: 'failed',
            updatedAt: new Date(),
          }).where(eq(privateFiles.id, file.id));
          if (error instanceof BadRequestException) {
            await this.deleteObjectSafely(file.stagingObjectKey, 'rejected staging upload');
          }
          await this.deleteObjectSafely(objectKey, 'failed private object promotion');
        }
        if (error instanceof BadRequestException || error instanceof ConflictException) throw error;
        this.logger.error('Private upload promotion failed; the staging file remains eligible for a safe retry.');
        throw new ServiceUnavailableException('انتقال فایل به فضای خصوصی انجام نشد؛ درخواست را دوباره تکمیل کنید.');
      }
    }

    if (!objectKey) {
      await this.db.update(privateFiles).set({ scanStatus: 'failed', updatedAt: new Date() })
        .where(eq(privateFiles.id, file.id));
      throw new ConflictException('فایل در وضعیت قابل بررسی نیست.');
    }

    try {
      const scan = await this.scanner.scan(async (signal) => {
        const object = await this.storage.getObject(objectKey, undefined, signal);
        if (!object.Body || typeof (object.Body as AsyncIterable<Uint8Array>)[Symbol.asyncIterator] !== 'function') {
          throw new Error('S3 object body is not a readable stream.');
        }
        const body = object.Body as ScanStream;
        const abortBody = (): void => {
          body.destroy?.(
            signal.reason instanceof Error ? signal.reason : new Error('Private-file scan source was aborted.'),
          );
        };
        if (signal.aborted) {
          abortBody();
          throw signal.reason instanceof Error ? signal.reason : new Error('Private-file scan source was aborted.');
        }
        signal.addEventListener('abort', abortBody, { once: true });
        return body;
      }, file.sizeBytes);
      if (scan.bytesScanned !== file.sizeBytes) throw new Error('Scanned object size does not match the upload intent.');
      if (scan.infected) {
        await this.db.update(privateFiles).set({
          status: 'rejected',
          scanStatus: 'infected',
          scanCompletedAt: new Date(),
          updatedAt: new Date(),
        }).where(eq(privateFiles.id, file.id));
        await this.deleteObjectSafely(objectKey, 'infected private upload');
        throw new BadRequestException('فایل بارگذاری‌شده از بررسی امنیتی عبور نکرد.');
      }

      let previousResumeObjectKey: string | null = null;
      let companyVerificationClosed = false;
      await this.db.transaction(async (tx) => {
        if (purpose === 'company_verification') {
          if (!companyId) throw new ConflictException('شناسه شرکت برای این مدرک معتبر نیست.');
          const [company] = await tx.select({ verificationStatus: companies.verificationStatus })
            .from(companies).where(eq(companies.id, companyId)).for('update').limit(1);
          if (!company) throw new NotFoundException('شرکت مرتبط با مدرک پیدا نشد.');
          if (company.verificationStatus !== 'pending' && company.verificationStatus !== 'unverified') {
            const [rejectedFile] = await tx.update(privateFiles).set({
              status: 'rejected',
              scanStatus: 'clean',
              scanCompletedAt: new Date(),
              sha256: scan.sha256,
              reviewNote: 'Company verification state changed before document processing completed.',
              updatedAt: new Date(),
            }).where(and(eq(privateFiles.id, file.id), eq(privateFiles.scanStatus, 'scanning')))
              .returning({ id: privateFiles.id });
            if (!rejectedFile) throw new ConflictException('وضعیت فایل در حین اسکن تغییر کرده است.');
            companyVerificationClosed = true;
            return;
          }
        }

        const [scannedFile] = await tx.update(privateFiles).set({
          status: purpose === 'candidate_resume' ? 'approved' : 'quarantined',
          scanStatus: 'clean',
          scanCompletedAt: new Date(),
          sha256: scan.sha256,
          updatedAt: new Date(),
        }).where(and(eq(privateFiles.id, file.id), eq(privateFiles.scanStatus, 'scanning')))
          .returning({ id: privateFiles.id });
        if (!scannedFile) throw new ConflictException('وضعیت فایل در حین اسکن تغییر کرده است.');
        if (purpose === 'candidate_resume') {
          const [profile] = await tx.select({ objectKey: candidateProfiles.resumeObjectKey })
            .from(candidateProfiles).where(eq(candidateProfiles.userId, userId)).for('update').limit(1);
          if (!profile) throw new NotFoundException('پروفایل کارجو پیدا نشد.');
          previousResumeObjectKey = profile.objectKey && profile.objectKey !== objectKey ? profile.objectKey : null;
          await tx.update(candidateProfiles).set({ resumeObjectKey: objectKey, updatedAt: new Date() })
            .where(eq(candidateProfiles.userId, userId));
          if (previousResumeObjectKey) {
            await tx.update(privateFiles).set({ status: 'deleted', updatedAt: new Date() })
              .where(and(
                eq(privateFiles.ownerUserId, userId),
                eq(privateFiles.purpose, 'candidate_resume'),
                eq(privateFiles.objectKey, previousResumeObjectKey),
              ));
          }
        }
      });

      if (companyVerificationClosed) {
        await this.deleteObjectSafely(objectKey, 'company verification closed before document review');
        return {
          id: file.id,
          status: 'rejected',
          scanStatus: 'clean',
          message: 'وضعیت شرکت در زمان بررسی تغییر کرد؛ این مدرک برای جلوگیری از ثبت مدارک دیرهنگام پذیرفته نشد.',
        };
      }

      if (previousResumeObjectKey) {
        await this.deleteObjectSafely(previousResumeObjectKey, 'replaced candidate resume');
      }

      return {
        id: file.id,
        status: purpose === 'candidate_resume' ? 'approved' : 'quarantined',
        scanStatus: 'clean',
        message: purpose === 'company_verification'
          ? 'فایل از بررسی امنیتی عبور کرد و برای بازبینی مدیر آماده است.'
          : 'رزومه با موفقیت بارگذاری و بررسی امنیتی شد.',
      };
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      await this.db.update(privateFiles).set({ scanStatus: 'failed', updatedAt: new Date() })
        .where(and(eq(privateFiles.id, file.id), eq(privateFiles.scanStatus, 'scanning')));
      this.logger.error('Private file scan failed; the object remains quarantined.');
      throw new ServiceUnavailableException('بررسی امنیتی فایل کامل نشد؛ فایل تا بررسی موفق قابل استفاده نیست.');
    }
  }

  private async deleteObjectSafely(key: string, reason: string): Promise<void> {
    try {
      await this.storage.deleteObject(key);
    } catch {
      this.logger.warn(`Private object cleanup failed (${reason}); storage reconciliation is required.`);
    }
  }

  private async getOwnerCompanyId(userId: string): Promise<string> {
    const [membership] = await this.db.select({
      companyId: companyMembers.companyId,
      memberRole: companyMembers.memberRole,
    }).from(companyMembers).where(eq(companyMembers.userId, userId)).limit(1);
    if (!membership) throw new NotFoundException('شرکتی برای این حساب پیدا نشد.');
    if (membership.memberRole !== 'owner') {
      throw new ForbiddenException('فقط مالک شرکت اجازه دسترسی به مدارک تأیید را دارد.');
    }
    return membership.companyId;
  }

  private async assertUploadInfrastructure(): Promise<void> {
    if (!this.storage.isConfigured()) {
      throw new ServiceUnavailableException('فضای ذخیره‌سازی خصوصی هنوز پیکربندی نشده است.');
    }
    if (!this.scanner.isConfigured()) {
      throw new ServiceUnavailableException('بررسی امنیتی فایل هنوز پیکربندی نشده است.');
    }
    try {
      await this.storage.checkConnection();
      await this.scanner.checkConnection();
    } catch {
      throw new ServiceUnavailableException('فضای ذخیره‌سازی یا سرویس بررسی امنیتی فایل در دسترس نیست.');
    }
  }

  private validateFile(input: UploadInput, purpose: FilePurpose): string {
    if (!Number.isSafeInteger(input.sizeBytes) || input.sizeBytes < 1 || input.sizeBytes > MAX_FILE_BYTES) {
      throw new BadRequestException('حجم فایل باید بین ۱ بایت تا ۱۰ مگابایت باشد.');
    }
    const normalizedType = input.contentType.trim().toLowerCase();
    const rawName = basename(input.filename.replace(/\\/g, '/'))
      .split('')
      .filter((character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127)
      .join('')
      .trim();
    if (!rawName || rawName.length > 255) throw new BadRequestException('نام فایل معتبر نیست.');
    const extension = rawName.slice(rawName.lastIndexOf('.')).toLowerCase();
    if (ALLOWED_TYPES[purpose][extension] !== normalizedType) {
      throw new BadRequestException('نوع فایل یا پسوند آن مجاز نیست.');
    }
    return rawName;
  }

  private async readFilePrefix(key: string): Promise<Buffer> {
    const result = await this.storage.getObject(key, 'bytes=0-15');
    if (!result.Body) throw new BadRequestException('محتوای فایل در فضای ذخیره‌سازی پیدا نشد.');
    const data = await result.Body.transformToByteArray();
    return Buffer.from(data);
  }

  private assertFileSignature(contentType: string, prefix: Buffer): void {
    const valid = contentType === 'application/pdf'
      ? prefix.subarray(0, 5).toString('ascii') === '%PDF-'
      : contentType === 'image/png'
        ? prefix.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
        : contentType === 'image/jpeg'
          ? prefix.length >= 3 && prefix[0] === 0xff && prefix[1] === 0xd8 && prefix[2] === 0xff
          : false;
    if (!valid) throw new BadRequestException('ساختار واقعی فایل با نوع اعلام‌شده مطابقت ندارد.');
  }
}
