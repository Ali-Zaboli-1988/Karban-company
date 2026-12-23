"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { TaxonomyManagement } from "./taxonomy-management";
import { SupportQueue } from "./support-queue";
import { CandidateProfilesManagement } from "./candidate-profiles-management";

const API = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000/api/v1";
type Summary = { users: number; jobs: number; pendingJobs: number; pendingCompanies: number };
type PendingJob = {
  id: string; title: string; description: string; requirements: string; benefits: string | null;
  employmentType: string; workplaceMode: string; city: string | null; province: string | null;
  salaryMinRial: number | null; salaryMaxRial: number | null; salaryIsNegotiable: boolean;
  experienceMinYears: number; expiresAt: string | null; createdAt: string;
  companyId: string; companyName: string; companyDescription: string | null;
  companyWebsite: string | null; companyIndustry: string | null; companySizeRange: string | null;
  companyCity: string | null; companyProvince: string | null; companyVerification: string;
};
type PendingCompany = {
  id: string; name: string; description: string | null; website: string | null;
  industry: string | null; sizeRange: string | null; city: string | null; province: string | null; createdAt: string; verificationDocumentCount: number;
};
type CompanyDocument = { id: string; originalFilename: string; contentType: string; sizeBytes: number; status: string; scanStatus: string; createdAt: string; ownerUserId: string };
type AdminReport = { id: string; targetType: string; targetId: string; targetLabel: string | null; reason: string; details: string | null; reporterEmail: string; jobTitle: string | null; companyName: string | null; createdAt: string; moderationAction: string | null; resolutionNote: string | null };
type AdminAppeal = { id: string; reportId: string; appellantUserId: string; appellantEmail: string; reason: string; status: string; createdAt: string; targetType: string; targetId: string; targetLabel: string | null; moderationAction: string | null };

export function AdminDashboard({ token, userId }: { token: string; userId: string }) {
  const headers = useMemo(() => ({ Authorization: "Bearer " + token, "Content-Type": "application/json" }), [token]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [jobs, setJobs] = useState<PendingJob[]>([]);
  const [companies, setCompanies] = useState<PendingCompany[]>([]);
  const [reports, setReports] = useState<AdminReport[]>([]);
  const [appeals, setAppeals] = useState<AdminAppeal[]>([]);
  const [companyDocuments, setCompanyDocuments] = useState<Record<string, CompanyDocument[]>>({});
  const [documentsBusyId, setDocumentsBusyId] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busyId, setBusyId] = useState("");
  const [companyNotes, setCompanyNotes] = useState<Record<string, string>>({});
  const [jobReasons, setJobReasons] = useState<Record<string, string>>({});
  const [reportNotes, setReportNotes] = useState<Record<string, string>>({});
  const [appealNotes, setAppealNotes] = useState<Record<string, string>>({});
  const [resumeAccessNotes, setResumeAccessNotes] = useState<Record<string, string>>({});
  const [resumeAccessUrls, setResumeAccessUrls] = useState<Record<string, string>>({});
  const [resumeAccessBusyId, setResumeAccessBusyId] = useState("");

  const load = useCallback(async () => {
    const [summaryRes, jobsRes, companiesRes, reportsRes, appealsRes] = await Promise.all([
      fetch(API + "/admin/overview", { headers }),
      fetch(API + "/admin/jobs/pending", { headers }),
      fetch(API + "/admin/companies/pending", { headers }),
      fetch(API + "/admin/reports", { headers }),
      fetch(API + "/admin/appeals", { headers }),
    ]);
    for (const response of [summaryRes, jobsRes, companiesRes, reportsRes, appealsRes]) {
      if (!response.ok) throw new Error("دریافت اطلاعات پنل مدیریت ناموفق بود.");
    }
    setSummary(await summaryRes.json() as Summary);
    setJobs(await jobsRes.json() as PendingJob[]);
    setCompanies(await companiesRes.json() as PendingCompany[]);
    setReports(await reportsRes.json() as AdminReport[]);
    setAppeals(await appealsRes.json() as AdminAppeal[]);
  }, [headers]);

  useEffect(() => { void Promise.resolve().then(load).catch((cause) => setError(cause instanceof Error ? cause.message : "خطا در بارگذاری.")); }, [load]);

  async function loadCompanyDocuments(companyId: string) {
    setDocumentsBusyId(companyId); setError("");
    try {
      const response = await fetch(API + "/admin/companies/" + companyId + "/documents", { headers });
      const data = await response.json() as CompanyDocument[] & { message?: string };
      if (!response.ok) throw new Error(data.message ?? "دریافت مدارک شرکت ناموفق بود.");
      setCompanyDocuments((current) => ({ ...current, [companyId]: data }));
      const cleanPendingCount = data.filter((document) => document.status === 'quarantined' && document.scanStatus === 'clean').length;
      setCompanies((current) => current.map((company) => company.id === companyId
        ? { ...company, verificationDocumentCount: cleanPendingCount }
        : company));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "دریافت مدارک شرکت ناموفق بود.");
    } finally {
      setDocumentsBusyId("");
    }
  }

  async function downloadCompanyDocument(fileId: string) {
    setError("");
    try {
      const response = await fetch(API + "/admin/company-documents/" + fileId + "/download", { headers });
      const data = await response.json() as { url?: string; message?: string };
      if (!response.ok || !data.url) throw new Error(data.message ?? "دریافت لینک مدرک ناموفق بود.");
      window.location.assign(data.url);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "دریافت مدرک ناموفق بود.");
    }
  }

  async function reviewCompany(id: string, status: "verified" | "rejected") {
    const note = companyNotes[id]?.trim() ?? "";
    if (status === "verified" && (!companyDocuments[id] || companyDocuments[id].filter((document) => document.status === "quarantined" && document.scanStatus === "clean").length === 0)) { setError("ابتدا مدارک سالم شرکت را باز کنید و بررسی کنید؛ سپس امکان تأیید فعال می‌شود."); return; }
    if (note.length < 5) { setError("برای ثبت نتیجه بررسی شرکت، دلیل حداقل ۵ کاراکتری وارد کنید."); return; }
    setBusyId(id); setError(""); setMessage("");
    try {
      const response = await fetch(API + "/admin/companies/" + id + "/review", { method: "PATCH", headers, body: JSON.stringify({ status, note }) });
      const data = await response.json() as { message?: string };
      if (!response.ok) throw new Error(data.message ?? "ثبت نتیجه بررسی شرکت ناموفق بود.");
      setMessage(status === "verified" ? "شرکت تأیید شد." : "شرکت رد شد.");
      await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "خطا."); }
    finally { setBusyId(""); }
  }

  async function reviewJob(id: string, action: "approve" | "reject") {
    const reason = jobReasons[id]?.trim() ?? "";
    if (action === "reject" && reason.length < 5) { setError("برای رد آگهی، دلیل حداقل ۵ کاراکتری وارد کنید."); return; }
    setBusyId(id); setError(""); setMessage("");
    try {
      const response = await fetch(API + "/admin/jobs/" + id + "/review", { method: "PATCH", headers, body: JSON.stringify({ action, reason: reason || undefined }) });
      const data = await response.json() as { message?: string };
      if (!response.ok) throw new Error(data.message ?? "ثبت نتیجه بررسی آگهی ناموفق بود.");
      setMessage(action === "approve" ? "آگهی منتشر شد." : "آگهی رد شد.");
      await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "خطا."); }
    finally { setBusyId(""); }
  }

  async function reviewReport(id: string, status: "reviewed" | "dismissed" | "actioned", action?: "hide_content" | "suspend_user") {
    const resolutionNote = reportNotes[id]?.trim() ?? "";
    if (status === "actioned" && resolutionNote.length < 10) { setError("برای اقدام نظارتی، دلیل حداقل ۱۰ کاراکتری وارد کنید."); return; }
    setBusyId(id); setError(""); setMessage("");
    try {
      const response = await fetch(API + "/admin/reports/" + id, {
        method: "PATCH", headers,
        body: JSON.stringify({ status, action, resolutionNote: resolutionNote || undefined }),
      });
      const data = await response.json() as { message?: string };
      if (!response.ok) throw new Error(data.message ?? "رسیدگی به گزارش ناموفق بود.");
      setMessage(status === "actioned" ? "اقدام نظارتی ثبت شد و امکان اعتراض برای مالک محتوا فراهم شد." : "گزارش رسیدگی شد.");
      await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "خطا."); }
    finally { setBusyId(""); }
  }

  async function accessCandidateResume(reportId: string) {
    const reason = resumeAccessNotes[reportId]?.trim() ?? "";
    if (reason.length < 10 || reason.length > 500) { setError("دلیل دسترسی به رزومه باید بین ۱۰ تا ۵۰۰ نویسه باشد."); return; }
    setResumeAccessBusyId(reportId); setError(""); setMessage("");
    setResumeAccessUrls((current) => { const next = { ...current }; delete next[reportId]; return next; });
    try {
      const response = await fetch(API + "/admin/reports/" + reportId + "/candidate-resume-access", {
        method: "POST", headers, body: JSON.stringify({ reason }),
      });
      const data = await response.json() as { url?: string; message?: string; expiresInSeconds?: number };
      if (!response.ok || !data.url) throw new Error(data.message ?? "دریافت دسترسی محدود رزومه ناموفق بود.");
      setResumeAccessUrls((current) => ({ ...current, [reportId]: data.url! }));
      setMessage("دسترسی موقت رزومه صادر شد؛ لینک حداکثر ۱۲۰ ثانیه اعتبار دارد و در Audit Log ثبت شده است.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "خطا در صدور دسترسی رزومه."); }
    finally { setResumeAccessBusyId(""); }
  }

  async function reviewAppeal(id: string, status: "accepted" | "rejected") {
    const decisionNote = appealNotes[id]?.trim() ?? "";
    if (decisionNote.length < 10) { setError("برای تصمیم اعتراض، توضیح حداقل ۱۰ کاراکتری وارد کنید."); return; }
    setBusyId(id); setError(""); setMessage("");
    try {
      const response = await fetch(API + "/admin/appeals/" + id, {
        method: "PATCH", headers, body: JSON.stringify({ status, decisionNote }),
      });
      const data = await response.json() as { message?: string };
      if (!response.ok) throw new Error(data.message ?? "بررسی اعتراض ناموفق بود.");
      setMessage(status === "accepted" ? "اعتراض پذیرفته شد و وضعیت قبلی تا حد مجاز بازگردانده شد." : "اعتراض رد شد.");
      await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "خطا."); }
    finally { setBusyId(""); }
  }



  return <section className="container py-10">
    <div className="eyebrow">مدیریت کاربان</div><h1 className="mt-4 text-3xl font-extrabold">مرکز کنترل و بازبینی</h1>
    <p className="mt-3 text-sm text-[#647780]">پیش از انتشار، اعتبار شرکت و محتوای آگهی را بررسی کنید.</p>
    {message && <p role="status" className="mt-5 rounded-xl border border-[#b9e3d4] bg-[#effaf5] p-3 text-sm text-[#176c58]">{message}</p>}
    {error && <p role="alert" className="mt-5 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>}
    <div className="mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {[["کاربران", summary?.users], ["کل آگهی‌ها", summary?.jobs], ["آگهی در صف", summary?.pendingJobs], ["شرکت در صف", summary?.pendingCompanies]].map(([label, value]) => <article key={String(label)} className="rounded-2xl border border-[#e5edeb] bg-white p-5"><div className="text-xs text-[#819096]">{label}</div><div className="mt-2 text-2xl font-extrabold">{value === undefined ? "—" : new Intl.NumberFormat("fa-IR").format(Number(value))}</div></article>)}
    </div>
    <TaxonomyManagement token={token} />
    <SupportQueue token={token} userId={userId} role="admin" />
    <CandidateProfilesManagement token={token} />
    <section className="mt-8 rounded-2xl border border-[#e5edeb] bg-white p-6">
      <div className="flex items-center justify-between"><h2 className="text-lg font-extrabold">تأیید شرکت‌ها</h2><span className="text-xs text-[#819096]">{companies.length} مورد</span></div>
      <div className="mt-4 space-y-3">{companies.map((company) => <article key={company.id} className="rounded-xl bg-[#f7faf9] p-4"><div className="font-bold">{company.name}</div><div className="mt-1 text-xs text-[#647780]">{company.industry ?? "حوزه نامشخص"} · {company.sizeRange ?? "اندازه نامشخص"} · {[company.city, company.province].filter(Boolean).join("، ") || "مکان نامشخص"}</div><div className="mt-2 flex flex-wrap items-center gap-3"><span className="text-xs text-[#647780]">{company.verificationDocumentCount} مدرک سالم و آماده بررسی</span><button type="button" disabled={documentsBusyId === company.id} onClick={() => void loadCompanyDocuments(company.id)} className="text-xs font-bold text-[#087e78]">{documentsBusyId === company.id ? "در حال دریافت..." : "مشاهده مدارک"}</button></div>{companyDocuments[company.id] && <div className="mt-3 space-y-2 rounded-lg border border-[#e5edeb] bg-white p-3">{companyDocuments[company.id].map((document) => <div key={document.id} className="flex flex-wrap items-center justify-between gap-2 text-xs"><span>{document.originalFilename} · {document.scanStatus === "clean" ? "اسکن سالم" : document.scanStatus === "infected" ? "ناسالم" : "در انتظار اسکن"} · {document.status}</span>{document.scanStatus === "clean" && document.status !== "rejected" && <button type="button" onClick={() => void downloadCompanyDocument(document.id)} className="font-bold text-[#087e78]">دریافت</button>}</div>)}{companyDocuments[company.id].length === 0 && <p className="text-xs text-[#819096]">مدرکی ثبت نشده است.</p>}</div>}{company.description && <p className="mt-3 whitespace-pre-wrap text-sm leading-7 text-[#526970]">{company.description}</p>}{company.website && <a href={company.website} target="_blank" rel="noreferrer" className="mt-2 inline-block text-xs text-[#087e78]">وب‌سایت شرکت: {company.website}</a>}<input value={companyNotes[company.id] ?? ""} onChange={(event) => setCompanyNotes((current) => ({ ...current, [company.id]: event.target.value }))} maxLength={2000} placeholder="نتیجه بررسی، روش احراز و مستندات (حداقل ۵ نویسه)" className="mt-3 w-full rounded-lg border border-[#dfe9e5] bg-white px-3 py-2 text-xs outline-none focus:border-[#087e78]" /><div className="mt-3 flex gap-2"><button disabled={!!busyId || !companyDocuments[company.id] || !companyDocuments[company.id].some((document) => document.status === "quarantined" && document.scanStatus === "clean") || (companyNotes[company.id] ?? "").trim().length < 5} onClick={() => reviewCompany(company.id, "verified")} className="btn btn-primary !px-3 !py-2 !text-xs disabled:opacity-40">تأیید شرکت</button><button disabled={!!busyId || (companyNotes[company.id] ?? "").trim().length < 5} onClick={() => reviewCompany(company.id, "rejected")} className="btn btn-quiet !px-3 !py-2 !text-xs disabled:opacity-40">رد شرکت</button></div></article>)}{companies.length === 0 && <p className="text-sm text-[#819096]">شرکتی در صف بازبینی نیست.</p>}</div>
    </section>
    <section className="mt-8 rounded-2xl border border-[#e5edeb] bg-white p-6">
      <div className="flex items-center justify-between"><h2 className="text-lg font-extrabold">بازبینی آگهی‌ها</h2><span className="text-xs text-[#819096]">{jobs.length} مورد</span></div>
      <div className="mt-4 space-y-3">{jobs.map((job) => <article key={job.id} className="rounded-xl bg-[#f7faf9] p-4"><div className="flex flex-wrap items-start justify-between gap-3"><div><div className="font-bold">{job.title}</div><div className="mt-1 text-xs text-[#647780]">{job.companyName} · {[job.city, job.province].filter(Boolean).join("، ") || "مکان نامشخص"}</div><div className="mt-1 text-xs text-[#647780]">{job.employmentType} · {job.workplaceMode} · حداقل سابقه: {job.experienceMinYears} سال</div></div><span className="rounded-lg bg-white px-3 py-2 text-xs text-[#647780]">{job.companyVerification === "verified" ? "شرکت تأییدشده" : "شرکت تأییدنشده"}</span></div><div className="mt-4 rounded-lg border border-[#e4ece8] bg-white p-3"><h3 className="text-xs font-bold text-[#344b44]">شرح آگهی</h3><p className="mt-2 whitespace-pre-wrap text-sm leading-7 text-[#526970]">{job.description}</p><h3 className="mt-4 text-xs font-bold text-[#344b44]">شرایط و مهارت‌های موردنیاز</h3><p className="mt-2 whitespace-pre-wrap text-sm leading-7 text-[#526970]">{job.requirements}</p>{job.benefits && <><h3 className="mt-4 text-xs font-bold text-[#344b44]">مزایا</h3><p className="mt-2 whitespace-pre-wrap text-sm leading-7 text-[#526970]">{job.benefits}</p></>}<div className="mt-3 text-xs text-[#647780]">{job.salaryIsNegotiable ? "حقوق توافقی" : "حقوق: " + (job.salaryMinRial ? new Intl.NumberFormat("fa-IR").format(job.salaryMinRial) : "—") + " تا " + (job.salaryMaxRial ? new Intl.NumberFormat("fa-IR").format(job.salaryMaxRial) : "—") + " ریال"}</div></div><div className="mt-3 rounded-lg bg-[#eef4f1] p-3"><h3 className="text-xs font-bold text-[#344b44]">اطلاعات شرکت</h3><p className="mt-2 text-sm font-semibold">{job.companyName}</p>{job.companyDescription && <p className="mt-2 whitespace-pre-wrap text-sm leading-7 text-[#526970]">{job.companyDescription}</p>}{job.companyWebsite && <a href={job.companyWebsite} target="_blank" rel="noreferrer" className="mt-2 inline-block text-xs text-[#087e78]">{job.companyWebsite}</a>}<p className="mt-2 text-xs text-[#647780]">{job.companyIndustry ?? "حوزه نامشخص"} · {job.companySizeRange ?? "اندازه نامشخص"} · {job.companyVerification === "verified" ? "تأییدشده" : "نیازمند تأیید"}</p></div><input value={jobReasons[job.id] ?? ""} onChange={(event) => setJobReasons((current) => ({ ...current, [job.id]: event.target.value }))} maxLength={2000} placeholder="دلیل رد آگهی (برای رد الزامی است)" className="mt-3 w-full rounded-lg border border-[#dfe9e5] bg-white px-3 py-2 text-xs outline-none focus:border-[#087e78]" /><div className="mt-3 flex gap-2"><button disabled={!!busyId || job.companyVerification !== "verified"} onClick={() => reviewJob(job.id, "approve")} className="btn btn-primary !px-3 !py-2 !text-xs disabled:opacity-40">انتشار آگهی</button><button disabled={!!busyId || (jobReasons[job.id] ?? "").trim().length < 5} onClick={() => reviewJob(job.id, "reject")} className="btn btn-quiet !px-3 !py-2 !text-xs disabled:opacity-40">رد آگهی</button></div>{job.companyVerification !== "verified" && <p className="mt-2 text-xs text-amber-700">ابتدا شرکت را تأیید کنید؛ سپس امکان انتشار آگهی فعال می‌شود.</p>}</article>)}{jobs.length === 0 && <p className="text-sm text-[#819096]">آگهی‌ای در صف بازبینی نیست.</p>}</div>
    </section>
    <section className="mt-8 rounded-2xl border border-[#e5edeb] bg-white p-6">
      <div className="flex items-center justify-between"><h2 className="text-lg font-extrabold">گزارش‌های تخلف</h2><span className="text-xs text-[#819096]">{reports.length} مورد</span></div>
      <div className="mt-4 space-y-3">{reports.map((report) => {
        const targetLabels: Record<string, string> = { job: "آگهی", company: "شرکت", profile: "پروفایل کارجو", message: "پیام", user: "حساب کاربری" };
        const reasonLabels: Record<string, string> = { fake_job: "آگهی جعلی", discrimination: "تبعیض", payment_request: "درخواست وجه", misleading: "اطلاعات گمراه‌کننده", harassment: "آزار و رفتار نامناسب", spam: "هرزنامه", privacy: "نقض حریم خصوصی", impersonation: "جعل هویت", other: "سایر" };
        return <article key={report.id} className="rounded-xl bg-[#f7faf9] p-4">
          <div className="font-bold">{targetLabels[report.targetType] ?? report.targetType}: {report.targetLabel ?? report.jobTitle ?? report.companyName ?? report.targetId}</div>
          <div className="mt-1 text-xs text-[#647780]">گزارش‌دهنده: {report.reporterEmail} · دلیل: {reasonLabels[report.reason] ?? report.reason} · {new Date(report.createdAt).toLocaleString("fa-IR")}</div>
          {report.details && <p className="mt-2 text-sm leading-7 text-[#526970]">{report.details}</p>}
          <textarea value={reportNotes[report.id] ?? ""} onChange={(event) => setReportNotes((current) => ({ ...current, [report.id]: event.target.value }))} maxLength={2000} rows={2} placeholder="دلیل تصمیم و مستندات بررسی (برای اقدام حداقل ۱۰ نویسه)" className="mt-3 w-full rounded-lg border border-[#dfe9e5] bg-white px-3 py-2 text-xs" />
          {(report.targetType === "profile" || report.targetType === "user") && <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3">
            <p className="text-xs leading-6 text-amber-900">مشاهده رزومه خصوصی فقط برای رسیدگی به همین پرونده مجاز است؛ دلیل مشخص ثبت کنید. لینک صادرشده حداکثر ۱۲۰ ثانیه اعتبار دارد.</p>
            <textarea value={resumeAccessNotes[report.id] ?? ""} onChange={(event) => setResumeAccessNotes((current) => ({ ...current, [report.id]: event.target.value }))} maxLength={500} rows={2} placeholder="دلیل ضروری مشاهده رزومه (حداقل ۱۰ نویسه)" className="mt-2 w-full rounded-lg border border-amber-200 bg-white px-3 py-2 text-xs" />
            <div className="mt-2 flex flex-wrap items-center gap-3"><button type="button" disabled={!!busyId || resumeAccessBusyId === report.id || (resumeAccessNotes[report.id] ?? "").trim().length < 10} onClick={() => void accessCandidateResume(report.id)} className="rounded-lg bg-amber-700 px-3 py-2 text-xs font-semibold text-white disabled:opacity-40">{resumeAccessBusyId === report.id ? "در حال صدور دسترسی..." : "صدور لینک موقت رزومه"}</button>{resumeAccessUrls[report.id] && <a href={resumeAccessUrls[report.id]} target="_blank" rel="noreferrer" className="text-xs font-bold text-[#087e78]">باز کردن رزومه (لینک موقت)</a>}</div>
          </div>}
          <div className="mt-3 flex flex-wrap gap-2">
            {report.targetType !== "user" && <button disabled={!!busyId} onClick={() => void reviewReport(report.id, "actioned", "hide_content")} className="rounded-lg bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-800">مخفی‌سازی محتوا</button>}
            {(report.targetType === "user" || report.targetType === "profile") && <button disabled={!!busyId} onClick={() => void reviewReport(report.id, "actioned", "suspend_user")} className="rounded-lg bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">تعلیق حساب</button>}
            <button disabled={!!busyId} onClick={() => void reviewReport(report.id, "reviewed")} className="btn btn-primary !px-3 !py-2 !text-xs">بررسی بدون اقدام</button>
            <button disabled={!!busyId} onClick={() => void reviewReport(report.id, "dismissed")} className="btn btn-quiet !px-3 !py-2 !text-xs">رد گزارش</button>
          </div>
        </article>;
      })}{reports.length === 0 && <p className="text-sm text-[#819096]">گزارش بازی برای بررسی وجود ندارد.</p>}</div>
    </section>
    <section className="mt-8 rounded-2xl border border-[#e5edeb] bg-white p-6">
      <div className="flex items-center justify-between"><h2 className="text-lg font-extrabold">اعتراض‌های نظارتی</h2><span className="text-xs text-[#819096]">{appeals.length} مورد باز</span></div>
      <div className="mt-4 space-y-3">{appeals.map((appeal) => <article key={appeal.id} className="rounded-xl bg-[#f7faf9] p-4">
        <div className="font-bold">{appeal.targetType}: {appeal.targetLabel ?? appeal.targetId}</div>
        <div className="mt-1 text-xs text-[#647780]">معترض: {appeal.appellantEmail} · نوع اقدام: {appeal.moderationAction ?? "نامشخص"}</div>
        <p className="mt-2 whitespace-pre-wrap text-sm leading-7 text-[#526970]">{appeal.reason}</p>
        {(appeal.targetType === "profile" || appeal.targetType === "user") && <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3">
          <p className="text-xs leading-6 text-amber-900">در صورت ضرورت برای بررسی اعتراض، دلیل مشاهده رزومه را ثبت کنید. لینک موقت حداکثر ۱۲۰ ثانیه معتبر است.</p>
          <textarea value={resumeAccessNotes[appeal.reportId] ?? ""} onChange={(event) => setResumeAccessNotes((current) => ({ ...current, [appeal.reportId]: event.target.value }))} maxLength={500} rows={2} placeholder="دلیل ضروری مشاهده رزومه (حداقل ۱۰ نویسه)" className="mt-2 w-full rounded-lg border border-amber-200 bg-white px-3 py-2 text-xs" />
          <div className="mt-2 flex flex-wrap items-center gap-3"><button type="button" disabled={!!busyId || resumeAccessBusyId === appeal.reportId || (resumeAccessNotes[appeal.reportId] ?? "").trim().length < 10} onClick={() => void accessCandidateResume(appeal.reportId)} className="rounded-lg bg-amber-700 px-3 py-2 text-xs font-semibold text-white disabled:opacity-40">{resumeAccessBusyId === appeal.reportId ? "در حال صدور دسترسی..." : "صدور لینک موقت رزومه"}</button>{resumeAccessUrls[appeal.reportId] && <a href={resumeAccessUrls[appeal.reportId]} target="_blank" rel="noreferrer" className="text-xs font-bold text-[#087e78]">باز کردن رزومه (لینک موقت)</a>}</div>
        </div>}
        <textarea value={appealNotes[appeal.id] ?? ""} onChange={(event) => setAppealNotes((current) => ({ ...current, [appeal.id]: event.target.value }))} maxLength={2000} rows={2} placeholder="دلیل تصمیم درباره اعتراض (حداقل ۱۰ نویسه)" className="mt-3 w-full rounded-lg border border-[#dfe9e5] bg-white px-3 py-2 text-xs" />
        <div className="mt-3 flex flex-wrap gap-2"><button disabled={!!busyId} onClick={() => void reviewAppeal(appeal.id, "accepted")} className="btn btn-primary !px-3 !py-2 !text-xs">پذیرش اعتراض و بازگردانی</button><button disabled={!!busyId} onClick={() => void reviewAppeal(appeal.id, "rejected")} className="btn btn-quiet !px-3 !py-2 !text-xs">رد اعتراض</button></div>
      </article>)}{appeals.length === 0 && <p className="text-sm text-[#819096]">اعتراض بازی برای بررسی وجود ندارد.</p>}</div>
    </section>

  </section>;
}
