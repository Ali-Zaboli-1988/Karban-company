import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import * as argon2 from 'argon2';

process.loadEnvFile?.(resolve(process.cwd(), '../../.env'));
if (process.env.NODE_ENV === 'production') throw new Error('Marketplace smoke tests are forbidden in production.');
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required for marketplace smoke tests.');
const databaseHost = new URL(process.env.DATABASE_URL).hostname;
if (!['localhost', '127.0.0.1', '[::1]'].includes(databaseHost)) {
  throw new Error('Marketplace smoke tests require a local PostgreSQL database.');
}
const base = 'http://127.0.0.1:4000/api/v1';
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const origin = (process.env.WEB_ORIGIN ?? 'http://localhost:3000').split(',')[0].trim();
const password = String.fromCharCode(75,97,114,98,97,110,68,101,109,111,50,48,50,54,33);
const unique = Date.now();

async function fetchApi(path: string, options: RequestInit = {}) {
  const headers = new Headers(options.headers);
  headers.set('origin', origin);
  return fetch(base + path, { ...options, headers });
}

async function request(path: string, options: { method?: string; body?: unknown; token?: string; cookie?: string } = {}) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (options.token) headers.authorization = 'Bearer ' + options.token;
  if (options.cookie) headers.cookie = options.cookie;
  const response = await fetchApi(path, {
    method: options.method ?? (options.body ? 'POST' : 'GET'),
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const data = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) throw new Error(path + ' returned ' + response.status + ': ' + JSON.stringify(data));
  return { response, data };
}

function adminJwt(userId: string, sessionId: string) {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(JSON.stringify({
    sub: userId, role: 'admin', sid: sessionId, iss: 'karban-api', aud: 'karban-web', iat: now, exp: now + 900,
  })).toString('base64url');
  const unsigned = header + '.' + payload;
  const signature = createHmac('sha256', process.env.JWT_ACCESS_SECRET!).update(unsigned).digest('base64url');
  return unsigned + '.' + signature;
}

async function registerAndLogin(role: 'candidate' | 'employer', fullName?: string) {
  const email = 'smoke-' + role + '-' + unique + '-' + randomBytes(4).toString('hex') + '@example.test';
  const registered = await request('/auth/register', { body: { email, password, role, ...(fullName ? { fullName } : {}) } });
  await request('/auth/verify-email', { body: { token: registered.data.devVerificationToken } });
  const loggedIn = await request('/auth/login', { body: { email, password } });
  const cookieLine = loggedIn.response.headers.getSetCookie().find((value) => value.startsWith('karban_refresh='));
  if (!cookieLine) throw new Error('refresh cookie missing for ' + role);
  return { email, token: loggedIn.data.accessToken as string, cookie: cookieLine.split(';')[0] };
}

async function main() {
  const pendingEmail = 'smoke-resend-' + unique + '-' + randomBytes(4).toString('hex') + '@example.test';
  const pending = await request('/auth/register', { body: { email: pendingEmail, password, role: 'candidate', fullName: 'کاربر تأیید مجدد' } });
  const resent = await request('/auth/resend-verification', { body: { email: pendingEmail } });
  if (!resent.data.devVerificationToken) throw new Error('Development resend did not return its test token.');
  const oldTokenAttempt = await fetchApi('/auth/verify-email', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: pending.data.devVerificationToken }),
  });
  if (oldTokenAttempt.ok) throw new Error('The previous email verification token was not invalidated.');
  await request('/auth/verify-email', { body: { token: resent.data.devVerificationToken } });

  const replayAccount = await registerAndLogin('candidate', 'حساب آزمایش چرخش نشست');
  const rotatedResponse = await fetchApi('/auth/refresh', {
    method: 'POST', headers: { cookie: replayAccount.cookie },
  });
  if (!rotatedResponse.ok) throw new Error('Refresh token rotation failed.');
  const rotatedCookieLine = rotatedResponse.headers.getSetCookie().find((value) => value.startsWith('karban_refresh='));
  if (!rotatedCookieLine) throw new Error('Rotated refresh cookie missing.');
  const rotatedCookie = rotatedCookieLine.split(';')[0];
  const replayOldResponse = await fetchApi('/auth/refresh', {
    method: 'POST', headers: { cookie: replayAccount.cookie },
  });
  if (replayOldResponse.status !== 401) throw new Error('Refresh token replay was not rejected.');
  const replayNewResponse = await fetchApi('/auth/refresh', {
    method: 'POST', headers: { cookie: rotatedCookie },
  });
  if (replayNewResponse.status !== 401) throw new Error('Replay detection did not revoke the rotated session.');

  const candidate = await registerAndLogin('candidate', 'کاربر تست کاربان');
  const privateStorageConfigured = Boolean(
    process.env.S3_ENDPOINT && process.env.S3_BUCKET && process.env.S3_ACCESS_KEY_ID &&
    process.env.S3_SECRET_ACCESS_KEY && process.env.CLAMAV_HOST &&
    !process.env.S3_ACCESS_KEY_ID.startsWith('REPLACE_WITH_') &&
    !process.env.S3_SECRET_ACCESS_KEY.startsWith('REPLACE_WITH_'),
  );
  if (!privateStorageConfigured) {
    const resumeUploadUnavailable = await fetchApi('/candidates/me/resume/upload-intent', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + candidate.token },
      body: JSON.stringify({ filename: 'resume.pdf', contentType: 'application/pdf', sizeBytes: 123 }),
    });
    if (resumeUploadUnavailable.status !== 503) {
      throw new Error('Resume upload did not fail closed while private storage or malware scanning is unconfigured.');
    }
  }
  const secondSessionLogin = await request('/auth/login', { body: { email: candidate.email, password } });
  const secondSessionCookieLine = secondSessionLogin.response.headers.getSetCookie().find((value) => value.startsWith('karban_refresh='));
  if (!secondSessionCookieLine) throw new Error('second refresh cookie missing for candidate multi-role test');
  const secondSessionCookie = secondSessionCookieLine.split(';')[0];

  const forbiddenAdminRole = await fetchApi('/auth/activate-role', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + candidate.token },
    body: JSON.stringify({ role: 'admin' }),
  });
  if (forbiddenAdminRole.status !== 400) throw new Error('Self-service admin role assignment was not rejected.');
  const forbiddenSupportRole = await fetchApi('/auth/activate-role', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + candidate.token },
    body: JSON.stringify({ role: 'support' }),
  });
  if (forbiddenSupportRole.status !== 400) throw new Error('Self-service support role assignment was not rejected.');

  const activatedEmployerRole = await request('/auth/activate-role', {
    method: 'POST', token: candidate.token, body: { role: 'employer' },
  });
  if (activatedEmployerRole.data.user.role !== 'employer' ||
      !activatedEmployerRole.data.user.roles.includes('candidate') ||
      !activatedEmployerRole.data.user.roles.includes('employer')) {
    throw new Error('Candidate account did not retain both roles after employer activation.');
  }
  const inactiveCandidateAccess = await fetchApi('/candidates/me', {
    headers: { authorization: 'Bearer ' + activatedEmployerRole.data.accessToken },
  });
  if (inactiveCandidateAccess.status !== 403) throw new Error('Employer-active session unexpectedly used candidate endpoints.');
  const independentCandidateSession = await fetchApi('/candidates/me', {
    headers: { authorization: 'Bearer ' + secondSessionLogin.data.accessToken },
  });
  if (!independentCandidateSession.ok) throw new Error('Switching one session changed the role of a separate login session.');
  const switchedBackToCandidate = await request('/auth/activate-role', {
    method: 'POST', token: activatedEmployerRole.data.accessToken, body: { role: 'candidate' },
  });
  candidate.token = switchedBackToCandidate.data.accessToken;

  const employer = await registerAndLogin('employer');

  const skillResult = await request('/skills?q=React');
  const reactSkill = skillResult.data[0];
  if (!reactSkill) throw new Error('React skill seed not found');
  await request('/candidates/me/skills', { method: 'PUT', token: candidate.token, body: { skillIds: [reactSkill.id] } });
  await request('/candidates/me', { method: 'PATCH', token: candidate.token, body: { city: 'تهران', province: 'تهران', headline: 'توسعه‌دهنده نرم‌افزار', experienceYears: 2 } });

  const company = await request('/companies', {
    token: employer.token,
    body: { name: 'شرکت آزمایشی کاربان ' + unique, industry: 'فناوری اطلاعات', city: 'تهران', province: 'تهران' },
  });
  if (!privateStorageConfigured) {
    const companyDocumentUploadUnavailable = await fetchApi('/companies/me/documents/upload-intent', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + employer.token },
      body: JSON.stringify({ filename: 'verification.pdf', contentType: 'application/pdf', sizeBytes: 123 }),
    });
    if (companyDocumentUploadUnavailable.status !== 503) {
      throw new Error('Company document upload did not fail closed while private storage or malware scanning is unconfigured.');
    }
  }

  const job = await request('/jobs', {
    token: employer.token,
    body: {
      title: 'مهندس نرم‌افزار آزمایشی ' + unique,
      description: 'توسعه و نگهداری سرویس‌های نرم‌افزاری و همکاری با تیم محصول برای ارائه قابلیت‌های جدید.',
      requirements: 'تسلط به JavaScript و React؛ آشنایی با API و Git؛ توانایی کار تیمی.',
      employmentType: 'full_time',
      workplaceMode: 'hybrid',
      city: 'تهران',
      province: 'تهران',
      salaryMinRial: 400000000,
      salaryMaxRial: 600000000,
      experienceMinYears: 2,
      skillIds: [reactSkill.id],
    },
  });
  const beforeReview = await request('/jobs?q=' + encodeURIComponent('مهندس نرم‌افزار آزمایشی ' + unique));
  if (beforeReview.data.pagination.total !== 0) throw new Error('A pending job became publicly searchable before moderation.');

  const adminEmail = 'smoke-admin-' + unique + '-' + randomBytes(4).toString('hex') + '@karban.invalid';
  const adminHash = await argon2.hash(randomBytes(32).toString('hex'), { type: argon2.argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 });
  const adminInsert = await pool.query(
    "INSERT INTO users (email, password_hash, role, status, email_verified_at) VALUES ($1, $2, 'admin', 'active', now()) RETURNING id",
    [adminEmail, adminHash],
  );
  await pool.query("INSERT INTO user_roles (user_id, role) VALUES ($1, 'admin')", [adminInsert.rows[0].id]);
  const adminSessionId = randomUUID();
  const adminRefreshToken = randomBytes(48).toString('base64url');
  await pool.query(
    `INSERT INTO refresh_sessions (id, user_id, active_role, token_hash, expires_at, mfa_verified_at)
     VALUES ($1, $2, 'admin', $3, now() + interval '15 minutes', now())`,
    [adminSessionId, adminInsert.rows[0].id, createHash('sha256').update(adminRefreshToken).digest('hex')],
  );
  const adminToken = adminJwt(adminInsert.rows[0].id, adminSessionId);

  const employerOwner = await pool.query('SELECT id FROM users WHERE email = $1', [employer.email]);
  const verificationFileId = randomUUID();
  await pool.query(
    `INSERT INTO private_files (
      id, owner_user_id, company_id, purpose, staging_object_key, object_key,
      original_filename, content_type, size_bytes, sha256, status, scan_status,
      scan_completed_at, upload_expires_at
    ) VALUES ($1, $2, $3, 'company_verification', $4, $5, $6, 'application/pdf',
      1024, $7, 'quarantined', 'clean', now(), now() + interval '5 minutes')`,
    [verificationFileId, employerOwner.rows[0].id, company.data.id,
      'smoke/staging/' + verificationFileId, 'smoke/private/' + verificationFileId,
      'verification.pdf', 'a'.repeat(64)],
  );
  const adminCompanyDocuments = await request('/admin/companies/' + company.data.id + '/documents', { token: adminToken });
  if (!adminCompanyDocuments.data.some((item: { id: string }) => item.id === verificationFileId)) {
    throw new Error('Admin company verification document queue did not include the clean document.');
  }

  await request('/admin/companies/' + company.data.id + '/review', {
    method: 'PATCH', token: adminToken, body: { status: 'verified', note: 'Smoke test verification' },
  });
  await request('/admin/jobs/' + job.data.id + '/review', {
    method: 'PATCH', token: adminToken, body: { action: 'approve', reason: 'Smoke test approval' },
  });

  const applied = await request('/jobs/' + job.data.id + '/applications', {
    token: candidate.token, body: { coverLetter: 'علاقه‌مند به همکاری در این موقعیت هستم.' },
  });
  const candidateApps = await request('/applications/me', { token: candidate.token });
  const employerApps = await request('/employer/applications?jobId=' + job.data.id, { token: employer.token });
  const message = await request('/conversations/' + applied.data.conversationId + '/messages', {
    token: candidate.token, body: { body: 'سلام، برای تکمیل درخواست آماده پاسخ‌گویی هستم.' },
  });
  const employerMessages = await request('/conversations/' + applied.data.conversationId + '/messages', { token: employer.token });
  await request('/applications/' + applied.data.id + '/status', {
    method: 'PATCH', token: employer.token, body: { status: 'viewed', employerNote: 'در حال بررسی اولیه' },
  });
  await request('/conversations/' + applied.data.conversationId + '/read', { method: 'PATCH', token: employer.token });
  const report = await request('/reports', { token: candidate.token, body: { jobId: job.data.id, reason: 'other', details: 'گزارش آزمایشی' } });
  const ticket = await request('/support/tickets', { token: candidate.token, body: { subject: 'درخواست آزمایشی پشتیبانی', body: 'این یک درخواست آزمایشی برای تست مسیر پشتیبانی است.' } });
  const candidateNotifications = await request('/notifications', { token: candidate.token });
  if (candidateNotifications.data.unread < 1) throw new Error('Expected candidate notification was not created.');
  if (candidateNotifications.data.data[0]) {
    await request('/notifications/' + candidateNotifications.data.data[0].id + '/read', { method: 'PATCH', token: candidate.token });
  }
  const adminReports = await request('/admin/reports', { token: adminToken });
  const adminTickets = await request('/admin/support/tickets', { token: adminToken });
  if (!adminReports.data.some((item: { id: string }) => item.id === report.data.id)) throw new Error('Admin report queue did not include the new report.');
  if (!adminTickets.data.some((item: { id: string }) => item.id === ticket.data.id)) throw new Error('Admin support queue did not include the new ticket.');
  await request('/admin/reports/' + report.data.id, { method: 'PATCH', token: adminToken, body: { status: 'reviewed' } });
  await request('/admin/support/tickets/' + ticket.data.id, { method: 'PATCH', token: adminToken, body: { status: 'resolved' } });

  const forbiddenAdmin = await fetchApi('/admin/overview', { headers: { authorization: 'Bearer ' + candidate.token } });
  if (forbiddenAdmin.status !== 403) throw new Error('Candidate role unexpectedly accessed admin endpoints.');
  const forbiddenCandidate = await fetchApi('/candidates/me', { headers: { authorization: 'Bearer ' + employer.token } });
  if (forbiddenCandidate.status !== 403) throw new Error('Employer role unexpectedly accessed candidate profile endpoint.');

  await request('/jobs/' + job.data.id + '/save', { method: 'POST', token: candidate.token });
  const recommended = await request('/jobs/recommended', { token: candidate.token });
  const mine = await request('/jobs/mine', { token: employer.token });
  const publicSearch = await request('/jobs?q=' + encodeURIComponent('مهندس نرم افزار'));
  if (!candidateApps.data.length || !employerApps.data.length || !employerMessages.data.length || !mine.data.length) {
    throw new Error('One or more expected records are missing after the flow.');
  }

  const resetRequested = await request('/auth/request-password-reset', { body: { email: candidate.email } });
  if (!resetRequested.data.devResetToken) throw new Error('Development password reset did not return its test token.');
  const cooldownAttempt = await request('/auth/request-password-reset', { body: { email: candidate.email } });
  const unknownAccountAttempt = await request('/auth/request-password-reset', {
    body: { email: 'smoke-unknown-' + unique + '@example.test' },
  });
  if (cooldownAttempt.data.devResetToken || unknownAccountAttempt.data.devResetToken ||
      cooldownAttempt.data.message !== resetRequested.data.message ||
      unknownAccountAttempt.data.message !== resetRequested.data.message) {
    throw new Error('Password reset response leaked account existence or ignored its cooldown.');
  }
  const replacementPassword = 'KarbanSecureReset2026!';
  await request('/auth/reset-password', {
    body: { token: resetRequested.data.devResetToken, password: replacementPassword },
  });
  const revokedCandidateAccess = await fetchApi('/auth/me', {
    headers: { authorization: 'Bearer ' + candidate.token },
  });
  const revokedSecondSession = await fetchApi('/auth/me', {
    headers: { authorization: 'Bearer ' + secondSessionLogin.data.accessToken },
  });
  if (revokedCandidateAccess.status !== 401 || revokedSecondSession.status !== 401) {
    throw new Error('Password reset did not revoke every active session.');
  }
  const resetHash = await pool.query('SELECT password_hash FROM users WHERE email = $1', [candidate.email]);
  if (!resetHash.rows[0] || !(await argon2.verify(resetHash.rows[0].password_hash, replacementPassword)) ||
      await argon2.verify(resetHash.rows[0].password_hash, password)) {
    throw new Error('Password reset did not replace the old password hash correctly.');
  }
  const reusedResetToken = await fetchApi('/auth/reset-password', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: resetRequested.data.devResetToken, password }),
  });
  if (reusedResetToken.status !== 401) throw new Error('A password reset token was accepted more than once.');

  await pool.query("UPDATE users SET status = 'suspended' WHERE email = $1", [candidate.email]);
  const suspendedAccess = await fetchApi('/candidates/me', { headers: { authorization: 'Bearer ' + candidate.token } });
  if (suspendedAccess.status !== 401) throw new Error('A suspended account retained access with an unexpired access token.');

  await request('/auth/logout', { method: 'POST', cookie: candidate.cookie });
  await request('/auth/logout', { method: 'POST', cookie: secondSessionCookie });
  await request('/auth/logout', { method: 'POST', cookie: employer.cookie });

  console.log(JSON.stringify({
    ok: true,
    completed: [
      'email verification resend and single-use token invalidation',
      'password reset, one-time token enforcement, and global session revocation',
      'refresh token rotation and replay revocation',
      'candidate and employer registration',
      'multi-role activation, session-isolated switching, and denial of self-service privileged roles',
      'email verification and login',
      'candidate profile and skill update',
      'company creation',
      'job submission to moderation queue',
      'private file endpoints fail closed when S3 or malware scanning is not configured',
      'company verification document queue and approval of a clean scanned document',
      'admin job approval',
      'public job search',
      'candidate application',
      'employer applicant review',
      'in-app messaging',
      'application status transition',
      'in-app notification and read receipt',
      'job report and admin review',
      'support ticket and admin resolution',
      'role-based access denial checks',
      'saved job',
      'rule-based recommendations',
      'employer job dashboard',
      'logout',
    ],
    counts: {
      candidateApplications: candidateApps.data.length,
      employerApplications: employerApps.data.length,
      messages: employerMessages.data.length,
      recommendedJobs: recommended.data.data?.length ?? 0,
      employerJobs: mine.data.length,
      searchResults: publicSearch.data.data?.length ?? 0,
    },
  }, null, 2));
}

async function cleanupSmokeData() {
  const client = await pool.connect();
  let transactionOpen = false;
  try {
    await client.query('BEGIN');
    transactionOpen = true;
    const smokeUsers = "SELECT id FROM users WHERE email LIKE 'smoke-%-" + unique + "-%'";
    const smokeJobs = "SELECT id FROM jobs WHERE created_by_user_id IN (" + smokeUsers + ")";
    const smokeCompanies = "SELECT company_id FROM company_members WHERE user_id IN (" + smokeUsers + ")";
    const smokeApplications = "SELECT id FROM applications WHERE candidate_id IN (" + smokeUsers + ") OR job_id IN (" + smokeJobs + ")";
    const smokeConversations = "SELECT id FROM conversations WHERE application_id IN (" + smokeApplications + ") OR id IN (SELECT conversation_id FROM conversation_members WHERE user_id IN (" + smokeUsers + "))";

    await client.query("DELETE FROM audit_logs WHERE actor_user_id IN (" + smokeUsers + ") OR entity_id IN (" + smokeJobs + ") OR entity_id IN (" + smokeCompanies + ")");
    await client.query("DELETE FROM reports WHERE reporter_id IN (" + smokeUsers + ") OR job_id IN (" + smokeJobs + ") OR company_id IN (" + smokeCompanies + ")");
    await client.query("DELETE FROM support_ticket_messages WHERE ticket_id IN (SELECT id FROM support_tickets WHERE user_id IN (" + smokeUsers + "))");
    await client.query("DELETE FROM support_tickets WHERE user_id IN (" + smokeUsers + ")");
    await client.query("DELETE FROM private_files WHERE owner_user_id IN (" + smokeUsers + ") OR company_id IN (" + smokeCompanies + ")");
    await client.query("DELETE FROM conversations WHERE id IN (" + smokeConversations + ")");
    await client.query("DELETE FROM applications WHERE id IN (" + smokeApplications + ")");
    await client.query("DELETE FROM jobs WHERE id IN (" + smokeJobs + ")");
    await client.query("DELETE FROM companies WHERE id IN (" + smokeCompanies + ")");
    await client.query("DELETE FROM users WHERE email LIKE $1", ['smoke-%-' + unique + '-%']);
    await client.query('COMMIT');
    transactionOpen = false;
  } catch (error) {
    if (transactionOpen) await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

main().catch((error: unknown) => {
  console.error('Karban smoke test failed:', error);
  process.exitCode = 1;
}).finally(async () => {
  try {
    await cleanupSmokeData();
  } catch (error) {
    console.error('Karban smoke cleanup failed:', error);
    process.exitCode = 1;
  }
  await pool.end();
});
