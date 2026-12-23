"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";

const API = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000/api/v1";
type Skill = { id: string; name: string; categoryId: string | null };
type Profile = { userId: string; fullName: string; headline: string | null; bio: string | null; city: string | null; province: string | null; experienceYears: number; isPublic: boolean; shareResumeWithEmployers: boolean; skills: { id: string; name: string }[] };
type Job = { id: string; title: string; slug: string; companyName: string; city: string | null; matchingSkills?: number };
type Application = { id: string; status: string; jobTitle: string; jobSlug: string; companyName: string; createdAt: string };
type SavedJob = { id: string; title: string; slug: string; companyName: string; city: string | null };
type CandidateAppointment = { id: string; applicationId: string; scheduledAt: string; durationMinutes: number; mode: string; location: string | null; meetingUrl: string | null; note: string | null; status: string; jobTitle: string; companyName: string };
type SavedSearch = {
  id: string;
  name: string;
  filters: { q?: string; city?: string; employmentType?: string; workplaceMode?: string; categoryId?: string; skillId?: string };
  emailEnabled: boolean;
  createdAt: string;
};
type PrivateResume = { id: string; originalFilename: string; contentType: string; sizeBytes: number; createdAt: string };

const statusLabels: Record<string, string> = { submitted: "ارسال‌شده", viewed: "مشاهده‌شده", shortlisted: "در فهرست بررسی", interview: "مصاحبه", offered: "پیشنهاد همکاری", hired: "استخدام‌شده", rejected: "ردشده", withdrawn: "انصراف‌داده" };

export function CandidateDashboard({ token }: { token: string }) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [recommendations, setRecommendations] = useState<Job[]>([]);
  const [applications, setApplications] = useState<Application[]>([]);
  const [savedJobs, setSavedJobs] = useState<SavedJob[]>([]);
  const [savedSearches, setSavedSearches] = useState<SavedSearch[]>([]);
  const [appointments, setAppointments] = useState<CandidateAppointment[]>([]);
  const [resume, setResume] = useState<PrivateResume | null>(null);
  const [resumeFile, setResumeFile] = useState<File | null>(null);
  const [resumeBusy, setResumeBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const headers = useMemo(() => ({ Authorization: "Bearer " + token, "Content-Type": "application/json" }), [token]);
  const load = useCallback(async () => {
    const [profileRes, skillsRes, recRes, appRes, savedRes, savedSearchRes, appointmentRes, resumeRes] = await Promise.all([
      fetch(API + "/candidates/me", { headers }),
      fetch(API + "/skills"),
      fetch(API + "/jobs/recommended", { headers }),
      fetch(API + "/applications/me", { headers }),
      fetch(API + "/jobs/saved", { headers }),
      fetch(API + "/saved-searches", { headers }),
      fetch(API + "/appointments/me", { headers }),
      fetch(API + "/candidates/me/resume", { headers }),
    ]);
    if (profileRes.ok) {
      const data = await profileRes.json() as Profile;
      setProfile(data);
      setSelected(data.skills.map((skill) => skill.id));
    }
    if (skillsRes.ok) setSkills(await skillsRes.json() as Skill[]);
    if (recRes.ok) setRecommendations((await recRes.json() as { data: Job[] }).data ?? []);
    if (appRes.ok) setApplications(await appRes.json() as Application[]);
    if (savedRes.ok) setSavedJobs(await savedRes.json() as SavedJob[]);
    if (savedSearchRes.ok) setSavedSearches(await savedSearchRes.json() as SavedSearch[]);
    if (appointmentRes.ok) setAppointments(await appointmentRes.json() as CandidateAppointment[]);
    if (resumeRes.ok) setResume(await resumeRes.json() as PrivateResume | null);
  }, [headers]);

  useEffect(() => { void Promise.resolve().then(load).catch(() => setError("بارگذاری اطلاعات با خطا مواجه شد.")); }, [load]);

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!profile) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(API + "/candidates/me", { method: "PATCH", headers, body: JSON.stringify({
        fullName: profile.fullName, headline: profile.headline ?? "", bio: profile.bio ?? "",
        city: profile.city ?? "", province: profile.province ?? "", experienceYears: Number(profile.experienceYears), isPublic: profile.isPublic, shareResumeWithEmployers: profile.shareResumeWithEmployers,
      }) });
      const data = await response.json() as Profile & { message?: string };
      if (!response.ok) throw new Error(data.message ?? "ذخیره پروفایل ناموفق بود.");
      setProfile(data); setMessage("پروفایل با موفقیت ذخیره شد.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "خطا در ذخیره پروفایل."); }
    finally { setBusy(false); }
  }

  async function saveSkills() {
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(API + "/candidates/me/skills", { method: "PUT", headers, body: JSON.stringify({ skillIds: selected }) });
      const data = await response.json() as Profile & { message?: string };
      if (!response.ok) throw new Error(data.message ?? "ذخیره مهارت‌ها ناموفق بود.");
      setProfile(data); setMessage("مهارت‌ها ذخیره شدند.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "خطا در ذخیره مهارت‌ها."); }
    finally { setBusy(false); }
  }

  async function uploadResume(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!resumeFile) { setError("ابتدا فایل PDF رزومه را انتخاب کنید."); return; }
    setResumeBusy(true); setError(""); setMessage("");
    try {
      const contentType = resumeFile.type || "application/pdf";
      const intentResponse = await fetch(API + "/candidates/me/resume/upload-intent", {
        method: "POST", headers, body: JSON.stringify({
          filename: resumeFile.name, contentType, sizeBytes: resumeFile.size,
        }),
      });
      const intent = await intentResponse.json() as {
        id?: string; uploadUrl?: string; headers?: Record<string, string>; message?: string;
      };
      if (!intentResponse.ok || !intent.id || !intent.uploadUrl || !intent.headers) {
        throw new Error(intent.message ?? "ایجاد درخواست بارگذاری ناموفق بود.");
      }
      const uploadResponse = await fetch(intent.uploadUrl, {
        method: "PUT", headers: intent.headers, body: resumeFile,
      });
      if (!uploadResponse.ok) throw new Error("ارسال فایل به فضای خصوصی انجام نشد؛ تنظیمات دسترسی و CORS فضای ذخیره‌سازی را بررسی کنید.");
      const completeResponse = await fetch(API + "/candidates/me/resume/" + intent.id + "/complete", {
        method: "POST", headers,
      });
      const complete = await completeResponse.json() as { message?: string };
      if (!completeResponse.ok) throw new Error(complete.message ?? "بررسی امنیتی رزومه کامل نشد.");
      setMessage(complete.message ?? "رزومه با موفقیت بارگذاری و بررسی امنیتی شد.");
      setResumeFile(null);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "بارگذاری رزومه ناموفق بود.");
    } finally {
      setResumeBusy(false);
    }
  }

  async function downloadResume() {
    if (!resume) return;
    setResumeBusy(true); setError("");
    try {
      const response = await fetch(API + "/candidates/me/resume/" + resume.id + "/download", { headers });
      const data = await response.json() as { url?: string; message?: string };
      if (!response.ok || !data.url) throw new Error(data.message ?? "دریافت لینک رزومه ناموفق بود.");
      window.location.assign(data.url);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "دریافت رزومه ناموفق بود.");
    } finally {
      setResumeBusy(false);
    }
  }

  async function updateSavedSearch(searchId: string, emailEnabled: boolean) {
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(API + "/saved-searches/" + searchId, {
        method: "PATCH", headers, body: JSON.stringify({ emailEnabled }),
      });
      const data = await response.json() as SavedSearch & { message?: string };
      if (!response.ok) throw new Error(data.message ?? "به‌روزرسانی جستجوی ذخیره‌شده ناموفق بود.");
      setSavedSearches((old) => old.map((search) => search.id === searchId ? { ...search, emailEnabled: data.emailEnabled } : search));
      setMessage("تنظیم اعلان جستجو به‌روزرسانی شد.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "خطا در تنظیم اعلان."); }
    finally { setBusy(false); }
  }

  async function deleteSavedSearch(searchId: string) {
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(API + "/saved-searches/" + searchId, { method: "DELETE", headers });
      const data = await response.json().catch(() => ({})) as { message?: string };
      if (!response.ok) throw new Error(data.message ?? "حذف جستجوی ذخیره‌شده ناموفق بود.");
      setSavedSearches((old) => old.filter((search) => search.id !== searchId));
      setMessage("جستجوی ذخیره‌شده حذف شد.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "خطا در حذف جستجو."); }
    finally { setBusy(false); }
  }

  async function respondAppointment(appointmentId: string, status: "accepted" | "declined") {
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(API + "/appointments/" + appointmentId + "/respond", {
        method: "PATCH", headers, body: JSON.stringify({ status }),
      });
      const data = await response.json() as { message?: string };
      if (!response.ok) throw new Error(data.message ?? "ثبت پاسخ مصاحبه ناموفق بود.");
      setAppointments((old) => old.map((item) => item.id === appointmentId ? { ...item, status } : item));
      if (status === "accepted") {
        const appointment = appointments.find((item) => item.id === appointmentId);
        if (appointment) setApplications((old) => old.map((item) => item.id === appointment.applicationId ? { ...item, status: "interview" } : item));
      }
      setMessage(status === "accepted" ? "زمان مصاحبه را پذیرفتی." : "پیشنهاد مصاحبه رد شد.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "خطا در ثبت پاسخ مصاحبه."); }
    finally { setBusy(false); }
  }

  async function cancelAppointment(appointmentId: string) {
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(API + "/appointments/" + appointmentId + "/cancel", { method: "PATCH", headers });
      const data = await response.json() as { message?: string };
      if (!response.ok) throw new Error(data.message ?? "لغو مصاحبه ناموفق بود.");
      setAppointments((old) => old.map((item) => item.id === appointmentId ? { ...item, status: "cancelled" } : item));
      setMessage("مصاحبه لغو شد و کارفرما مطلع شد.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "خطا در لغو مصاحبه."); }
    finally { setBusy(false); }
  }

  async function withdraw(applicationId: string) {
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(API + "/applications/" + applicationId + "/withdraw", {
        method: "PATCH", headers,
      });
      const data = await response.json() as { message?: string };
      if (!response.ok) throw new Error(data.message ?? "انصراف از درخواست ناموفق بود.");
      setMessage("درخواست استخدام لغو شد.");
      await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "خطا در لغو درخواست."); }
    finally { setBusy(false); }
  }

  return <section className="container py-10">
    <div className="eyebrow">داشبورد کارجو</div><h1 className="mt-4 text-3xl font-extrabold">پروفایل و مسیر شغلی تو</h1>
    <p className="mt-3 text-sm text-[#647780]">اطلاعات و مهارت‌هایت را کامل کن تا پیشنهادهای مرتبط‌تری دریافت کنی.</p>
    {message && <p role="status" className="mt-5 rounded-xl border border-[#b9e3d4] bg-[#effaf5] p-3 text-sm text-[#176c58]">{message}</p>}
    {error && <p role="alert" className="mt-5 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>}
    <div className="mt-8 grid gap-6 lg:grid-cols-[1fr_1fr]">
      <section className="rounded-2xl border border-[#e5edeb] bg-white p-6">
        <h2 className="text-lg font-extrabold">اطلاعات حرفه‌ای</h2>
        {profile && <form onSubmit={saveProfile} className="mt-5 space-y-3">
          <label className="block text-sm font-semibold">نام و نام خانوادگی<input required value={profile.fullName} onChange={(e) => setProfile({ ...profile, fullName: e.target.value })} className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-3 py-3 outline-none focus:border-[#087e78]" /></label>
          <label className="block text-sm font-semibold">عنوان حرفه‌ای<input value={profile.headline ?? ""} onChange={(e) => setProfile({ ...profile, headline: e.target.value })} className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-3 py-3 outline-none focus:border-[#087e78]" placeholder="مثلاً توسعه‌دهنده بک‌اند" /></label>
          <div className="grid grid-cols-2 gap-3"><label className="block text-sm font-semibold">استان<input value={profile.province ?? ""} onChange={(e) => setProfile({ ...profile, province: e.target.value })} className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-3 py-3" /></label><label className="block text-sm font-semibold">شهر<input value={profile.city ?? ""} onChange={(e) => setProfile({ ...profile, city: e.target.value })} className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-3 py-3" /></label></div>
          <label className="block text-sm font-semibold">سابقه کار (سال)<input type="number" min="0" max="60" value={profile.experienceYears} onChange={(e) => setProfile({ ...profile, experienceYears: Number(e.target.value) })} className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-3 py-3" /></label>
          <label className="block text-sm font-semibold">درباره من<textarea rows={4} value={profile.bio ?? ""} onChange={(e) => setProfile({ ...profile, bio: e.target.value })} className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-3 py-3 outline-none focus:border-[#087e78]" /></label>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={profile.isPublic} onChange={(e) => setProfile({ ...profile, isPublic: e.target.checked })} /> انتشار عمومی پروفایل (قابل مشاهده برای همه)</label>
          <p className="text-xs leading-6 text-[#819096]">با فعال‌کردن این گزینه، نام، عنوان حرفه‌ای، معرفی، محدوده فعالیت، سابقه و مهارت‌ها برای بازدیدکنندگان صفحه عمومی قابل مشاهده می‌شود؛ اطلاعات تماس، حقوق مورد انتظار و فایل رزومه منتشر نمی‌شوند.</p>
          {profile.isPublic && <div className="rounded-xl bg-[#f0f8f5] p-3 text-xs leading-6 text-[#176c58]">پروفایل عمومی فعال است. <Link href={`/candidates/${profile.userId}`} className="font-bold underline">مشاهده صفحه عمومی</Link></div>}
          <label className="flex items-start gap-2 text-sm leading-6"><input type="checkbox" checked={profile.shareResumeWithEmployers} onChange={(e) => setProfile({ ...profile, shareResumeWithEmployers: e.target.checked })} className="mt-1" /> اجازه دریافت رزومه توسط کارفرمایانی که برای آگهی آن‌ها درخواست استخدام ارسال کرده‌ام</label>
          <button disabled={busy} className="btn btn-primary w-full">{busy ? "در حال ذخیره..." : "ذخیره پروفایل"}</button>
        </form>}
      </section>
      <section className="rounded-2xl border border-[#e5edeb] bg-white p-6">
        <div className="flex items-center justify-between gap-3"><h2 className="text-lg font-extrabold">مهارت‌های من</h2><span className="text-xs text-[#829297]">{selected.length} انتخاب‌شده</span></div>
        <p className="mt-2 text-xs leading-6 text-[#819096]">مهارت‌هایی را انتخاب کن که واقعاً در آن‌ها تجربه یا توانایی داری.</p>
        <div className="mt-4 flex max-h-[360px] flex-wrap gap-2 overflow-y-auto">
          {skills.map((skill) => <button key={skill.id} type="button" onClick={() => setSelected((old) => old.includes(skill.id) ? old.filter((id) => id !== skill.id) : [...old, skill.id])} className={"rounded-lg border px-3 py-2 text-xs " + (selected.includes(skill.id) ? "border-[#087e78] bg-[#eef8f4] font-bold text-[#087e78]" : "border-[#e5edeb] text-[#647780]")}>{skill.name}</button>)}
        </div>
        <button disabled={busy} onClick={saveSkills} className="btn btn-primary mt-5 w-full">{busy ? "در حال ذخیره..." : "ذخیره مهارت‌ها"}</button>
      </section>
    </div>
    <section className="mt-8 rounded-2xl border border-[#e5edeb] bg-white p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h2 className="text-lg font-extrabold">رزومه خصوصی</h2><p className="mt-1 text-xs leading-6 text-[#819096]">فقط PDF تا سقف ۱۰ مگابایت. فایل عمومی نمی‌شود و پیش از استفاده، از بررسی امنیتی عبور می‌کند.</p></div>
        {resume && <button type="button" disabled={resumeBusy} onClick={() => void downloadResume()} className="btn btn-quiet">دریافت رزومه فعلی</button>}
      </div>
      {resume ? <div className="mt-4 rounded-xl bg-[#f7faf9] p-4"><div className="font-semibold">{resume.originalFilename}</div><div className="mt-1 text-xs text-[#647780]">{(resume.sizeBytes / 1024 / 1024).toFixed(2)} مگابایت · اسکن امنیتی تأییدشده</div></div> : <p className="mt-4 text-sm text-[#819096]">هنوز رزومه‌ای ثبت نشده است.</p>}
      <form onSubmit={uploadResume} className="mt-5 flex flex-wrap items-center gap-3">
        <input type="file" accept=".pdf,application/pdf" onChange={(event) => setResumeFile(event.target.files?.[0] ?? null)} className="min-w-0 flex-1 text-sm file:ml-3 file:rounded-lg file:border-0 file:bg-[#eef8f4] file:px-3 file:py-2 file:font-semibold file:text-[#087e78]" />
        <button type="submit" disabled={resumeBusy || !resumeFile} className="btn btn-primary disabled:opacity-40">{resumeBusy ? "در حال بارگذاری و بررسی..." : "بارگذاری رزومه"}</button>
      </form>
    </section>
    <section className="mt-8 rounded-2xl border border-[#e5edeb] bg-white p-6">
      <div className="flex items-center justify-between"><h2 className="text-lg font-extrabold">پیشنهادهای متناسب با مهارت‌ها</h2><Link href="/jobs" className="text-xs font-bold text-[#087e78]">همه فرصت‌ها ←</Link></div>
      <div className="mt-4 grid gap-3 md:grid-cols-2">{recommendations.map((job) => <Link key={job.id} href={"/jobs/" + encodeURIComponent(job.slug)} className="rounded-xl border border-[#e5edeb] p-4 hover:border-[#a7d8c9]"><div className="font-bold">{job.title}</div><div className="mt-2 text-xs text-[#647780]">{job.companyName} · {job.city ?? "محدوده نامشخص"}</div><div className="mt-3 text-xs font-bold text-[#087e78]">{job.matchingSkills} مهارت مشترک</div></Link>)}{recommendations.length === 0 && <p className="text-sm text-[#819096]">با تکمیل مهارت‌ها، پیشنهادهای شغلی اینجا نمایش داده می‌شوند.</p>}</div>
    </section>
    <section className="mt-8 rounded-2xl border border-[#e5edeb] bg-white p-6">
      <h2 className="text-lg font-extrabold">آگهی‌های ذخیره‌شده</h2>
      <div className="mt-4 grid gap-3 md:grid-cols-2">{savedJobs.map((job) => <Link key={job.id} href={"/jobs/" + encodeURIComponent(job.slug)} className="rounded-xl border border-[#e5edeb] p-4 hover:border-[#a7d8c9]"><div className="font-bold">{job.title}</div><div className="mt-2 text-xs text-[#647780]">{job.companyName} · {job.city ?? "شهر نامشخص"}</div></Link>)}{savedJobs.length === 0 && <p className="text-sm text-[#819096]">هنوز آگهی‌ای ذخیره نکرده‌ای.</p>}</div>
    </section>
    <section className="mt-8 rounded-2xl border border-[#e5edeb] bg-white p-6">
      <div><h2 className="text-lg font-extrabold">جستجوهای ذخیره‌شده</h2><p className="mt-2 text-xs leading-6 text-[#819096]">اعلان ایمیلی فقط برای نشانی ایمیل تأییدشده ارسال می‌شود. تنظیمات هر جستجو مستقل است.</p></div>
      <div className="mt-4 space-y-3">{savedSearches.map((search) => {
        const params = new URLSearchParams();
        for (const [key, value] of Object.entries(search.filters)) if (value) params.set(key, value);
        const summary = [search.filters.q, search.filters.city, search.filters.employmentType, search.filters.workplaceMode, search.filters.categoryId ? "دسته‌بندی" : "", search.filters.skillId ? "مهارت" : ""].filter(Boolean).join(" · ") || "فیلترهای ذخیره‌شده";
        return <div key={search.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[#f7faf9] p-4">
          <div className="min-w-0"><div className="font-bold">{search.name}</div><div className="mt-1 text-xs text-[#647780]">{summary}</div><Link href={"/jobs?" + params.toString()} className="mt-2 inline-flex text-xs font-bold text-[#087e78]">اجرای دوباره جستجو ←</Link></div>
          <div className="flex items-center gap-3"><label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={search.emailEnabled} disabled={busy} onChange={(event) => void updateSavedSearch(search.id, event.target.checked)} /> اعلان ایمیلی</label><button type="button" disabled={busy} onClick={() => void deleteSavedSearch(search.id)} className="text-xs font-semibold text-red-600 disabled:opacity-40">حذف</button></div>
        </div>;
      })}{savedSearches.length === 0 && <p className="text-sm text-[#819096]">هنوز جستجویی ذخیره نکرده‌ای. از صفحه فرصت‌های شغلی می‌توانی فیلترهای فعلی را ذخیره کنی.</p>}</div>
    </section>
    <section className="mt-8 rounded-2xl border border-[#e5edeb] bg-white p-6">
      <div><h2 className="text-lg font-extrabold">مصاحبه‌های من</h2><p className="mt-2 text-xs leading-6 text-[#819096]">پیشنهادهای زمان مصاحبه را بررسی کن و پاسخ خود را ثبت کن.</p></div>
      <div className="mt-4 space-y-3">{appointments.map((appointment) => {
        const statusLabel: Record<string, string> = { proposed: "در انتظار پاسخ شما", accepted: "پذیرفته‌شده", declined: "ردشده", cancelled: "لغوشده", completed: "تکمیل‌شده" };
        const modeLabel: Record<string, string> = { in_person: "حضوری", video: "آنلاین", phone: "تلفنی" };
        return <article key={appointment.id} className="rounded-xl bg-[#f7faf9] p-4">
          <div className="flex flex-wrap items-start justify-between gap-3"><div><div className="font-bold">{appointment.jobTitle}</div><div className="mt-1 text-xs text-[#647780]">{appointment.companyName}</div><div className="mt-2 text-xs text-[#647780]">{new Date(appointment.scheduledAt).toLocaleString("fa-IR")} · {appointment.durationMinutes} دقیقه · {modeLabel[appointment.mode] ?? appointment.mode}</div></div><span className="rounded-lg bg-white px-3 py-2 text-xs font-semibold">{statusLabel[appointment.status] ?? appointment.status}</span></div>
          {appointment.location && <p className="mt-2 text-xs leading-6">نشانی: {appointment.location}</p>}
          {appointment.meetingUrl && <a href={appointment.meetingUrl} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex max-w-full break-all text-xs font-bold text-[#087e78]">لینک جلسه: {appointment.meetingUrl} ←</a>}
          {appointment.note && <p className="mt-2 text-xs leading-6 text-[#647780]">{appointment.note}</p>}
          {appointment.status === "proposed" && <div className="mt-3 flex flex-wrap gap-2"><button type="button" disabled={busy} onClick={() => void respondAppointment(appointment.id, "accepted")} className="rounded-lg bg-[#eaf6f1] px-3 py-2 text-xs font-semibold text-[#087e78]">پذیرش زمان</button><button type="button" disabled={busy} onClick={() => void respondAppointment(appointment.id, "declined")} className="rounded-lg bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">رد پیشنهاد</button></div>}
          {appointment.status === "accepted" && <button type="button" disabled={busy} onClick={() => void cancelAppointment(appointment.id)} className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">لغو مصاحبه پذیرفته‌شده</button>}
        </article>;
      })}{appointments.length === 0 && <p className="text-sm text-[#819096]">هنوز پیشنهاد مصاحبه‌ای دریافت نکرده‌ای.</p>}</div>
    </section>
    <section className="mt-8 rounded-2xl border border-[#e5edeb] bg-white p-6">
      <h2 className="text-lg font-extrabold">درخواست‌های استخدام من</h2>
      <div className="mt-4 space-y-3">{applications.map((application) => <div key={application.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[#f7faf9] p-4"><div><Link href={"/jobs/" + encodeURIComponent(application.jobSlug)} className="font-bold hover:text-[#087e78]">{application.jobTitle}</Link><div className="mt-1 text-xs text-[#647780]">{application.companyName}</div></div><div className="flex items-center gap-2"><span className="rounded-lg bg-white px-3 py-2 text-xs font-bold text-[#54716c]">{statusLabels[application.status] ?? application.status}</span>{!["hired", "rejected", "withdrawn"].includes(application.status) && <button disabled={busy} onClick={() => withdraw(application.id)} className="text-xs font-semibold text-red-600">انصراف</button>}</div></div>)}{applications.length === 0 && <p className="text-sm text-[#819096]">هنوز برای آگهی‌ای درخواست نفرستاده‌ای.</p>}</div>
    </section>
  </section>;
}
