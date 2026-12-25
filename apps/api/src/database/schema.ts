import { sql } from 'drizzle-orm';
import {
  AnyPgColumn, check, pgEnum, pgTable, uuid, varchar, text, boolean, timestamp, integer,
  bigint, jsonb, uniqueIndex, index, primaryKey,
} from 'drizzle-orm/pg-core';

const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
};

export const userRole = pgEnum('user_role', ['candidate', 'employer', 'admin', 'support']);
export const userStatus = pgEnum('user_status', ['pending', 'active', 'suspended', 'deletion_pending', 'deleted']);
export const employmentType = pgEnum('employment_type', ['full_time', 'part_time', 'contract', 'freelance', 'internship']);
export const workplaceMode = pgEnum('workplace_mode', ['onsite', 'hybrid', 'remote']);
export const jobStatus = pgEnum('job_status', ['draft', 'pending_review', 'published', 'paused', 'closed', 'rejected', 'expired']);
export const applicationStatus = pgEnum('application_status', ['submitted', 'viewed', 'shortlisted', 'interview', 'offered', 'hired', 'rejected', 'withdrawn']);
export const appointmentStatus = pgEnum('appointment_status', ['proposed', 'accepted', 'declined', 'cancelled', 'completed']);
export const verificationStatus = pgEnum('verification_status', ['unverified', 'pending', 'verified', 'rejected']);
export const privateFilePurpose = pgEnum('private_file_purpose', ['candidate_resume', 'company_verification']);
export const privateFileStatus = pgEnum('private_file_status', ['upload_pending', 'quarantined', 'approved', 'rejected', 'deleted']);
export const privateFileScanStatus = pgEnum('private_file_scan_status', ['pending', 'scanning', 'clean', 'infected', 'failed']);

export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  email: varchar('email', { length: 254 }).notNull(),
  phone: varchar('phone', { length: 20 }),
  passwordHash: text('password_hash').notNull(),
  role: userRole('role').notNull(),
  status: userStatus('status').notNull().default('pending'),
  emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
  phoneVerifiedAt: timestamp('phone_verified_at', { withTimezone: true }),
  lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
  ...timestamps,
}, (t) => [
  uniqueIndex('users_email_uq').on(t.email),
  uniqueIndex('users_phone_uq').on(t.phone),
  index('users_role_status_idx').on(t.role, t.status),
]);

export const userRoles = pgTable('user_roles', {
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  role: userRole('role').notNull(),
  grantedByUserId: uuid('granted_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.userId, t.role] }),
  index('user_roles_role_user_idx').on(t.role, t.userId),
]);

export const refreshSessions = pgTable('refresh_sessions', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  activeRole: userRole('active_role').notNull(),
  tokenHash: text('token_hash').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  mfaVerifiedAt: timestamp('mfa_verified_at', { withTimezone: true }),
  replacedBySessionId: uuid('replaced_by_session_id'),
  userAgent: text('user_agent'),
  ipAddress: varchar('ip_address', { length: 64 }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('refresh_sessions_token_hash_uq').on(t.tokenHash),
  index('refresh_sessions_user_expiry_idx').on(t.userId, t.expiresAt),
  index('refresh_sessions_expires_idx').on(t.expiresAt),
]);

export const emailVerificationTokens = pgTable('email_verification_tokens', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  consumedAt: timestamp('consumed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('email_verification_token_hash_uq').on(t.tokenHash),
  index('email_verification_user_expiry_idx').on(t.userId, t.expiresAt),
  index('email_verification_tokens_expires_idx').on(t.expiresAt),
]);

export const passwordResetTokens = pgTable('password_reset_tokens', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  consumedAt: timestamp('consumed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('password_reset_token_hash_uq').on(t.tokenHash),
  index('password_reset_user_created_idx').on(t.userId, t.createdAt),
  index('password_reset_expiry_idx').on(t.expiresAt),
]);

export const privateFiles = pgTable('private_files', {
  id: uuid('id').defaultRandom().primaryKey(),
  ownerUserId: uuid('owner_user_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  companyId: uuid('company_id').references(() => companies.id, { onDelete: 'restrict' }),
  purpose: privateFilePurpose('purpose').notNull(),
  stagingObjectKey: text('staging_object_key').notNull(),
  objectKey: text('object_key'),
  originalFilename: varchar('original_filename', { length: 255 }).notNull(),
  contentType: varchar('content_type', { length: 100 }).notNull(),
  sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
  sha256: varchar('sha256', { length: 64 }),
  status: privateFileStatus('status').notNull().default('upload_pending'),
  scanStatus: privateFileScanStatus('scan_status').notNull().default('pending'),
  scanCompletedAt: timestamp('scan_completed_at', { withTimezone: true }),
  reviewedByUserId: uuid('reviewed_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  reviewNote: varchar('review_note', { length: 1000 }),
  uploadExpiresAt: timestamp('upload_expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('private_files_staging_key_uq').on(t.stagingObjectKey),
  uniqueIndex('private_files_object_key_uq').on(t.objectKey),
  index('private_files_owner_purpose_created_idx').on(t.ownerUserId, t.purpose, t.createdAt),
  index('private_files_company_status_created_idx').on(t.companyId, t.status, t.createdAt),
  index('private_files_scan_queue_idx').on(t.scanStatus, t.createdAt),
  index('private_files_status_created_idx').on(t.status, t.createdAt),
]);

export const privateFileMaintenanceState = pgTable('private_file_maintenance_state', {
  prefix: varchar('prefix', { length: 32 }).primaryKey(),
  continuationToken: text('continuation_token'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const candidateProfiles = pgTable('candidate_profiles', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  fullName: varchar('full_name', { length: 120 }).notNull(),
  headline: varchar('headline', { length: 180 }),
  bio: text('bio'),
  city: varchar('city', { length: 80 }),
  province: varchar('province', { length: 80 }),
  experienceYears: integer('experience_years').notNull().default(0),
  expectedSalaryMinRial: bigint('expected_salary_min_rial', { mode: 'number' }),
  expectedSalaryMaxRial: bigint('expected_salary_max_rial', { mode: 'number' }),
  resumeObjectKey: text('resume_object_key'),
  shareResumeWithEmployers: boolean('share_resume_with_employers').notNull().default(false),
  isPublic: boolean('is_public').notNull().default(false),
  moderationHiddenAt: timestamp('moderation_hidden_at', { withTimezone: true }),
  moderationHiddenByUserId: uuid('moderation_hidden_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  ...timestamps,
}, (t) => [index('candidate_profiles_city_idx').on(t.city)]);

export const companies = pgTable('companies', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: varchar('name', { length: 180 }).notNull(),
  slug: varchar('slug', { length: 200 }).notNull(),
  description: text('description'),
  website: varchar('website', { length: 500 }),
  industry: varchar('industry', { length: 100 }),
  sizeRange: varchar('size_range', { length: 30 }),
  city: varchar('city', { length: 80 }),
  province: varchar('province', { length: 80 }),
  logoObjectKey: text('logo_object_key'),
  verificationStatus: verificationStatus('verification_status').notNull().default('unverified'),
  verifiedAt: timestamp('verified_at', { withTimezone: true }),
  isDemo: boolean('is_demo').notNull().default(false),
  ...timestamps,
}, (t) => [
  uniqueIndex('companies_slug_uq').on(t.slug),
  index('companies_verification_idx').on(t.verificationStatus),
]);

export const companyMembers = pgTable('company_members', {
  companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  memberRole: varchar('member_role', { length: 30 }).notNull().default('owner'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.companyId, t.userId] }),
  index('company_members_user_idx').on(t.userId),
  uniqueIndex('company_members_single_company_uq').on(t.userId),
  uniqueIndex('company_members_one_owner_per_company_uq').on(t.companyId).where(sql`${t.memberRole} = 'owner'`),
  check('company_members_member_role_check', sql`${t.memberRole} IN ('owner', 'recruiter', 'viewer')`),
]);

export const companyInvitations = pgTable('company_invitations', {
  id: uuid('id').defaultRandom().primaryKey(),
  companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'restrict' }),
  invitedByUserId: uuid('invited_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  acceptedByUserId: uuid('accepted_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  email: varchar('email', { length: 254 }).notNull(),
  memberRole: varchar('member_role', { length: 30 }).notNull(),
  tokenHash: varchar('token_hash', { length: 64 }).notNull(),
  status: varchar('status', { length: 30 }).notNull().default('pending'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  deliveryFailedAt: timestamp('delivery_failed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check('company_invitations_email_normalized_check', sql`${t.email} = lower(btrim(${t.email}))`),
  check('company_invitations_member_role_check', sql`${t.memberRole} IN ('recruiter', 'viewer')`),
  check('company_invitations_token_hash_check', sql`${t.tokenHash} ~ '^[0-9a-f]{64}$'`),
  check('company_invitations_status_check', sql`${t.status} IN ('pending', 'accepted', 'revoked', 'expired', 'delivery_failed')`),
  check('company_invitations_expiry_check', sql`${t.expiresAt} > ${t.createdAt}`),
  check('company_invitations_terminal_timestamps_check', sql`(${t.status} = 'accepted') = (${t.acceptedAt} IS NOT NULL) AND (${t.status} = 'revoked') = (${t.revokedAt} IS NOT NULL) AND (${t.status} = 'delivery_failed') = (${t.deliveryFailedAt} IS NOT NULL)`),
  uniqueIndex('company_invitations_token_hash_uq').on(t.tokenHash),
  uniqueIndex('company_invitations_one_pending_per_email_uq').on(t.companyId, t.email).where(sql`${t.status} = 'pending'`),
  index('company_invitations_company_created_idx').on(t.companyId, t.createdAt),
  index('company_invitations_pending_expiry_idx').on(t.expiresAt).where(sql`${t.status} = 'pending'`),
]);

export const companyOwnershipTransfers = pgTable('company_ownership_transfers', {
  id: uuid('id').defaultRandom().primaryKey(),
  companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'restrict' }),
  fromOwnerUserId: uuid('from_owner_user_id').references(() => users.id, { onDelete: 'set null' }),
  toUserId: uuid('to_user_id').references(() => users.id, { onDelete: 'set null' }),
  targetEmail: varchar('target_email', { length: 254 }).notNull(),
  formerOwnerRole: varchar('former_owner_role', { length: 30 }).notNull(),
  tokenHash: varchar('token_hash', { length: 64 }).notNull(),
  status: varchar('status', { length: 30 }).notNull().default('pending'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  deliveryFailedAt: timestamp('delivery_failed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check('company_ownership_transfers_email_normalized_check', sql`${t.targetEmail} = lower(btrim(${t.targetEmail}))`),
  check('company_ownership_transfers_former_role_check', sql`${t.formerOwnerRole} IN ('recruiter', 'viewer')`),
  check('company_ownership_transfers_token_hash_check', sql`${t.tokenHash} ~ '^[0-9a-f]{64}$'`),
  check('company_ownership_transfers_status_check', sql`${t.status} IN ('pending', 'accepted', 'revoked', 'expired', 'delivery_failed')`),
  check('company_ownership_transfers_expiry_check', sql`${t.expiresAt} > ${t.createdAt}`),
  check('company_ownership_transfers_terminal_timestamps_check', sql`(${t.status} = 'accepted') = (${t.acceptedAt} IS NOT NULL) AND (${t.status} = 'revoked') = (${t.revokedAt} IS NOT NULL) AND (${t.status} = 'delivery_failed') = (${t.deliveryFailedAt} IS NOT NULL)`),
  uniqueIndex('company_ownership_transfers_token_hash_uq').on(t.tokenHash),
  uniqueIndex('company_ownership_transfers_one_pending_per_company_uq').on(t.companyId).where(sql`${t.status} = 'pending'`),
  uniqueIndex('company_ownership_transfers_one_pending_per_target_uq').on(t.toUserId).where(sql`${t.status} = 'pending' AND ${t.toUserId} IS NOT NULL`),
  index('company_ownership_transfers_company_created_idx').on(t.companyId, t.createdAt),
  index('company_ownership_transfers_pending_expiry_idx').on(t.expiresAt).where(sql`${t.status} = 'pending'`),
]);

export const categories = pgTable('categories', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: varchar('name', { length: 100 }).notNull(),
  slug: varchar('slug', { length: 120 }).notNull(),
  parentId: uuid('parent_id').references((): AnyPgColumn => categories.id, { onDelete: 'set null' }),
  sortOrder: integer('sort_order').notNull().default(0),
  isActive: boolean('is_active').notNull().default(true),
}, (t) => [
  uniqueIndex('categories_slug_uq').on(t.slug),
  index('categories_parent_idx').on(t.parentId, t.sortOrder),
]);

export const skills = pgTable('skills', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: varchar('name', { length: 100 }).notNull(),
  normalizedName: varchar('normalized_name', { length: 120 }).notNull(),
  categoryId: uuid('category_id').references(() => categories.id, { onDelete: 'set null' }),
  isActive: boolean('is_active').notNull().default(true),
}, (t) => [
  uniqueIndex('skills_normalized_name_uq').on(t.normalizedName),
  index('skills_category_idx').on(t.categoryId),
]);

export const candidateSkills = pgTable('candidate_skills', {
  candidateId: uuid('candidate_id').notNull().references(() => candidateProfiles.userId, { onDelete: 'cascade' }),
  skillId: uuid('skill_id').notNull().references(() => skills.id, { onDelete: 'restrict' }),
  proficiency: varchar('proficiency', { length: 20 }).notNull().default('intermediate'),
  yearsExperience: integer('years_experience'),
}, (t) => [primaryKey({ columns: [t.candidateId, t.skillId] })]);

export const jobs = pgTable('jobs', {
  id: uuid('id').defaultRandom().primaryKey(),
  companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'restrict' }),
  createdByUserId: uuid('created_by_user_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  categoryId: uuid('category_id').references(() => categories.id, { onDelete: 'set null' }),
  title: varchar('title', { length: 180 }).notNull(),
  normalizedSearch: text('normalized_search').notNull().default(''),
  slug: varchar('slug', { length: 220 }).notNull(),
  description: text('description').notNull(),
  requirements: text('requirements').notNull(),
  benefits: text('benefits'),
  employmentType: employmentType('employment_type').notNull(),
  workplaceMode: workplaceMode('workplace_mode').notNull(),
  city: varchar('city', { length: 80 }),
  province: varchar('province', { length: 80 }),
  salaryMinRial: bigint('salary_min_rial', { mode: 'number' }),
  salaryMaxRial: bigint('salary_max_rial', { mode: 'number' }),
  salaryIsNegotiable: boolean('salary_is_negotiable').notNull().default(false),
  experienceMinYears: integer('experience_min_years').notNull().default(0),
  status: jobStatus('status').notNull().default('draft'),
  publishedAt: timestamp('published_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  viewCount: integer('view_count').notNull().default(0),
  isDemo: boolean('is_demo').notNull().default(false),
  ...timestamps,
}, (t) => [
  uniqueIndex('jobs_slug_uq').on(t.slug),
  index('jobs_status_published_idx').on(t.status, t.publishedAt),
  index('jobs_status_expires_idx').on(t.status, t.expiresAt),
  index('jobs_city_type_idx').on(t.city, t.employmentType),
  index('jobs_company_status_idx').on(t.companyId, t.status),
  index('jobs_category_idx').on(t.categoryId),
]);

export const jobSkills = pgTable('job_skills', {
  jobId: uuid('job_id').notNull().references(() => jobs.id, { onDelete: 'cascade' }),
  skillId: uuid('skill_id').notNull().references(() => skills.id, { onDelete: 'restrict' }),
  isRequired: boolean('is_required').notNull().default(true),
}, (t) => [primaryKey({ columns: [t.jobId, t.skillId] })]);

export const applications = pgTable('applications', {
  id: uuid('id').defaultRandom().primaryKey(),
  jobId: uuid('job_id').notNull().references(() => jobs.id, { onDelete: 'restrict' }),
  candidateId: uuid('candidate_id').notNull().references(() => candidateProfiles.userId, { onDelete: 'restrict' }),
  coverLetter: text('cover_letter'),
  status: applicationStatus('status').notNull().default('submitted'),
  employerNote: text('employer_note'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('applications_job_candidate_uq').on(t.jobId, t.candidateId),
  index('applications_job_status_idx').on(t.jobId, t.status, t.createdAt),
  index('applications_candidate_created_idx').on(t.candidateId, t.createdAt),
]);

export const interviewAppointments = pgTable('interview_appointments', {
  id: uuid('id').defaultRandom().primaryKey(),
  applicationId: uuid('application_id').notNull().references(() => applications.id, { onDelete: 'cascade' }),
  companyId: uuid('company_id').notNull().references(() => companies.id, { onDelete: 'restrict' }),
  candidateId: uuid('candidate_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  employerId: uuid('employer_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  createdByUserId: uuid('created_by_user_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  scheduledAt: timestamp('scheduled_at', { withTimezone: true }).notNull(),
  durationMinutes: integer('duration_minutes').notNull(),
  mode: varchar('mode', { length: 20 }).notNull(),
  location: varchar('location', { length: 500 }),
  meetingUrl: varchar('meeting_url', { length: 1000 }),
  note: varchar('note', { length: 1000 }),
  status: appointmentStatus('status').notNull().default('proposed'),
  respondedAt: timestamp('responded_at', { withTimezone: true }),
  ...timestamps,
}, (t) => [
  check('interview_appointments_duration_check', sql`${t.durationMinutes} BETWEEN 15 AND 180`),
  check('interview_appointments_creator_check', sql`${t.createdByUserId} = ${t.employerId}`),
  check('interview_appointments_response_check', sql`${t.status} NOT IN ('accepted', 'declined') OR ${t.respondedAt} IS NOT NULL`),
  check('interview_appointments_mode_check', sql`${t.mode} IN ('in_person', 'video', 'phone')`),
  check('interview_appointments_location_check', sql`(${t.mode} = 'in_person' AND ${t.location} IS NOT NULL AND length(btrim(${t.location})) > 0) OR (${t.mode} <> 'in_person' AND ${t.location} IS NULL)`),
  check('interview_appointments_meeting_url_check', sql`(${t.mode} = 'video' AND ${t.meetingUrl} IS NOT NULL AND ${t.meetingUrl} ~ '^https://') OR (${t.mode} <> 'video' AND ${t.meetingUrl} IS NULL)`),
  uniqueIndex('interview_appointments_one_active_per_application_uq').on(t.applicationId).where(sql`${t.status} IN ('proposed', 'accepted')`),
  index('interview_appointments_candidate_time_idx').on(t.candidateId, t.scheduledAt, t.status),
  index('interview_appointments_company_time_idx').on(t.companyId, t.scheduledAt, t.status),
  index('interview_appointments_application_created_idx').on(t.applicationId, t.createdAt),
]);

export const savedJobs = pgTable('saved_jobs', {
  candidateId: uuid('candidate_id').notNull().references(() => candidateProfiles.userId, { onDelete: 'cascade' }),
  jobId: uuid('job_id').notNull().references(() => jobs.id, { onDelete: 'cascade' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.candidateId, t.jobId] })]);

export type SavedSearchFilters = {
  q?: string;
  city?: string;
  employmentType?: 'full_time' | 'part_time' | 'contract' | 'freelance' | 'internship';
  workplaceMode?: 'onsite' | 'hybrid' | 'remote';
  categoryId?: string;
  skillId?: string;
};

export const savedSearches = pgTable('saved_searches', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  name: varchar('name', { length: 100 }).notNull(),
  filters: jsonb('filters').$type<SavedSearchFilters>().notNull(),
  emailEnabled: boolean('email_enabled').notNull().default(true),
  lastNotifiedAt: timestamp('last_notified_at', { withTimezone: true }).notNull().defaultNow(),
  lastNotifiedJobId: uuid('last_notified_job_id'),
  notificationLeaseUntil: timestamp('notification_lease_until', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('saved_searches_user_name_uq').on(t.userId, t.name),
  index('saved_searches_user_created_idx').on(t.userId, t.createdAt),
  index('saved_searches_notification_due_idx').on(t.emailEnabled, t.notificationLeaseUntil, t.lastNotifiedAt),
]);

export const conversations = pgTable('conversations', {
  id: uuid('id').defaultRandom().primaryKey(),
  applicationId: uuid('application_id').references(() => applications.id, { onDelete: 'set null' }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const conversationMembers = pgTable('conversation_members', {
  conversationId: uuid('conversation_id').notNull().references(() => conversations.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  lastReadAt: timestamp('last_read_at', { withTimezone: true }),
}, (t) => [primaryKey({ columns: [t.conversationId, t.userId] })]);

export const messages = pgTable('messages', {
  id: uuid('id').defaultRandom().primaryKey(),
  conversationId: uuid('conversation_id').notNull().references(() => conversations.id, { onDelete: 'cascade' }),
  senderId: uuid('sender_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  body: varchar('body', { length: 5000 }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  readAt: timestamp('read_at', { withTimezone: true }),
  moderationHiddenAt: timestamp('moderation_hidden_at', { withTimezone: true }),
  moderationHiddenByUserId: uuid('moderation_hidden_by_user_id').references(() => users.id, { onDelete: 'set null' }),
}, (t) => [index('messages_conversation_created_idx').on(t.conversationId, t.createdAt)]);

export const notifications = pgTable('notifications', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  type: varchar('type', { length: 60 }).notNull(),
  title: varchar('title', { length: 180 }).notNull(),
  body: varchar('body', { length: 500 }),
  data: jsonb('data').$type<Record<string, unknown>>(),
  readAt: timestamp('read_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('notifications_user_unread_idx').on(t.userId, t.readAt, t.createdAt)]);

export const reports = pgTable('reports', {
  id: uuid('id').defaultRandom().primaryKey(),
  reporterId: uuid('reporter_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  jobId: uuid('job_id').references(() => jobs.id, { onDelete: 'restrict' }),
  companyId: uuid('company_id').references(() => companies.id, { onDelete: 'restrict' }),
  targetType: varchar('target_type', { length: 20 }).notNull(),
  targetId: uuid('target_id').notNull(),
  reason: varchar('reason', { length: 80 }).notNull(),
  details: varchar('details', { length: 2000 }),
  status: varchar('status', { length: 30 }).notNull().default('open'),
  moderationAction: varchar('moderation_action', { length: 30 }),
  moderationPreviousState: jsonb('moderation_previous_state').$type<Record<string, unknown>>(),
  resolutionNote: varchar('resolution_note', { length: 2000 }),
  reviewedByUserId: uuid('reviewed_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check('reports_target_type_check', sql`${t.targetType} IN ('job', 'company', 'profile', 'message', 'user')`),
  check('reports_target_reference_check', sql`(${t.targetType} = 'job' AND ${t.jobId} = ${t.targetId} AND ${t.companyId} IS NULL) OR (${t.targetType} = 'company' AND ${t.companyId} = ${t.targetId} AND ${t.jobId} IS NULL) OR (${t.targetType} IN ('profile', 'message', 'user') AND ${t.jobId} IS NULL AND ${t.companyId} IS NULL)`),
  check('reports_moderation_action_check', sql`${t.moderationAction} IS NULL OR ${t.moderationAction} IN ('hide_content', 'suspend_user')`),
  index('reports_status_created_idx').on(t.status, t.createdAt),
  index('reports_target_created_idx').on(t.targetType, t.targetId, t.createdAt),
]);

export const reportAppeals = pgTable('report_appeals', {
  id: uuid('id').defaultRandom().primaryKey(),
  reportId: uuid('report_id').notNull().references(() => reports.id, { onDelete: 'restrict' }),
  appellantUserId: uuid('appellant_user_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  reason: varchar('reason', { length: 2000 }).notNull(),
  status: varchar('status', { length: 20 }).notNull().default('open'),
  decisionNote: varchar('decision_note', { length: 2000 }),
  reviewedByUserId: uuid('reviewed_by_user_id').references(() => users.id, { onDelete: 'set null' }),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  ...timestamps,
}, (t) => [
  check('report_appeals_reason_check', sql`length(btrim(${t.reason})) BETWEEN 10 AND 2000`),
  check('report_appeals_status_check', sql`${t.status} IN ('open', 'accepted', 'rejected')`),
  uniqueIndex('report_appeals_one_open_per_report_uq').on(t.reportId).where(sql`${t.status} = 'open'`),
  index('report_appeals_status_created_idx').on(t.status, t.createdAt),
]);

export const auditLogs = pgTable('audit_logs', {
  id: uuid('id').defaultRandom().primaryKey(),
  actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
  action: varchar('action', { length: 100 }).notNull(),
  entityType: varchar('entity_type', { length: 80 }).notNull(),
  entityId: uuid('entity_id'),
  metadata: jsonb('metadata').$type<Record<string, unknown>>(),
  ipAddress: varchar('ip_address', { length: 64 }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('audit_logs_entity_idx').on(t.entityType, t.entityId, t.createdAt)]);

export const supportTickets = pgTable('support_tickets', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  subject: varchar('subject', { length: 180 }).notNull(),
  body: varchar('body', { length: 5000 }).notNull(),
  status: varchar('status', { length: 30 }).notNull().default('open'),
  priority: varchar('priority', { length: 20 }).notNull().default('normal'),
  assignedToUserId: uuid('assigned_to_user_id').references(() => users.id, { onDelete: 'set null' }),
  ...timestamps,
}, (t) => [
  index('support_tickets_status_created_idx').on(t.status, t.createdAt),
  index('support_tickets_assignee_status_created_idx').on(t.assignedToUserId, t.status, t.createdAt),
]);

export const supportTicketMessages = pgTable('support_ticket_messages', {
  id: uuid('id').defaultRandom().primaryKey(),
  ticketId: uuid('ticket_id').notNull().references(() => supportTickets.id, { onDelete: 'restrict' }),
  authorUserId: uuid('author_user_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  authorType: varchar('author_type', { length: 16 }).notNull(),
  body: varchar('body', { length: 5000 }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check('support_ticket_messages_author_type_check', sql`${t.authorType} in ('customer', 'support', 'admin')`),
  index('support_ticket_messages_ticket_created_idx').on(t.ticketId, t.createdAt, t.id),
]);

export const userMfa = pgTable('user_mfa', {
  userId: uuid('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  secretCiphertext: text('secret_ciphertext'),
  pendingSecretCiphertext: text('pending_secret_ciphertext'),
  enabledAt: timestamp('enabled_at', { withTimezone: true }),
  lastTotpCounter: bigint('last_totp_counter', { mode: 'number' }).notNull().default(-1),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('user_mfa_enabled_idx').on(t.enabledAt)]);

export const mfaLoginChallenges = pgTable('mfa_login_challenges', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  activeRole: userRole('active_role').notNull(),
  purpose: varchar('purpose', { length: 16 }).notNull(),
  tokenHash: varchar('token_hash', { length: 64 }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  consumedAt: timestamp('consumed_at', { withTimezone: true }),
  attempts: integer('attempts').notNull().default(0),
  userAgent: text('user_agent'),
  ipAddress: varchar('ip_address', { length: 64 }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('mfa_login_challenges_token_hash_uq').on(t.tokenHash),
  index('mfa_login_challenges_user_expiry_idx').on(t.userId, t.expiresAt),
  index('mfa_login_challenges_expires_idx').on(t.expiresAt),
]);


export const deletionRequests = pgTable('deletion_requests', {
  id: uuid('id').defaultRandom().primaryKey(),
  subjectType: varchar('subject_type', { length: 16 }).notNull(),
  subjectId: uuid('subject_id').notNull(),
  requestedByUserId: uuid('requested_by_user_id').notNull().references(() => users.id, { onDelete: 'restrict' }),
  status: varchar('status', { length: 24 }).notNull().default('requested'),
  reasonCode: varchar('reason_code', { length: 32 }),
  requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
  scheduledFor: timestamp('scheduled_for', { withTimezone: true }).notNull(),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  holdCode: varchar('hold_code', { length: 32 }),
  failureCode: varchar('failure_code', { length: 32 }),
  attemptCount: integer('attempt_count').notNull().default(0),
  leaseOwner: varchar('lease_owner', { length: 128 }),
  leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
  version: integer('version').notNull().default(1),
  ...timestamps,
}, (t) => [
  check('deletion_requests_subject_type_check', sql`${t.subjectType} IN ('user', 'company')`),
  check('deletion_requests_status_check', sql`${t.status} IN ('requested', 'cooling_off', 'queued', 'purging', 'completed', 'cancelled', 'on_hold', 'retryable_failure')`),
  check('deletion_requests_reason_code_check', sql`${t.reasonCode} IS NULL OR ${t.reasonCode} IN ('user_requested', 'company_closed', 'duplicate_account', 'other')`),
  check('deletion_requests_hold_code_check', sql`${t.holdCode} IS NULL OR ${t.holdCode} IN ('legal_review', 'open_case', 'ownership_conflict', 'retention_review', 'manual_review')`),
  check('deletion_requests_failure_code_check', sql`${t.failureCode} IS NULL OR ${t.failureCode} IN ('database_error', 'storage_error', 'reference_conflict', 'verification_failed', 'unknown')`),
  check('deletion_requests_schedule_check', sql`${t.scheduledFor} >= ${t.requestedAt}`),
  check('deletion_requests_completion_check', sql`(${t.status} = 'completed') = (${t.completedAt} IS NOT NULL)`),
  check('deletion_requests_cancellation_check', sql`(${t.status} = 'cancelled') = (${t.cancelledAt} IS NOT NULL)`),
  check('deletion_requests_attempt_count_check', sql`${t.attemptCount} >= 0 AND ${t.version} > 0`),
  check('deletion_requests_lease_check', sql`(${t.leaseOwner} IS NULL) = (${t.leaseExpiresAt} IS NULL)`),
  uniqueIndex('deletion_requests_one_active_subject_uq').on(t.subjectType, t.subjectId)
    .where(sql`${t.status} IN ('requested', 'cooling_off', 'queued', 'purging', 'on_hold', 'retryable_failure')`),
  index('deletion_requests_queue_idx').on(t.status, t.scheduledFor, t.createdAt),
  index('deletion_requests_requester_idx').on(t.requestedByUserId, t.createdAt),
  index('deletion_requests_lease_expiry_idx').on(t.leaseExpiresAt),
]);

export const deletionHoldReviews = pgTable('deletion_hold_reviews', {
  id: uuid('id').defaultRandom().primaryKey(),
  deletionRequestId: uuid('deletion_request_id').notNull()
    .references(() => deletionRequests.id, { onDelete: 'restrict' }),
  reviewerUserId: uuid('reviewer_user_id').notNull()
    .references(() => users.id, { onDelete: 'restrict' }),
  action: varchar('action', { length: 16 }).notNull(),
  holdCode: varchar('hold_code', { length: 32 }).notNull(),
  rationale: text('rationale').notNull(),
  evidenceReference: varchar('evidence_reference', { length: 512 }).notNull(),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check('deletion_hold_reviews_action_check', sql`${t.action} IN ('confirm_hold', 'escalate')`),
  check('deletion_hold_reviews_hold_code_check', sql`${t.holdCode} IN ('legal_review', 'open_case', 'ownership_conflict', 'retention_review', 'manual_review')`),
  check('deletion_hold_reviews_rationale_check', sql`char_length(btrim(${t.rationale})) BETWEEN 20 AND 4000`),
  check('deletion_hold_reviews_evidence_reference_check', sql`char_length(btrim(${t.evidenceReference})) BETWEEN 1 AND 512`),
  index('deletion_hold_reviews_request_time_idx').on(t.deletionRequestId, t.reviewedAt, t.id),
  index('deletion_hold_reviews_reviewer_time_idx').on(t.reviewerUserId, t.reviewedAt),
]);

export const deletionHoldReviewAttestations = pgTable('deletion_hold_review_attestations', {
  id: uuid('id').defaultRandom().primaryKey(),
  reviewId: uuid('review_id').notNull()
    .references(() => deletionHoldReviews.id, { onDelete: 'restrict' }),
  deletionRequestId: uuid('deletion_request_id').notNull()
    .references(() => deletionRequests.id, { onDelete: 'restrict' }),
  attesterUserId: uuid('attester_user_id').notNull()
    .references(() => users.id, { onDelete: 'restrict' }),
  attesterAuthorityId: varchar('attester_authority_id', { length: 128 }).notNull(),
  keyId: varchar('key_id', { length: 128 }).notNull(),
  reviewRecordSha256: varchar('review_record_sha256', { length: 64 }).notNull(),
  signatureBase64: text('signature_base64').notNull(),
  attestationHash: varchar('attestation_hash', { length: 64 }).notNull(),
  attestedAt: timestamp('attested_at', { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('deletion_hold_review_attestations_review_attester_uq').on(t.reviewId, t.attesterUserId),
  index('deletion_hold_review_attestations_request_time_idx').on(t.deletionRequestId, t.attestedAt, t.id),
  index('deletion_hold_review_attestations_attester_time_idx').on(t.attesterUserId, t.attestedAt),
]);

export const deletionGovernancePolicyEvaluations = pgTable('deletion_governance_policy_evaluations', {
  id: uuid('id').defaultRandom().primaryKey(),
  deletionRequestId: uuid('deletion_request_id').notNull()
    .references(() => deletionRequests.id, { onDelete: 'restrict' }),
  actorUserId: uuid('actor_user_id').notNull()
    .references(() => users.id, { onDelete: 'restrict' }),
  actorGovernanceRole: varchar('actor_governance_role', { length: 64 }).notNull(),
  action: varchar('action', { length: 64 }).notNull(),
  policyVersion: varchar('policy_version', { length: 64 }).notNull(),
  decision: varchar('decision', { length: 8 }).notNull(),
  reasonCodes: jsonb('reason_codes').notNull().default([]),
  actorMfaVerified: boolean('actor_mfa_verified').notNull(),
  evaluatedAt: timestamp('evaluated_at', { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check('deletion_governance_policy_evaluations_decision_check', sql`${t.decision} IN ('allow', 'deny')`),
  check('deletion_governance_policy_evaluations_reason_codes_check', sql`jsonb_typeof(${t.reasonCodes}) = 'array'`),
  check('deletion_governance_policy_evaluations_policy_version_check', sql`char_length(btrim(${t.policyVersion})) BETWEEN 1 AND 64`),
  index('deletion_governance_policy_evaluations_request_time_idx').on(t.deletionRequestId, t.evaluatedAt, t.id),
  index('deletion_governance_policy_evaluations_actor_time_idx').on(t.actorUserId, t.evaluatedAt),
  index('deletion_governance_policy_evaluations_decision_time_idx').on(t.decision, t.evaluatedAt),
]);

export const deletionApprovalReplayTombstones = pgTable('deletion_approval_replay_tombstones', {
  id: uuid('id').defaultRandom().primaryKey(),
  reservationId: uuid('reservation_id').notNull(),
  deletionRequestId: uuid('deletion_request_id').notNull()
    .references(() => deletionRequests.id, { onDelete: 'restrict' }),
  approvalId: uuid('approval_id').notNull(),
  requestVersion: integer('request_version').notNull(),
  approvalHash: varchar('approval_hash', { length: 64 }).notNull(),
  nonceHash: varchar('nonce_hash', { length: 64 }).notNull(),
  reservedAt: timestamp('reserved_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  check('deletion_approval_replay_tombstones_request_version_check', sql`${t.requestVersion} > 0`),
  check('deletion_approval_replay_tombstones_approval_hash_check', sql`${t.approvalHash} ~ '^[0-9a-f]{64}
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  codeHash: varchar('code_hash', { length: 64 }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('mfa_recovery_codes_user_hash_uq').on(t.userId, t.codeHash),
  index('mfa_recovery_codes_user_used_idx').on(t.userId, t.usedAt),
]);
`),
  check('deletion_approval_replay_tombstones_nonce_hash_check', sql`${t.nonceHash} ~ '^[0-9a-f]{64}
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  codeHash: varchar('code_hash', { length: 64 }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('mfa_recovery_codes_user_hash_uq').on(t.userId, t.codeHash),
  index('mfa_recovery_codes_user_used_idx').on(t.userId, t.usedAt),
]);
`),
  uniqueIndex('deletion_approval_replay_tombstones_request_nonce_uq').on(t.deletionRequestId, t.nonceHash),
  uniqueIndex('deletion_approval_replay_tombstones_approval_hash_uq').on(t.approvalHash),
  uniqueIndex('deletion_approval_replay_tombstones_approval_id_uq').on(t.approvalId),
  uniqueIndex('deletion_approval_replay_tombstones_reservation_id_uq').on(t.reservationId),
  index('deletion_approval_replay_tombstones_request_time_idx').on(t.deletionRequestId, t.reservedAt, t.id),
]);

export const mfaRecoveryCodes = pgTable('mfa_recovery_codes', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  codeHash: varchar('code_hash', { length: 64 }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('mfa_recovery_codes_user_hash_uq').on(t.userId, t.codeHash),
  index('mfa_recovery_codes_user_used_idx').on(t.userId, t.usedAt),
]);
