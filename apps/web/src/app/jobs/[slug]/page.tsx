import Link from "next/link";
import { notFound } from "next/navigation";
import { JobActions } from "./job-actions";

export const instant = false;
const API = process.env.API_INTERNAL_URL ?? "http://127.0.0.1:4000";
const money = new Intl.NumberFormat("fa-IR");
const typeLabels: Record<string, string> = { full_time: "تمام‌وقت", part_time: "پاره‌وقت", contract: "قراردادی", freelance: "فریلنسری", internship: "کارآموزی" };
const modeLabels: Record<string, string> = { onsite: "حضوری", hybrid: "ترکیبی", remote: "دورکاری" };

type JobDetail = {
  id: string; title: string; slug: string; description: string; requirements: string;
  benefits: string | null; employmentType: string; workplaceMode: string; city: string | null;
  province: string | null; salaryMinRial: number | null; salaryMaxRial: number | null;
  salaryIsNegotiable: boolean; experienceMinYears: number; publishedAt: string | null;
  companyId: string; companyName: string; companySlug: string; companyDescription: string | null;
  companyIndustry: string | null; companyVerified: string; isDemo: boolean;
  requiredSkills: { id: string; name: string }[];
};

function salaryLabel(job: JobDetail) {
  if (job.salaryIsNegotiable || (!job.salaryMinRial && !job.salaryMaxRial)) return "توافقی";
  if (job.salaryMinRial && job.salaryMaxRial) return money.format(job.salaryMinRial / 10) + " تا " + money.format(job.salaryMaxRial / 10) + " تومان";
  return money.format((job.salaryMinRial ?? job.salaryMaxRial ?? 0) / 10) + " تومان";
}

export default async function JobDetailPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const decodedSlug = decodeURIComponent(slug);
  const response = await fetch(API + "/api/v1/jobs/" + encodeURIComponent(decodedSlug), { cache: "no-store" });
  if (response.status === 404) notFound();
  if (!response.ok) throw new Error("Jobs API returned " + response.status);
  const job = await response.json() as JobDetail;

  return (
    <main className="min-h-screen bg-[#f8fbfa]">
      <header className="site-header bg-white"><div className="container flex items-center justify-between"><Link href="/" className="brand"><span className="brand-mark">ک</span><span>کاربان</span></Link><Link href="/jobs" className="nav-link">بازگشت به فرصت‌ها</Link></div></header>
      <section className="container max-w-5xl py-10">
        <div className="mb-5 text-xs text-[#819096]"><Link href="/">خانه</Link> / <Link href="/jobs">فرصت‌های شغلی</Link> / جزئیات آگهی</div>
        <div className="rounded-3xl border border-[#e5edeb] bg-white p-6 sm:p-9">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div><div className="eyebrow">شرح فرصت شغلی</div><h1 className="mt-4 text-2xl font-extrabold sm:text-3xl">{job.title}</h1><p className="mt-3 text-sm font-semibold text-[#60747b]">{job.companyName} {job.companyIndustry ? "· " + job.companyIndustry : ""}</p></div>
            <span className={"rounded-xl px-3 py-2 text-xs font-bold " + (job.isDemo ? "bg-amber-50 text-amber-800" : job.companyVerified === "verified" ? "bg-[#eef8f4] text-[#087e78]" : "bg-slate-100 text-slate-600")}>{job.isDemo ? "نمونه نمایشی" : job.companyVerified === "verified" ? "شرکت تأییدشده" : "شرکت تأییدنشده"}</span>
          </div>
          <div className="mt-7 grid gap-3 rounded-2xl bg-[#f7faf9] p-5 sm:grid-cols-2 lg:grid-cols-4">
            <div><div className="text-xs text-[#839399]">محدوده</div><div className="mt-1 text-sm font-bold">{job.city ?? job.province ?? "مشخص نشده"}</div></div>
            <div><div className="text-xs text-[#839399]">نوع همکاری</div><div className="mt-1 text-sm font-bold">{typeLabels[job.employmentType] ?? job.employmentType}</div></div>
            <div><div className="text-xs text-[#839399]">شیوه انجام کار</div><div className="mt-1 text-sm font-bold">{modeLabels[job.workplaceMode] ?? job.workplaceMode}</div></div>
            <div><div className="text-xs text-[#839399]">حقوق</div><div className="mt-1 text-sm font-bold">{salaryLabel(job)}</div></div>
          </div>
          <div className="mt-8 grid gap-8 lg:grid-cols-[1fr_280px]">
            <div className="space-y-8">
              <section><h2 className="text-lg font-extrabold">درباره موقعیت شغلی</h2><p className="mt-3 whitespace-pre-line text-sm leading-8 text-[#526970]">{job.description}</p></section>
              <section><h2 className="text-lg font-extrabold">مهارت‌ها و شرایط موردنیاز</h2><p className="mt-3 whitespace-pre-line text-sm leading-8 text-[#526970]">{job.requirements}</p><div className="skill-tags">{job.requiredSkills.map((skill) => <span key={skill.id} className="skill-tag">{skill.name}</span>)}</div><p className="mt-4 text-xs text-[#71848a]">حداقل سابقه پیشنهادی: {money.format(job.experienceMinYears)} سال</p></section>
              {job.benefits && <section><h2 className="text-lg font-extrabold">مزایا</h2><p className="mt-3 whitespace-pre-line text-sm leading-8 text-[#526970]">{job.benefits}</p></section>}
              <section><h2 className="text-lg font-extrabold">درباره شرکت</h2><p className="mt-3 text-sm leading-8 text-[#526970]">{job.companyDescription ?? "اطلاعات تکمیلی شرکت هنوز ثبت نشده است."}</p></section>
            </div>
            <aside className="h-fit rounded-2xl border border-[#e5edeb] p-5">
              <div className="text-xs text-[#819096]">حقوق پیشنهادی</div><div className="mt-2 text-lg font-extrabold">{salaryLabel(job)}</div>
              <JobActions jobId={job.id} companyId={job.companyId} />
              <p className="mt-4 text-xs leading-6 text-[#87969a]">برای ارسال درخواست، ابتدا باید وارد حساب کاربری کارجو شوید.</p>
            </aside>
          </div>
        </div>
      </section>
    </main>
  );
}
