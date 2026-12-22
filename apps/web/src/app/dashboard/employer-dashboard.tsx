"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";

const API = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000/api/v1";
type Company = { id: string; name: string; verificationStatus: string; slug: string };
type Skill = { id: string; name: string };
type Category = { id: string; name: string };
type Job = { id: string; title: string; slug: string; status: string; city: string | null; createdAt: string };
type Applicant = { id: string; status: string; coverLetter: string | null; candidateId: string; candidateName: string; headline: string | null; city: string | null; experienceYears: number; conversationId: string | null };
const jobStatus: Record<string, string> = { draft: "پیش‌نویس", pending_review: "در انتظار بازبینی", published: "منتشرشده", paused: "متوقف", closed: "بسته", rejected: "ردشده", expired: "منقضی" };
const applicationStatusLabels: Record<string, string> = { submitted: "ارسال‌شده", viewed: "مشاهده‌شده", shortlisted: "انتخاب اولیه", interview: "مصاحبه", offered: "پیشنهاد همکاری", hired: "استخدام‌شده", rejected: "ردشده", withdrawn: "انصراف" };

export function EmployerDashboard({ token }: { token: string }) {
  const headers = useMemo(() => ({ Authorization: "Bearer " + token, "Content-Type": "application/json" }), [token]);
  const [company, setCompany] = useState<Company | null>(null);
  const [companyLoading, setCompanyLoading] = useState(true);
  const [companyName, setCompanyName] = useState("");
  const [industry, setIndustry] = useState("");
  const [city, setCity] = useState("");
  const [province, setProvince] = useState("");
  const [website, setWebsite] = useState("");
  const [jobs, setJobs] = useState<Job[]>([]);
  const [selectedJobId, setSelectedJobId] = useState<string>("");
  const [applicants, setApplicants] = useState<Applicant[]>([]);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [selectedSkills, setSelectedSkills] = useState<string[]>([]);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [requirements, setRequirements] = useState("");
  const [employmentType, setEmploymentType] = useState("full_time");
  const [workplaceMode, setWorkplaceMode] = useState("onsite");
  const [categoryId, setCategoryId] = useState("");
  const [salaryMin, setSalaryMin] = useState("");
  const [salaryMax, setSalaryMax] = useState("");
  const [experience, setExperience] = useState("0");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [companyRes, jobsRes, skillsRes, categoriesRes] = await Promise.all([
      fetch(API + "/companies/me", { headers }),
      fetch(API + "/jobs/mine", { headers }),
      fetch(API + "/skills"),
      fetch(API + "/categories"),
    ]);
    if (companyRes.ok) setCompany(await companyRes.json() as Company);
    else if (companyRes.status !== 404) throw new Error("دریافت اطلاعات شرکت ناموفق بود.");
    if (jobsRes.ok) setJobs(await jobsRes.json() as Job[]);
    if (skillsRes.ok) setSkills(await skillsRes.json() as Skill[]);
    if (categoriesRes.ok) setCategories(await categoriesRes.json() as Category[]);
    setCompanyLoading(false);
  }, [headers]);

  useEffect(() => { void Promise.resolve().then(load).catch((cause) => { setError(cause instanceof Error ? cause.message : "خطا در بارگذاری."); setCompanyLoading(false); }); }, [load]);

  async function createCompany(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(API + "/companies", { method: "POST", headers, body: JSON.stringify({ name: companyName, industry, city, province, ...(website ? { website } : {}) }) });
      const data = await response.json() as Company & { message?: string };
      if (!response.ok) throw new Error(data.message ?? "ثبت شرکت ناموفق بود.");
      setCompany(data); setMessage("پروفایل شرکت ایجاد شد. برای انتشار آگهی، شرکت باید توسط تیم کاربان تأیید شود.");
      await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "خطا در ثبت شرکت."); }
    finally { setBusy(false); }
  }

  async function createJob(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(API + "/jobs", { method: "POST", headers, body: JSON.stringify({
        title, description, requirements, employmentType, workplaceMode, city, province,
        ...(categoryId ? { categoryId } : {}),
        ...(salaryMin ? { salaryMinRial: Math.round(Number(salaryMin) * 10) } : {}),
        ...(salaryMax ? { salaryMaxRial: Math.round(Number(salaryMax) * 10) } : {}),
        experienceMinYears: Number(experience), salaryIsNegotiable: !salaryMin && !salaryMax,
        skillIds: selectedSkills,
      }) });
      const data = await response.json() as { id?: string; status?: string; message?: string };
      if (!response.ok) throw new Error(Array.isArray(data.message) ? data.message.join("، ") : data.message ?? "ثبت آگهی ناموفق بود.");
      setMessage("آگهی ثبت شد و برای بازبینی به تیم محتوا ارسال شد.");
      setTitle(""); setDescription(""); setRequirements(""); setSelectedSkills([]);
      await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "خطا در ثبت آگهی."); }
    finally { setBusy(false); }
  }

  async function loadApplicants(jobId: string) {
    setSelectedJobId(jobId); setError(""); setApplicants([]);
    try {
      const response = await fetch(API + "/employer/applications?jobId=" + jobId, { headers });
      const data = await response.json() as Applicant[] & { message?: string };
      if (!response.ok) throw new Error(data.message ?? "دریافت متقاضیان ناموفق بود.");
      setApplicants(data);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "خطا در دریافت متقاضیان."); }
  }

  async function updateApplicant(applicationId: string, status: string) {
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(API + "/applications/" + applicationId + "/status", {
        method: "PATCH", headers, body: JSON.stringify({ status }),
      });
      const data = await response.json() as { message?: string };
      if (!response.ok) throw new Error(data.message ?? "به‌روزرسانی وضعیت ناموفق بود.");
      setMessage("وضعیت متقاضی به‌روزرسانی شد.");
      if (selectedJobId) await loadApplicants(selectedJobId);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "خطا."); }
    finally { setBusy(false); }
  }

  if (companyLoading) return <section className="container py-12 text-sm text-[#647780]">در حال بارگذاری اطلاعات شرکت...</section>;

  return <section className="container py-10">
    <div className="eyebrow">داشبورد کارفرما</div><h1 className="mt-4 text-3xl font-extrabold">مدیریت استخدام</h1>
    <p className="mt-3 text-sm text-[#647780]">اطلاعات شرکت را ثبت کن و فرصت‌های شغلی را برای بازبینی ارسال کن.</p>
    {message && <p role="status" className="mt-5 rounded-xl border border-[#b9e3d4] bg-[#effaf5] p-3 text-sm leading-7 text-[#176c58]">{message}</p>}
    {error && <p role="alert" className="mt-5 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>}
    {!company ? <section className="mt-8 max-w-2xl rounded-2xl border border-[#e5edeb] bg-white p-6">
      <h2 className="text-lg font-extrabold">ابتدا پروفایل شرکت را بسازید</h2>
      <form onSubmit={createCompany} className="mt-5 grid gap-3 sm:grid-cols-2">
        <label className="text-sm font-semibold sm:col-span-2">نام شرکت<input required minLength={2} maxLength={180} value={companyName} onChange={(e) => setCompanyName(e.target.value)} className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-3 py-3" /></label>
        <label className="text-sm font-semibold">حوزه فعالیت<input value={industry} onChange={(e) => setIndustry(e.target.value)} className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-3 py-3" /></label>
        <label className="text-sm font-semibold">وب‌سایت<input type="url" value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="https://" dir="ltr" className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-3 py-3 text-left" /></label>
        <label className="text-sm font-semibold">استان<input value={province} onChange={(e) => setProvince(e.target.value)} className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-3 py-3" /></label>
        <label className="text-sm font-semibold">شهر<input value={city} onChange={(e) => setCity(e.target.value)} className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-3 py-3" /></label>
        <button disabled={busy} className="btn btn-primary sm:col-span-2">{busy ? "در حال ثبت..." : "ایجاد پروفایل شرکت"}</button>
      </form>
    </section> : <>
      <div className="mt-8 rounded-2xl border border-[#e5edeb] bg-white p-6">
        <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-xl font-extrabold">{company.name}</h2><p className="mt-1 text-xs text-[#647780]">شناسه شرکت: {company.slug}</p></div><span className="rounded-xl bg-amber-50 px-3 py-2 text-xs font-bold text-amber-800">{company.verificationStatus === "verified" ? "شرکت تأییدشده" : "در انتظار تأیید شرکت"}</span></div>
        {company.verificationStatus !== "verified" && <p className="mt-4 text-sm leading-7 text-[#647780]">می‌توانید آگهی را ثبت کنید؛ اما انتشار عمومی آن تا تأیید شرکت انجام نمی‌شود.</p>}
      </div>
      <div className="mt-8 grid gap-6 lg:grid-cols-[1fr_1fr]">
        <section className="rounded-2xl border border-[#e5edeb] bg-white p-6">
          <h2 className="text-lg font-extrabold">ثبت آگهی جدید</h2>
          <form onSubmit={createJob} className="mt-5 space-y-3">
            <label className="block text-sm font-semibold">عنوان شغلی<input required minLength={3} maxLength={180} value={title} onChange={(e) => setTitle(e.target.value)} className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-3 py-3" /></label>
            <label className="block text-sm font-semibold">شرح موقعیت<textarea required minLength={30} maxLength={15000} rows={4} value={description} onChange={(e) => setDescription(e.target.value)} className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-3 py-3" /></label>
            <label className="block text-sm font-semibold">شرایط و مهارت‌های موردنیاز<textarea required minLength={10} maxLength={10000} rows={3} value={requirements} onChange={(e) => setRequirements(e.target.value)} className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-3 py-3" /></label>
            <div className="grid grid-cols-2 gap-3">
              <label className="text-sm font-semibold">نوع همکاری<select value={employmentType} onChange={(e) => setEmploymentType(e.target.value)} className="mt-2 w-full rounded-xl border border-[#dfe9e5] bg-white px-3 py-3"><option value="full_time">تمام‌وقت</option><option value="part_time">پاره‌وقت</option><option value="contract">قراردادی</option><option value="freelance">فریلنسری</option><option value="internship">کارآموزی</option></select></label>
              <label className="text-sm font-semibold">شیوه کار<select value={workplaceMode} onChange={(e) => setWorkplaceMode(e.target.value)} className="mt-2 w-full rounded-xl border border-[#dfe9e5] bg-white px-3 py-3"><option value="onsite">حضوری</option><option value="hybrid">ترکیبی</option><option value="remote">دورکاری</option></select></label>
            </div>
            <label className="block text-sm font-semibold">دسته‌بندی<select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} className="mt-2 w-full rounded-xl border border-[#dfe9e5] bg-white px-3 py-3"><option value="">انتخاب دسته‌بندی</option>{categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}</select></label>
            <div className="grid grid-cols-2 gap-3"><label className="text-sm font-semibold">استان<input value={province} onChange={(e) => setProvince(e.target.value)} className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-3 py-3" /></label><label className="text-sm font-semibold">شهر<input value={city} onChange={(e) => setCity(e.target.value)} className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-3 py-3" /></label></div>
            <div className="grid grid-cols-2 gap-3"><label className="text-sm font-semibold">حداقل حقوق (تومان)<input type="number" min="0" value={salaryMin} onChange={(e) => setSalaryMin(e.target.value)} className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-3 py-3" /></label><label className="text-sm font-semibold">حداکثر حقوق (تومان)<input type="number" min="0" value={salaryMax} onChange={(e) => setSalaryMax(e.target.value)} className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-3 py-3" /></label></div>
            <label className="block text-sm font-semibold">حداقل سابقه (سال)<input type="number" min="0" max="60" value={experience} onChange={(e) => setExperience(e.target.value)} className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-3 py-3" /></label>
            <div><div className="text-sm font-semibold">مهارت‌های موردنیاز</div><div className="mt-2 flex max-h-40 flex-wrap gap-2 overflow-y-auto">{skills.map((skill) => <button key={skill.id} type="button" onClick={() => setSelectedSkills((old) => old.includes(skill.id) ? old.filter((id) => id !== skill.id) : [...old, skill.id])} className={"rounded-lg border px-3 py-2 text-xs " + (selectedSkills.includes(skill.id) ? "border-[#087e78] bg-[#eef8f4] text-[#087e78]" : "border-[#e5edeb] text-[#647780]")}>{skill.name}</button>)}</div></div>
            <button disabled={busy} className="btn btn-primary w-full">{busy ? "در حال ثبت..." : "ارسال آگهی برای بازبینی"}</button>
          </form>
        </section>
        <section className="rounded-2xl border border-[#e5edeb] bg-white p-6">
          <h2 className="text-lg font-extrabold">آگهی‌های شرکت</h2>
          <div className="mt-4 space-y-3">{jobs.map((job) => <div key={job.id} className="rounded-xl bg-[#f7faf9] p-4"><div className="font-bold">{job.title}</div><div className="mt-2 flex flex-wrap items-center justify-between gap-2"><span className="text-xs text-[#647780]">{job.city ?? "بدون شهر"}</span><span className="rounded-lg bg-white px-3 py-2 text-xs font-bold text-[#54716c]">{jobStatus[job.status] ?? job.status}</span></div><button onClick={() => loadApplicants(job.id)} className="mt-3 text-xs font-bold text-[#087e78]">مشاهده متقاضیان ←</button></div>)}{jobs.length === 0 && <p className="text-sm text-[#819096]">هنوز آگهی‌ای ثبت نکرده‌اید.</p>}</div>
        </section>
      </div>
      {selectedJobId && <section className="mt-8 rounded-2xl border border-[#e5edeb] bg-white p-6">
        <div className="flex items-center justify-between gap-3"><h2 className="text-lg font-extrabold">متقاضیان آگهی انتخاب‌شده</h2><span className="text-xs text-[#819096]">{applicants.length} متقاضی</span></div>
        <div className="mt-4 space-y-3">{applicants.map((applicant) => {
          const actions: { label: string; status: string }[] = applicant.status === "submitted" ? [{ label: "علامت‌گذاری مشاهده‌شده", status: "viewed" }, { label: "انتخاب اولیه", status: "shortlisted" }, { label: "رد", status: "rejected" }] :
            applicant.status === "viewed" ? [{ label: "انتخاب اولیه", status: "shortlisted" }, { label: "دعوت به مصاحبه", status: "interview" }, { label: "رد", status: "rejected" }] :
            applicant.status === "shortlisted" ? [{ label: "دعوت به مصاحبه", status: "interview" }, { label: "پیشنهاد همکاری", status: "offered" }, { label: "رد", status: "rejected" }] :
            applicant.status === "interview" ? [{ label: "پیشنهاد همکاری", status: "offered" }, { label: "رد", status: "rejected" }] :
            applicant.status === "offered" ? [{ label: "ثبت استخدام", status: "hired" }, { label: "رد", status: "rejected" }] : [];
          return <article key={applicant.id} className="rounded-xl bg-[#f7faf9] p-4">
            <div className="flex flex-wrap items-start justify-between gap-3"><div><div className="font-bold">{applicant.candidateName}</div><div className="mt-1 text-xs text-[#647780]">{applicant.headline ?? "عنوان حرفه‌ای ثبت نشده"} · {applicant.city ?? "شهر نامشخص"} · {applicant.experienceYears} سال سابقه</div></div><span className="rounded-lg bg-white px-3 py-2 text-xs">{applicationStatusLabels[applicant.status] ?? applicant.status}</span></div>
            {applicant.coverLetter && <p className="mt-3 text-sm leading-7 text-[#53666e]">{applicant.coverLetter}</p>}
            {applicant.conversationId && <Link href={"/messages?conversation=" + applicant.conversationId} className="mt-3 inline-flex text-xs font-bold text-[#087e78]">باز کردن گفت‌وگو ←</Link>}
            <div className="mt-3 flex flex-wrap gap-2">{actions.map((action) => <button key={action.status} disabled={busy} onClick={() => updateApplicant(applicant.id, action.status)} className={"rounded-lg px-3 py-2 text-xs font-semibold " + (action.status === "rejected" ? "bg-red-50 text-red-700" : "bg-[#eaf6f1] text-[#087e78]")}>{action.label}</button>)}</div>
          </article>;
        })}{applicants.length === 0 && <p className="text-sm text-[#819096]">برای این آگهی هنوز درخواستی ثبت نشده است.</p>}</div>
      </section>}
    </>}
  </section>;
}
