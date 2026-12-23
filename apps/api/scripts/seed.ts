import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { count, eq, inArray } from 'drizzle-orm';
import * as argon2 from 'argon2';
import * as schema from '../src/database/schema.js';
import { normalizePersian } from '../src/jobs/jobs.service.js';

process.loadEnvFile?.(resolve(process.cwd(), '../../.env'));
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');

const pool = new Pool({ connectionString: process.env.DATABASE_URL, application_name: 'karban-seed' });
const db = drizzle(pool, { schema });

const categoryData = [
  ['فناوری اطلاعات و نرم‌افزار', 'technology'],
  ['مالی و حسابداری', 'finance'],
  ['فروش و بازاریابی', 'sales-marketing'],
  ['طراحی و خلاقیت', 'design'],
  ['مهندسی و صنعت', 'engineering'],
  ['درمان و سلامت', 'healthcare'],
  ['اداری و منابع انسانی', 'administration-hr'],
  ['لجستیک و عملیات', 'logistics'],
] as const;

const skillData = [
  ['JavaScript', 'technology'], ['TypeScript', 'technology'], ['React', 'technology'],
  ['Next.js', 'technology'], ['Node.js', 'technology'], ['Python', 'technology'],
  ['PostgreSQL', 'technology'], ['Docker', 'technology'], ['Git', 'technology'],
  ['Excel', 'finance'], ['حسابداری مالی', 'finance'], ['نرم‌افزار سپیدار', 'finance'],
  ['حسابداری صنعتی', 'finance'], ['فروش سازمانی', 'sales-marketing'], ['مذاکره', 'sales-marketing'],
  ['CRM', 'sales-marketing'], ['بازاریابی دیجیتال', 'sales-marketing'], ['تولید محتوا', 'sales-marketing'],
  ['Figma', 'design'], ['طراحی رابط کاربری', 'design'], ['طراحی تجربه کاربری', 'design'],
  ['AutoCAD', 'engineering'], ['SolidWorks', 'engineering'], ['کنترل کیفیت', 'engineering'],
  ['PLC', 'engineering'], ['مراقبت بیمار', 'healthcare'], ['کمک‌های اولیه', 'healthcare'],
  ['جذب و استخدام', 'administration-hr'], ['حقوق و دستمزد', 'administration-hr'],
  ['مدیریت انبار', 'logistics'], ['برنامه‌ریزی حمل‌ونقل', 'logistics'],
] as const;

const companyData = [
  { name: 'داده‌پردازان سپهر', slug: 'demo-sepehr-data', industry: 'فناوری اطلاعات', city: 'تهران', province: 'تهران', description: 'شرکت نمونه فعال در توسعه سامانه‌های نرم‌افزاری سازمانی.' },
  { name: 'راهکاران آتیه روشن', slug: 'demo-atiyeh', industry: 'خدمات مالی', city: 'اصفهان', province: 'اصفهان', description: 'مجموعه نمونه ارائه‌دهنده خدمات مالی و مشاوره کسب‌وکار.' },
  { name: 'استودیو نقش‌وخط', slug: 'demo-naqshokhat', industry: 'طراحی و تبلیغات', city: 'تهران', province: 'تهران', description: 'استودیوی نمونه طراحی محصول دیجیتال و هویت بصری.' },
  { name: 'پارس تجهیز شمال', slug: 'demo-pars-tajhiz', industry: 'تجهیزات صنعتی', city: 'رشت', province: 'گیلان', description: 'شرکت نمونه تأمین و نگهداری تجهیزات صنعتی.' },
  { name: 'توسعه تجارت هیراد', slug: 'demo-hirad-trade', industry: 'بازرگانی', city: 'مشهد', province: 'خراسان رضوی', description: 'مجموعه نمونه بازرگانی و فروش سازمانی.' },
  { name: 'مرکز سلامت سپیدار', slug: 'demo-sepidar-health', industry: 'سلامت', city: 'شیراز', province: 'فارس', description: 'مرکز نمونه خدمات تشخیصی و مراقبت سلامت.' },
  { name: 'پویش منابع انسانی', slug: 'demo-pooyesh-hr', industry: 'منابع انسانی', city: 'کرج', province: 'البرز', description: 'شرکت نمونه خدمات منابع انسانی و توسعه سازمانی.' },
  { name: 'زنجیره تأمین بارآور', slug: 'demo-baravar-logistics', industry: 'لجستیک', city: 'تبریز', province: 'آذربایجان شرقی', description: 'مجموعه نمونه فعال در مدیریت انبار و لجستیک.' },
];

const jobData = [
  { title: 'توسعه‌دهنده فرانت‌اند', company: 0, category: 'technology', city: 'تهران', type: 'full_time', mode: 'hybrid', salaryMin: 450000000, salaryMax: 650000000, exp: 2, skills: ['React', 'TypeScript', 'Next.js'], description: 'توسعه و نگهداری رابط کاربری محصولات تحت وب با تمرکز بر کیفیت، دسترس‌پذیری و تجربه کاربری.', requirements: 'تسلط به JavaScript و TypeScript؛ تجربه عملی React؛ آشنایی با REST API و Git؛ توانایی کار تیمی.' },
  { title: 'برنامه‌نویس بک‌اند Node.js', company: 0, category: 'technology', city: 'تهران', type: 'full_time', mode: 'remote', salaryMin: 500000000, salaryMax: 750000000, exp: 3, skills: ['Node.js', 'PostgreSQL', 'Docker'], description: 'طراحی و پیاده‌سازی APIهای مقیاس‌پذیر و نگهداری سرویس‌های سمت سرور.', requirements: 'تجربه Node.js؛ تسلط به طراحی REST API؛ آشنایی با PostgreSQL، تست نرم‌افزار و Docker.' },
  { title: 'تحلیل‌گر داده', company: 0, category: 'technology', city: 'دورکاری', type: 'contract', mode: 'remote', salaryMin: 400000000, salaryMax: 600000000, exp: 2, skills: ['Python', 'PostgreSQL', 'Excel'], description: 'تحلیل داده‌های عملیاتی و تهیه گزارش‌های تصمیم‌ساز برای تیم محصول و مدیریت.', requirements: 'تسلط به Python و SQL؛ توانایی تحلیل و مصورسازی داده؛ دقت بالا در مستندسازی.' },
  { title: 'کارشناس حسابداری', company: 1, category: 'finance', city: 'اصفهان', type: 'full_time', mode: 'onsite', salaryMin: 300000000, salaryMax: 420000000, exp: 2, skills: ['Excel', 'حسابداری مالی', 'نرم‌افزار سپیدار'], description: 'ثبت اسناد مالی، کنترل حساب‌ها، تهیه گزارش‌های ماهانه و همکاری در بستن حساب‌ها.', requirements: 'آشنایی با اصول حسابداری؛ تسلط به Excel؛ تجربه کار با نرم‌افزار مالی.' },
  { title: 'حسابدار صنعتی', company: 1, category: 'finance', city: 'اصفهان', type: 'full_time', mode: 'onsite', salaryMin: 350000000, salaryMax: 480000000, exp: 3, skills: ['حسابداری صنعتی', 'Excel', 'حسابداری مالی'], description: 'محاسبه بهای تمام‌شده، تحلیل انحرافات و کنترل هزینه‌های تولید.', requirements: 'تجربه حسابداری صنعتی؛ توانایی تهیه گزارش بهای تمام‌شده و تحلیل هزینه.' },
  { title: 'طراح UI/UX محصول دیجیتال', company: 2, category: 'design', city: 'تهران', type: 'contract', mode: 'hybrid', salaryMin: 400000000, salaryMax: 580000000, exp: 2, skills: ['Figma', 'طراحی رابط کاربری', 'طراحی تجربه کاربری'], description: 'طراحی جریان‌های کاربری، وایرفریم و رابط محصولات دیجیتال با همکاری تیم توسعه.', requirements: 'نمونه‌کار قابل ارائه؛ تسلط به Figma؛ آشنایی با اصول طراحی تعاملی و تحقیق کاربر.' },
  { title: 'کارشناس تولید محتوا', company: 2, category: 'sales-marketing', city: 'دورکاری', type: 'part_time', mode: 'remote', salaryMin: 180000000, salaryMax: 280000000, exp: 1, skills: ['تولید محتوا', 'بازاریابی دیجیتال'], description: 'تولید محتوای متنی برای وب‌سایت و شبکه‌های اجتماعی و همکاری با تیم بازاریابی.', requirements: 'نگارش فارسی روان؛ آشنایی با اصول SEO؛ توانایی تحویل منظم محتوا.' },
  { title: 'مهندس کنترل کیفیت', company: 3, category: 'engineering', city: 'رشت', type: 'full_time', mode: 'onsite', salaryMin: 320000000, salaryMax: 460000000, exp: 2, skills: ['کنترل کیفیت', 'Excel', 'AutoCAD'], description: 'کنترل کیفیت قطعات و فرایندهای تولید و ثبت گزارش‌های عدم انطباق.', requirements: 'آشنایی با ابزارهای اندازه‌گیری؛ توانایی خواندن نقشه فنی؛ دقت و مستندسازی.' },
  { title: 'کارشناس فروش سازمانی', company: 4, category: 'sales-marketing', city: 'مشهد', type: 'full_time', mode: 'hybrid', salaryMin: 280000000, salaryMax: 400000000, exp: 2, skills: ['فروش سازمانی', 'مذاکره', 'CRM'], description: 'توسعه ارتباط با مشتریان سازمانی، پیگیری فرصت‌های فروش و مدیریت چرخه مذاکره.', requirements: 'مهارت مذاکره؛ تجربه فروش B2B؛ توانایی کار با CRM و گزارش‌دهی.' },
  { title: 'کارشناس بازاریابی دیجیتال', company: 4, category: 'sales-marketing', city: 'مشهد', type: 'full_time', mode: 'hybrid', salaryMin: 300000000, salaryMax: 450000000, exp: 2, skills: ['بازاریابی دیجیتال', 'تولید محتوا', 'Excel'], description: 'برنامه‌ریزی و اجرای کمپین‌های دیجیتال و تحلیل عملکرد کانال‌های جذب.', requirements: 'آشنایی با SEO و تبلیغات دیجیتال؛ تحلیل داده کمپین؛ توانایی تهیه گزارش.' },
  { title: 'کارشناس پذیرش و امور درمان', company: 5, category: 'healthcare', city: 'شیراز', type: 'full_time', mode: 'onsite', salaryMin: 220000000, salaryMax: 300000000, exp: 1, skills: ['مراقبت بیمار', 'کمک‌های اولیه'], description: 'راهنمایی مراجعان، هماهنگی نوبت‌ها و همکاری با کادر درمان در امور پذیرش.', requirements: 'ارتباط مؤثر؛ مسئولیت‌پذیری؛ آشنایی مقدماتی با فرایندهای مرکز درمانی.' },
  { title: 'کارشناس منابع انسانی', company: 6, category: 'administration-hr', city: 'کرج', type: 'full_time', mode: 'onsite', salaryMin: 300000000, salaryMax: 420000000, exp: 2, skills: ['جذب و استخدام', 'حقوق و دستمزد', 'Excel'], description: 'هماهنگی فرایند جذب، نگهداری اطلاعات پرسنلی و پشتیبانی عملیات منابع انسانی.', requirements: 'آشنایی با چرخه جذب؛ محرمانگی اطلاعات؛ تسلط به Excel و مهارت ارتباطی.' },
  { title: 'سرپرست انبار', company: 7, category: 'logistics', city: 'تبریز', type: 'full_time', mode: 'onsite', salaryMin: 330000000, salaryMax: 470000000, exp: 3, skills: ['مدیریت انبار', 'Excel', 'برنامه‌ریزی حمل‌ونقل'], description: 'مدیریت عملیات ورود و خروج کالا، کنترل موجودی و هماهنگی ارسال سفارش‌ها.', requirements: 'تجربه عملیات انبار؛ آشنایی با کنترل موجودی؛ توانایی مدیریت تیم و گزارش‌دهی.' },
];

const candidateData = [
  { name: 'نگار محمدی', headline: 'توسعه‌دهنده فرانت‌اند', city: 'تهران', province: 'تهران', years: 3, skills: ['React', 'TypeScript', 'Next.js'] },
  { name: 'امیرحسین رضایی', headline: 'کارشناس مالی', city: 'اصفهان', province: 'اصفهان', years: 4, skills: ['Excel', 'حسابداری مالی', 'حسابداری صنعتی'] },
  { name: 'سارا کریمی', headline: 'طراح محصول دیجیتال', city: 'رشت', province: 'گیلان', years: 2, skills: ['Figma', 'طراحی رابط کاربری', 'طراحی تجربه کاربری'] },
  { name: 'مهدی احمدی', headline: 'تحلیل‌گر داده', city: 'مشهد', province: 'خراسان رضوی', years: 3, skills: ['Python', 'PostgreSQL', 'Excel'] },
  { name: 'الهام جعفری', headline: 'کارشناس منابع انسانی', city: 'کرج', province: 'البرز', years: 5, skills: ['جذب و استخدام', 'حقوق و دستمزد', 'Excel'] },
];

async function main() {
  const [existingDemo] = await db.select({ total: count() }).from(schema.jobs)
    .where(eq(schema.jobs.isDemo, true));
  if (existingDemo.total > 0) {
    console.log('Demo seed already exists; no rows were changed.');
    return;
  }

  const allDemoEmails = [
    ...companyData.map((_, i) => 'demo-employer-' + (i + 1) + '@karban.invalid'),
    ...candidateData.map((_, i) => 'demo-candidate-' + (i + 1) + '@karban.invalid'),
  ];
  await db.delete(schema.companies).where(eq(schema.companies.isDemo, true));
  await db.delete(schema.users).where(inArray(schema.users.email, allDemoEmails));

  for (const [name, slug] of categoryData) {
    await db.insert(schema.categories).values({ name, slug }).onConflictDoNothing();
  }
  const categoryRows = await db.select().from(schema.categories);
  const categoryIds = new Map(categoryRows.map((row) => [row.slug, row.id]));

  for (const [name, categorySlug] of skillData) {
    await db.insert(schema.skills).values({
      name,
      normalizedName: normalizePersian(name),
      categoryId: categoryIds.get(categorySlug),
    }).onConflictDoNothing();
  }
  const skillRows = await db.select().from(schema.skills);
  const skillIds = new Map(skillRows.map((row) => [normalizePersian(row.name), row.id]));

  const demoPasswordHash = await argon2.hash(randomBytes(32).toString('hex'), {
    type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1,
  });

  const companyIds: string[] = [];
  const employerIds: string[] = [];
  for (let i = 0; i < companyData.length; i++) {
    const item = companyData[i];
    const created = await db.transaction(async (tx) => {
      const [user] = await tx.insert(schema.users).values({
        email: 'demo-employer-' + (i + 1) + '@karban.invalid',
        passwordHash: demoPasswordHash,
        role: 'employer',
        status: 'suspended',
      }).returning({ id: schema.users.id });
      await tx.insert(schema.userRoles).values({ userId: user.id, role: 'employer' });
      const [company] = await tx.insert(schema.companies).values({
        ...item,
        verificationStatus: 'unverified',
        isDemo: true,
      }).returning({ id: schema.companies.id });
      await tx.insert(schema.companyMembers).values({ companyId: company.id, userId: user.id, memberRole: 'owner' });
      return { companyId: company.id, userId: user.id };
    });
    companyIds.push(created.companyId);
    employerIds.push(created.userId);
  }

  for (const item of jobData) {
    const company = companyData[item.company];
    const search = normalizePersian([item.title, item.description, item.requirements, company.name, item.city].join(' '));
    const [job] = await db.insert(schema.jobs).values({
      companyId: companyIds[item.company],
      createdByUserId: employerIds[item.company],
      categoryId: categoryIds.get(item.category),
      title: item.title,
      slug: normalizePersian(item.title).replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '') + '-' + randomBytes(4).toString('hex'),
      normalizedSearch: search,
      description: item.description,
      requirements: item.requirements,
      employmentType: item.type as 'full_time' | 'part_time' | 'contract' | 'freelance' | 'internship',
      workplaceMode: item.mode as 'onsite' | 'hybrid' | 'remote',
      city: item.city,
      province: company.province,
      salaryMinRial: item.salaryMin,
      salaryMaxRial: item.salaryMax,
      salaryIsNegotiable: false,
      experienceMinYears: item.exp,
      status: 'published',
      publishedAt: new Date(),
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      isDemo: true,
    }).returning({ id: schema.jobs.id });
    const jobSkillRows = item.skills.map((name) => ({
      jobId: job.id,
      skillId: skillIds.get(normalizePersian(name))!,
      isRequired: true,
    }));
    await db.insert(schema.jobSkills).values(jobSkillRows);
  }

  for (let i = 0; i < candidateData.length; i++) {
    const candidate = candidateData[i];
    const [user] = await db.insert(schema.users).values({
      email: 'demo-candidate-' + (i + 1) + '@karban.invalid',
      passwordHash: demoPasswordHash,
      role: 'candidate',
      status: 'suspended',
    }).returning({ id: schema.users.id });
    await db.insert(schema.candidateProfiles).values({
      userId: user.id,
      fullName: candidate.name,
      headline: candidate.headline,
      city: candidate.city,
      province: candidate.province,
      experienceYears: candidate.years,
      isPublic: false,
    });
    await db.insert(schema.candidateSkills).values(candidate.skills.map((name) => ({
      candidateId: user.id,
      skillId: skillIds.get(normalizePersian(name))!,
      proficiency: 'intermediate',
    })));
  }

  console.log(JSON.stringify({
    seeded: true,
    categories: categoryData.length,
    skills: skillData.length,
    companies: companyData.length,
    jobs: jobData.length,
    candidateProfiles: candidateData.length,
    note: 'All demo accounts are suspended and all demo records are flagged is_demo=true.',
  }, null, 2));
}

main().catch((error: unknown) => {
  console.error('Seed failed:', error);
  process.exitCode = 1;
}).finally(async () => {
  await pool.end();
});
