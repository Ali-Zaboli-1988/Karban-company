import Link from "next/link";
import { SaveSearchButton } from "./save-search-button";

type Job = {
  id: string;
  title: string;
  slug: string;
  city: string | null;
  province: string | null;
  employmentType: string;
  workplaceMode: string;
  salaryMinRial: number | null;
  salaryMaxRial: number | null;
  salaryIsNegotiable: boolean;
  publishedAt: string | null;
  companyName: string;
  companySlug: string;
  companyVerified: string;
  isDemo: boolean;
};

const API = process.env.API_INTERNAL_URL ?? "http://127.0.0.1:4000";
const typeLabels: Record<string, string> = {
  full_time: "تمام‌وقت", part_time: "پاره‌وقت", contract: "قراردادی",
  freelance: "فریلنسری", internship: "کارآموزی",
};
const modeLabels: Record<string, string> = { onsite: "حضوری", hybrid: "ترکیبی", remote: "دورکاری" };
const money = new Intl.NumberFormat("fa-IR");

function salaryLabel(job: Job) {
  if (job.salaryIsNegotiable || (!job.salaryMinRial && !job.salaryMaxRial)) return "توافقی";
  if (job.salaryMinRial && job.salaryMaxRial) {
    return money.format(job.salaryMinRial / 10) + " تا " + money.format(job.salaryMaxRial / 10) + " تومان";
  }
  const value = job.salaryMinRial ?? job.salaryMaxRial ?? 0;
  return (job.salaryMinRial ? "از " : "تا ") + money.format(value / 10) + " تومان";
}

export default async function JobsPage({ searchParams }: { searchParams: Promise<{ q?: string; city?: string; employmentType?: string; workplaceMode?: string; category?: string; categoryId?: string; skillId?: string; page?: string }> }) {
  const params = await searchParams;
  const categoryResponse = await fetch(API + "/api/v1/categories", { cache: "no-store" }).catch(() => null);
  const categories = categoryResponse?.ok ? await categoryResponse.json() as { id: string; name: string }[] : [];
  const selectedCategory = categories.find((category) => category.id === params.categoryId) ?? categories.find((category) => category.name === params.category);
  const query = new URLSearchParams();
  if (selectedCategory) query.set("categoryId", selectedCategory.id);
  else if (params.categoryId) query.set("categoryId", params.categoryId);
  for (const key of ["q", "city", "employmentType", "workplaceMode", "skillId", "page"] as const) {
    const value = params[key];
    if (value) query.set(key, value);
  }

  let jobs: Job[] = [];
  let total = 0;
  let failed = false;
  try {
    const response = await fetch(API + "/api/v1/jobs?" + query.toString(), { cache: "no-store" });
    if (!response.ok) throw new Error("Jobs API unavailable");
    const result = await response.json() as { data: Job[]; pagination: { total: number } };
    jobs = result.data;
    total = result.pagination.total;
  } catch {
    failed = true;
  }

  return (
    <main className="min-h-screen bg-[#f8fbfa]">
      <header className="site-header bg-white"><div className="container flex items-center justify-between">
        <Link href="/" className="brand"><span className="brand-mark">ک</span><span>کاربان</span></Link>
        <div className="flex items-center gap-4"><Link href="/" className="nav-link">صفحه اصلی</Link><Link href="/login" className="btn btn-primary">ورود / ثبت‌نام</Link></div>
      </div></header>
      <section className="container py-12">
        <div className="mb-8"><div className="eyebrow">فرصت‌های شغلی</div><h1 className="mt-4 text-3xl font-extrabold">فرصتی متناسب با مهارتت پیدا کن</h1><p className="mt-3 text-sm leading-8 text-[#647780]">جستجو بر اساس عنوان شغلی، مهارت، شهر و شیوه همکاری.</p></div>
        <form action="/jobs" className="mb-6 grid gap-3 rounded-2xl border border-[#e5edeb] bg-white p-4 md:grid-cols-5">
          <input name="q" defaultValue={params.q} placeholder="عنوان شغلی یا مهارت" className="rounded-xl border border-[#e5edeb] px-4 py-3 text-sm outline-none focus:border-[#087e78]" />
          <input name="city" defaultValue={params.city} placeholder="شهر" className="rounded-xl border border-[#e5edeb] px-4 py-3 text-sm outline-none focus:border-[#087e78]" />
          {params.skillId && <input type="hidden" name="skillId" value={params.skillId} />}
          <select name="category" defaultValue={selectedCategory?.name ?? params.category ?? ""} className="rounded-xl border border-[#e5edeb] bg-white px-4 py-3 text-sm outline-none focus:border-[#087e78]"><option value="">همه دسته‌ها</option>{categories.map((category) => <option key={category.id} value={category.name}>{category.name}</option>)}</select>
          <select name="employmentType" defaultValue={params.employmentType ?? ""} className="rounded-xl border border-[#e5edeb] bg-white px-4 py-3 text-sm outline-none focus:border-[#087e78]">
            <option value="">همه نوع همکاری</option><option value="full_time">تمام‌وقت</option><option value="part_time">پاره‌وقت</option><option value="contract">قراردادی</option><option value="freelance">فریلنسری</option><option value="internship">کارآموزی</option>
          </select>
          <div className="flex gap-2"><select name="workplaceMode" defaultValue={params.workplaceMode ?? ""} className="min-w-0 flex-1 rounded-xl border border-[#e5edeb] bg-white px-3 py-3 text-sm outline-none focus:border-[#087e78]"><option value="">همه شیوه‌ها</option><option value="onsite">حضوری</option><option value="hybrid">ترکیبی</option><option value="remote">دورکاری</option></select><button className="btn btn-primary" type="submit">جستجو</button></div>
        </form>
        <SaveSearchButton
          key={[params.q, selectedCategory?.name ?? params.category, params.city].filter(Boolean).join(" · ") || "جستجوی جدید"}
          filters={{
            q: params.q,
            city: params.city,
            employmentType: params.employmentType,
            workplaceMode: params.workplaceMode,
            categoryId: selectedCategory?.id ?? params.categoryId,
            skillId: params.skillId,
          }}
          nameSuggestion={[params.q, selectedCategory?.name ?? params.category, params.city].filter(Boolean).join(" · ") || "جستجوی جدید"}
        />
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3"><span className="text-sm font-bold">{money.format(total)} فرصت شغلی</span><span className="text-xs text-[#829297]">آگهی‌های نمونه با برچسب مشخص شده‌اند.</span></div>
        {failed ? <div className="rounded-2xl border border-red-200 bg-red-50 p-8 text-center text-sm text-red-700">در دریافت فرصت‌های شغلی خطایی رخ داد. لطفاً کمی بعد دوباره تلاش کنید.</div> : (
          <div className="job-grid">
            {jobs.map((job) => <article key={job.id} className="job-card">
              <div className="mb-4 flex items-start justify-between gap-3"><div><Link href={"/jobs/" + encodeURIComponent(job.slug)} className="text-base font-extrabold hover:text-[#087e78]">{job.title}</Link><div className="mt-2 text-xs text-[#647780]">{job.companyName}</div></div><span className={"rounded-xl px-3 py-2 text-xs font-bold " + (job.isDemo ? "bg-amber-50 text-amber-800" : job.companyVerified === "verified" ? "bg-[#eef8f4] text-[#087e78]" : "bg-slate-100 text-slate-600")}>{job.isDemo ? "نمونه نمایشی" : job.companyVerified === "verified" ? "شرکت تأییدشده" : "تأییدنشده"}</span></div>
              <div className="job-meta"><span>⌖ {job.city ?? job.province ?? "محدوده نامشخص"}</span><span>◷ {typeLabels[job.employmentType] ?? job.employmentType}</span><span>◇ {modeLabels[job.workplaceMode] ?? job.workplaceMode}</span></div>
              <div className="mt-4 text-sm font-bold text-[#29464d]">{salaryLabel(job)}</div>
              <Link href={"/jobs/" + encodeURIComponent(job.slug)} className="mt-5 inline-flex text-xs font-bold text-[#087e78]">مشاهده جزئیات آگهی ←</Link>
            </article>)}
            {jobs.length === 0 && <div className="col-span-full rounded-2xl border border-dashed border-[#cbdad5] bg-white p-12 text-center"><div className="text-lg font-bold">نتیجه‌ای پیدا نشد</div><p className="mt-2 text-sm text-[#647780]">عبارت جستجو یا فیلترها را تغییر بده.</p><Link href="/jobs" className="btn btn-quiet mt-5">پاک کردن فیلترها</Link></div>}
          </div>
        )}
      </section>
    </main>
  );
}
