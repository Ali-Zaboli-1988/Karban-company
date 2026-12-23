"use client";

import Link from "next/link";
import { AppointmentProposalForm } from "./appointment-proposal-form";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";

const API = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000/api/v1";
type Company = { id: string; name: string; verificationStatus: string; slug: string; memberRole: string };
type CompanyDocument = { id: string; originalFilename: string; contentType: string; sizeBytes: number; status: string; scanStatus: string; createdAt: string };
type Skill = { id: string; name: string };
type Category = { id: string; name: string };
type Job = { id: string; title: string; slug: string; status: string; city: string | null; createdAt: string };
type EmployerStats = {
  totalJobs: number;
  publishedJobs: number;
  pendingReviewJobs: number;
  totalViews: number;
  totalApplications: number;
  pipelineApplications: number;
  applicationStatusCounts: Record<string, number>;
  recentApplications: Array<{ id: string; status: string; createdAt: string; jobTitle: string; candidateName: string; city: string | null }>;
  topJobs: Array<{ id: string; title: string; status: string; viewCount: number; applicationCount: number }>;
};
type Applicant = { id: string; status: string; coverLetter: string | null; candidateId: string; candidateName: string; headline: string | null; city: string | null; experienceYears: number; canDownloadResume: boolean; conversationId: string | null };
type EmployerAppointment = { id: string; applicationId: string; candidateId: string; scheduledAt: string; durationMinutes: number; mode: string; location: string | null; meetingUrl: string | null; note: string | null; status: string; jobTitle: string; candidateName: string; candidateCity: string | null };
type CompanyInvitation = { id: string; email: string; memberRole: "recruiter" | "viewer"; status: string; expiresAt: string; createdAt: string; acceptedAt: string | null; revokedAt: string | null };
type CompanyMember = { userId: string; email: string; memberRole: string; userStatus: string; joinedAt: string };
type CompanyOwnershipTransfer = { id: string; targetEmail: string; formerOwnerRole: "recruiter" | "viewer"; status: string; expiresAt: string; createdAt: string; acceptedAt: string | null; revokedAt: string | null };
const jobStatus: Record<string, string> = { draft: "پیش‌نویس", pending_review: "در انتظار بازبینی", published: "منتشرشده", paused: "متوقف", closed: "بسته", rejected: "ردشده", expired: "منقضی" };
const applicationStatusLabels: Record<string, string> = { submitted: "ارسال‌شده", viewed: "مشاهده‌شده", shortlisted: "انتخاب اولیه", interview: "مصاحبه", offered: "پیشنهاد همکاری", hired: "استخدام‌شده", rejected: "ردشده", withdrawn: "انصراف" };

export function EmployerDashboard({ token }: { token: string }) {
  const headers = useMemo(() => ({ Authorization: "Bearer " + token, "Content-Type": "application/json" }), [token]);
  const [company, setCompany] = useState<Company | null>(null);
  const [companyLoading, setCompanyLoading] = useState(true);
  const [companyDocuments, setCompanyDocuments] = useState<CompanyDocument[]>([]);
  const [documentFile, setDocumentFile] = useState<File | null>(null);
  const [documentBusy, setDocumentBusy] = useState(false);
  const [companyName, setCompanyName] = useState("");
  const [industry, setIndustry] = useState("");
  const [city, setCity] = useState("");
  const [province, setProvince] = useState("");
  const [website, setWebsite] = useState("");
  const [jobs, setJobs] = useState<Job[]>([]);
  const [stats, setStats] = useState<EmployerStats | null>(null);
  const [selectedJobId, setSelectedJobId] = useState<string>("");
  const [applicants, setApplicants] = useState<Applicant[]>([]);
  const [appointments, setAppointments] = useState<EmployerAppointment[]>([]);
  const [invitations, setInvitations] = useState<CompanyInvitation[]>([]);
  const [members, setMembers] = useState<CompanyMember[]>([]);
  const [ownershipTransfers, setOwnershipTransfers] = useState<CompanyOwnershipTransfer[]>([]);
  const [transferTargetId, setTransferTargetId] = useState("");
  const [formerOwnerRole, setFormerOwnerRole] = useState<"recruiter" | "viewer">("recruiter");
  const [transferPassword, setTransferPassword] = useState("");
  const [transferCode, setTransferCode] = useState("");
  const [transferRecoveryCode, setTransferRecoveryCode] = useState("");
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<"recruiter" | "viewer">("recruiter");
  const [inviteBusy, setInviteBusy] = useState(false);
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
  const [currentTime, setCurrentTime] = useState(() => Date.now());

  const load = useCallback(async () => {
    setError("");
    const [companyRes, jobsRes, skillsRes, categoriesRes] = await Promise.all([
      fetch(API + "/companies/me", { headers }),
      fetch(API + "/jobs/mine", { headers }),
      fetch(API + "/skills"),
      fetch(API + "/categories"),
    ]);
    if (companyRes.ok) {
      const companyData = await companyRes.json() as Company;
      setCompany(companyData);
      const canManageHiring = companyData.memberRole === "owner" || companyData.memberRole === "recruiter";
      const isOwner = companyData.memberRole === "owner";
      const [documentsRes, statsRes, appointmentsRes, invitationsRes, membersRes, transfersRes] = await Promise.all([
        isOwner ? fetch(API + "/companies/me/documents", { headers }) : Promise.resolve(null),
        fetch(API + "/employer/dashboard/stats", { headers }),
        canManageHiring ? fetch(API + "/employer/appointments", { headers }) : Promise.resolve(null),
        isOwner ? fetch(API + "/companies/me/invitations", { headers }) : Promise.resolve(null),
        isOwner ? fetch(API + "/companies/me/members", { headers }) : Promise.resolve(null),
        isOwner ? fetch(API + "/companies/me/ownership-transfers", { headers }) : Promise.resolve(null),
      ]);
      const optionalErrors: string[] = [];
      if (documentsRes?.ok) setCompanyDocuments(await documentsRes.json() as CompanyDocument[]);
      else {
        setCompanyDocuments([]);
        if (documentsRes) optionalErrors.push("دریافت مدارک شرکت ناموفق بود.");
      }
      if (statsRes.ok) setStats(await statsRes.json() as EmployerStats);
      else { setStats(null); optionalErrors.push("دریافت آمار استخدام ناموفق بود."); }
      if (appointmentsRes?.ok) setAppointments(await appointmentsRes.json() as EmployerAppointment[]);
      else {
        setAppointments([]);
        if (appointmentsRes) optionalErrors.push("دریافت زمان‌های مصاحبه ناموفق بود.");
      }
      if (invitationsRes?.ok) setInvitations(await invitationsRes.json() as CompanyInvitation[]);
      else {
        setInvitations([]);
        if (invitationsRes) optionalErrors.push("دریافت دعوت‌های شرکت ناموفق بود.");
      }
      if (membersRes?.ok) setMembers(await membersRes.json() as CompanyMember[]);
      else {
        setMembers([]);
        if (membersRes) optionalErrors.push("دریافت اعضای شرکت ناموفق بود.");
      }
      if (transfersRes?.ok) setOwnershipTransfers(await transfersRes.json() as CompanyOwnershipTransfer[]);
      else {
        setOwnershipTransfers([]);
        if (transfersRes) optionalErrors.push("دریافت درخواست‌های انتقال مالکیت ناموفق بود.");
      }
      if (optionalErrors.length) setError(optionalErrors.join(" "));
    } else if (companyRes.status !== 404) throw new Error("دریافت اطلاعات شرکت ناموفق بود.");
    else { setCompany(null); setCompanyDocuments([]); setStats(null); setAppointments([]); setInvitations([]); setMembers([]); setOwnershipTransfers([]); }
    if (jobsRes.ok) setJobs(await jobsRes.json() as Job[]);
    if (skillsRes.ok) setSkills(await skillsRes.json() as Skill[]);
    if (categoriesRes.ok) setCategories(await categoriesRes.json() as Category[]);
    setCompanyLoading(false);
  }, [headers]);

  useEffect(() => { void Promise.resolve().then(load).catch((cause) => { setError(cause instanceof Error ? cause.message : "خطا در بارگذاری."); setCompanyLoading(false); }); }, [load]);
  useEffect(() => { const timer = window.setInterval(() => setCurrentTime(Date.now()), 60_000); return () => window.clearInterval(timer); }, []);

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

  async function uploadCompanyDocument(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!documentFile) { setError("ابتدا فایل مدرک شرکت را انتخاب کنید."); return; }
    setDocumentBusy(true); setError(""); setMessage("");
    try {
      const contentType = documentFile.type || "application/pdf";
      const intentResponse = await fetch(API + "/companies/me/documents/upload-intent", {
        method: "POST", headers, body: JSON.stringify({
          filename: documentFile.name, contentType, sizeBytes: documentFile.size,
        }),
      });
      const intent = await intentResponse.json() as {
        id?: string; uploadUrl?: string; headers?: Record<string, string>; message?: string;
      };
      if (!intentResponse.ok || !intent.id || !intent.uploadUrl || !intent.headers) {
        throw new Error(intent.message ?? "ایجاد درخواست بارگذاری مدرک ناموفق بود.");
      }
      const uploadResponse = await fetch(intent.uploadUrl, {
        method: "PUT", headers: intent.headers, body: documentFile,
      });
      if (!uploadResponse.ok) throw new Error("ارسال مدرک به فضای خصوصی انجام نشد؛ تنظیمات CORS فضای ذخیره‌سازی را بررسی کنید.");
      const completeResponse = await fetch(API + "/companies/me/documents/" + intent.id + "/complete", {
        method: "POST", headers,
      });
      const complete = await completeResponse.json() as { message?: string };
      if (!completeResponse.ok) throw new Error(complete.message ?? "بررسی امنیتی مدرک کامل نشد.");
      setMessage(complete.message ?? "مدرک شرکت بارگذاری و اسکن شد.");
      setDocumentFile(null);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "بارگذاری مدرک شرکت ناموفق بود.");
    } finally {
      setDocumentBusy(false);
    }
  }

  async function downloadCompanyDocument(fileId: string) {
    setDocumentBusy(true); setError("");
    try {
      const response = await fetch(API + "/companies/me/documents/" + fileId + "/download", { headers });
      const data = await response.json() as { url?: string; message?: string };
      if (!response.ok || !data.url) throw new Error(data.message ?? "دریافت لینک مدرک ناموفق بود.");
      window.location.assign(data.url);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "دریافت مدرک ناموفق بود.");
    } finally {
      setDocumentBusy(false);
    }
  }

  async function createInvitation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setInviteBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(API + "/companies/me/invitations", {
        method: "POST", headers,
        body: JSON.stringify({ email: inviteEmail, memberRole: inviteRole }),
      });
      const data = await response.json() as { message?: string };
      if (!response.ok) throw new Error(data.message ?? "ایجاد دعوت‌نامه ناموفق بود.");
      setInviteEmail("");
      setMessage("دعوت‌نامه با موفقیت ارسال شد. پذیرش آن به حساب کارفرمایی فعال و ایمیل تأییدشده نیاز دارد.");
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "ارسال دعوت‌نامه ناموفق بود.");
    } finally { setInviteBusy(false); }
  }

  async function revokeInvitation(invitationId: string) {
    setInviteBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(API + "/companies/me/invitations/" + invitationId, { method: "DELETE", headers });
      const data = await response.json() as { message?: string };
      if (!response.ok) throw new Error(data.message ?? "لغو دعوت‌نامه ناموفق بود.");
      setMessage("دعوت‌نامه لغو شد.");
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "لغو دعوت‌نامه ناموفق بود.");
    } finally { setInviteBusy(false); }
  }

  async function removeMember(userId: string) {
    setInviteBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(API + "/companies/me/members/" + userId, { method: "DELETE", headers });
      const data = await response.json() as { message?: string; conversationMembershipsRevoked?: number };
      if (!response.ok) throw new Error(data.message ?? "حذف عضو شرکت ناموفق بود.");
      setMessage("عضویت لغو شد؛ دسترسی او به گفت‌وگوهای استخدامی شرکت نیز بسته شد.");
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "حذف عضو شرکت ناموفق بود.");
    } finally { setInviteBusy(false); }
  }

  async function createOwnershipTransfer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setInviteBusy(true); setError(""); setMessage("");
    if (!transferPassword.trim()) {
      setError("برای انتقال مالکیت، گذرواژه فعلی لازم است.");
      setInviteBusy(false);
      return;
    }
    try {
      const response = await fetch(API + "/companies/me/ownership-transfers", {
        method: "POST", headers,
        body: JSON.stringify({
          targetUserId: transferTargetId,
          formerOwnerRole,
          password: transferPassword,
          ...(transferCode.trim() ? { code: transferCode.trim() } : { recoveryCode: transferRecoveryCode.trim() }),
        }),
      });
      const data = await response.json() as { message?: string };
      if (!response.ok) throw new Error(data.message ?? "ایجاد درخواست انتقال مالکیت ناموفق بود.");
      setTransferPassword(""); setTransferCode(""); setTransferRecoveryCode("");
      setMessage("درخواست انتقال برای عضو منتخب ارسال شد. پس از پذیرش او، مالکیت شرکت منتقل می‌شود.");
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "ایجاد درخواست انتقال ناموفق بود.");
    } finally { setInviteBusy(false); }
  }

  async function revokeOwnershipTransfer(transferId: string) {
    setInviteBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(API + "/companies/me/ownership-transfers/" + transferId, { method: "DELETE", headers });
      const data = await response.json() as { message?: string; status?: string };
      if (!response.ok) throw new Error(data.message ?? "لغو درخواست انتقال ناموفق بود.");
      setMessage(data.status === "expired" ? "مهلت درخواست انتقال تمام شده بود و وضعیت آن منقضی ثبت شد." : "درخواست انتقال مالکیت لغو شد.");
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "لغو درخواست انتقال ناموفق بود.");
    } finally { setInviteBusy(false); }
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

  async function downloadApplicantResume(applicationId: string) {
    setError("");
    try {
      const response = await fetch(API + "/employer/applications/" + applicationId + "/resume", { headers });
      const data = await response.json() as { url?: string; message?: string };
      if (!response.ok || !data.url) throw new Error(data.message ?? "رزومه برای این درخواست در دسترس نیست.");
      window.location.assign(data.url);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "دریافت رزومه ناموفق بود.");
    }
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
      await load();
      if (selectedJobId) await loadApplicants(selectedJobId);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "خطا."); }
    finally { setBusy(false); }
  }

  async function updateAppointment(appointmentId: string, action: "cancel" | "complete") {
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(API + "/employer/appointments/" + appointmentId + "/" + action, { method: "PATCH", headers });
      const data = await response.json() as { message?: string };
      if (!response.ok) throw new Error(data.message ?? "به‌روزرسانی مصاحبه ناموفق بود.");
      const status = action === "cancel" ? "cancelled" : "completed";
      setAppointments((old) => old.map((item) => item.id === appointmentId ? { ...item, status } : item));
      setMessage(action === "cancel" ? "مصاحبه لغو شد." : "مصاحبه تکمیل‌شده ثبت شد.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "خطا در به‌روزرسانی مصاحبه."); }
    finally { setBusy(false); }
  }

  const canManageHiring = company?.memberRole === "owner" || company?.memberRole === "recruiter";
  const isOwner = company?.memberRole === "owner";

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
        <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-xl font-extrabold">{company.name}</h2><p className="mt-1 text-xs text-[#647780]">شناسه شرکت: {company.slug}</p></div><div className="flex flex-wrap gap-2"><span className="rounded-xl bg-amber-50 px-3 py-2 text-xs font-bold text-amber-800">{company.verificationStatus === "verified" ? "شرکت تأییدشده" : company.verificationStatus === "rejected" ? "درخواست تأیید رد شده" : "در انتظار تأیید شرکت"}</span><span className="rounded-xl bg-[#eef8f4] px-3 py-2 text-xs font-bold text-[#176c58]">{company.memberRole === "owner" ? "مالک شرکت" : company.memberRole === "recruiter" ? "کارشناس استخدام" : company.memberRole === "viewer" ? "مشاهده‌گر" : "نقش محدود"}</span></div></div>
        {company.verificationStatus === "rejected" ? <p className="mt-4 text-sm leading-7 text-red-700">درخواست احراز شرکت رد شده است. برای ثبت اعتراض یا بررسی مجدد با پشتیبانی تماس بگیرید.</p> : company.verificationStatus !== "verified" && <p className="mt-4 text-sm leading-7 text-[#647780]">می‌توانید آگهی را ثبت کنید؛ اما انتشار عمومی آن تا تأیید شرکت انجام نمی‌شود.</p>}
      </div>
      {isOwner && <section className="mt-6 rounded-2xl border border-[#e5edeb] bg-white p-6">
        <div><h2 className="text-lg font-extrabold">دعوت اعضای شرکت</h2><p className="mt-1 text-xs leading-6 text-[#819096]">فقط مالک می‌تواند عضو دعوت کند. نقش مالک از طریق دعوت قابل واگذاری نیست؛ انتقال مالکیت فرایند جداگانه‌ای دارد.</p></div>
        <form onSubmit={createInvitation} className="mt-4 grid gap-3 sm:grid-cols-[1fr_180px_auto]">
          <label className="text-sm font-semibold">ایمیل دعوت‌شونده<input required type="email" maxLength={254} value={inviteEmail} onChange={(event) => setInviteEmail(event.target.value)} placeholder="name@example.com" dir="ltr" className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-3 py-3 text-left" /></label>
          <label className="text-sm font-semibold">نقش<select value={inviteRole} onChange={(event) => setInviteRole(event.target.value as "recruiter" | "viewer")} className="mt-2 w-full rounded-xl border border-[#dfe9e5] bg-white px-3 py-3"><option value="recruiter">کارشناس استخدام</option><option value="viewer">مشاهده‌گر</option></select></label>
          <button disabled={inviteBusy || !inviteEmail.trim()} className="btn btn-primary self-end disabled:opacity-40">{inviteBusy ? "در حال ارسال..." : "ارسال دعوت"}</button>
        </form>
        <div className="mt-5 space-y-2">{invitations.map((invitation) => {
          const labels: Record<string, string> = { pending: "در انتظار پذیرش", accepted: "پذیرفته‌شده", revoked: "لغوشده", expired: "منقضی‌شده", delivery_failed: "ارسال ایمیل ناموفق" };
          const roleLabel = invitation.memberRole === "recruiter" ? "کارشناس استخدام" : "مشاهده‌گر";
          const isPending = invitation.status === "pending" && new Date(invitation.expiresAt).getTime() > currentTime;
          return <div key={invitation.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[#f7faf9] p-3">
            <div><div className="text-sm font-semibold" dir="ltr">{invitation.email}</div><div className="mt-1 text-xs text-[#647780]">{roleLabel} · {labels[invitation.status] ?? invitation.status} · انقضا: {new Date(invitation.expiresAt).toLocaleDateString("fa-IR")}</div></div>
            {isPending && <button type="button" disabled={inviteBusy} onClick={() => void revokeInvitation(invitation.id)} className="rounded-lg bg-red-50 px-3 py-2 text-xs font-semibold text-red-700 disabled:opacity-40">لغو دعوت</button>}
          </div>;
        })}{invitations.length === 0 && <p className="text-sm text-[#819096]">هنوز دعوتی برای این شرکت ثبت نشده است.</p>}</div>
      </section>}
      {isOwner && <section className="mt-6 rounded-2xl border border-[#e5edeb] bg-white p-6">
        <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-lg font-extrabold">اعضای شرکت</h2><p className="mt-1 text-xs text-[#819096]">حذف عضو، دسترسی او به گفت‌وگوهای استخدامی این شرکت را نیز لغو می‌کند؛ پیام‌ها و سوابق استخدامی حفظ می‌شوند.</p></div><span className="text-xs text-[#647780]">{members.length} عضو</span></div>
        {members.filter((member) => member.memberRole === "owner").length !== 1 && <p role="alert" className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm leading-6 text-amber-800">تعداد مالکان این شرکت با سیاست مالک یگانه سازگار نیست. حذف اعضا تا ممیزی داده‌ها مسدود است.</p>}
        <div className="mt-4 space-y-2">{members.map((member) => {
          const roleLabel = member.memberRole === "owner" ? "مالک" : member.memberRole === "recruiter" ? "کارشناس استخدام" : member.memberRole === "viewer" ? "مشاهده‌گر" : "نقش نامعتبر";
          const canRemove = (member.memberRole === "recruiter" || member.memberRole === "viewer") && members.filter((item) => item.memberRole === "owner").length === 1;
          return <div key={member.userId} className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[#f7faf9] p-3">
            <div><div className="text-sm font-semibold" dir="ltr">{member.email}</div><div className="mt-1 text-xs text-[#647780]">{roleLabel} · {member.userStatus === "active" ? "فعال" : member.userStatus === "suspended" ? "تعلیق‌شده" : member.userStatus} · عضویت از {new Date(member.joinedAt).toLocaleDateString("fa-IR")}</div></div>
            {canRemove && <button type="button" disabled={inviteBusy} onClick={() => void removeMember(member.userId)} className="rounded-lg bg-red-50 px-3 py-2 text-xs font-semibold text-red-700 disabled:opacity-40">حذف عضو</button>}
          </div>;
        })}{members.length === 0 && <p className="text-sm text-[#819096]">عضوی برای نمایش وجود ندارد.</p>}</div>
      </section>}
      {isOwner && <section className="mt-6 rounded-2xl border border-[#e5edeb] bg-white p-6">
        <div><h2 className="text-lg font-extrabold">انتقال مالکیت شرکت</h2><p className="mt-1 text-xs leading-6 text-[#819096]">انتقال فقط به عضو فعلی شرکت انجام می‌شود. برای شروع، گذرواژهٔ فعلی لازم است و اگر MFA فعال باشد کد یک‌بارمصرف یا کد بازیابی نیز باید وارد شود. عضو مقصد باید پیوند ایمیلی را بپذیرد.</p></div>
        {ownershipTransfers.filter((item) => item.status === "pending" && new Date(item.expiresAt).getTime() > currentTime).map((transfer) => <div key={transfer.id} className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4">
          <div><div className="text-sm font-bold" dir="ltr">{transfer.targetEmail}</div><p className="mt-1 text-xs text-amber-900">در انتظار پذیرش · انقضا: {new Date(transfer.expiresAt).toLocaleString("fa-IR")}</p></div>
          <button type="button" disabled={inviteBusy} onClick={() => void revokeOwnershipTransfer(transfer.id)} className="rounded-lg bg-white px-3 py-2 text-xs font-semibold text-red-700 disabled:opacity-40">لغو انتقال</button>
        </div>)}
        {!ownershipTransfers.some((item) => item.status === "pending" && new Date(item.expiresAt).getTime() > currentTime) && <form onSubmit={createOwnershipTransfer} className="mt-4 grid gap-3 md:grid-cols-2">
          <label className="text-sm font-semibold">مالک جدید<select required value={transferTargetId} onChange={(event) => setTransferTargetId(event.target.value)} className="mt-2 w-full rounded-xl border border-[#dfe9e5] bg-white px-3 py-3"><option value="">انتخاب عضو شرکت</option>{members.filter((member) => member.memberRole === "recruiter" || member.memberRole === "viewer").map((member) => <option key={member.userId} value={member.userId}>{member.email} — {member.memberRole === "recruiter" ? "کارشناس استخدام" : "مشاهده‌گر"}</option>)}</select></label>
          <label className="text-sm font-semibold">نقش شما پس از انتقال<select value={formerOwnerRole} onChange={(event) => setFormerOwnerRole(event.target.value as "recruiter" | "viewer")} className="mt-2 w-full rounded-xl border border-[#dfe9e5] bg-white px-3 py-3"><option value="recruiter">کارشناس استخدام</option><option value="viewer">مشاهده‌گر</option></select></label>
          <label className="text-sm font-semibold">گذرواژه فعلی<input required type="password" autoComplete="current-password" minLength={12} value={transferPassword} onChange={(event) => setTransferPassword(event.target.value)} className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-3 py-3" /></label>
          <div className="grid gap-3 sm:grid-cols-2"><label className="text-sm font-semibold">کد MFA (در صورت فعال بودن)<input inputMode="numeric" autoComplete="one-time-code" value={transferCode} onChange={(event) => { setTransferCode(event.target.value); if (event.target.value) setTransferRecoveryCode(""); }} className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-3 py-3" /></label><label className="text-sm font-semibold">یا کد بازیابی MFA<input value={transferRecoveryCode} onChange={(event) => { setTransferRecoveryCode(event.target.value); if (event.target.value) setTransferCode(""); }} className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-3 py-3" /></label></div>
          <div className="md:col-span-2"><button type="submit" disabled={inviteBusy || members.filter((member) => member.memberRole === "recruiter" || member.memberRole === "viewer").length === 0 || !transferTargetId} className="btn btn-primary disabled:opacity-40">{inviteBusy ? "در حال ایجاد درخواست..." : "ارسال درخواست انتقال مالکیت"}</button>{members.filter((member) => member.memberRole === "recruiter" || member.memberRole === "viewer").length === 0 && <p className="mt-2 text-xs text-[#819096]">برای انتقال، ابتدا باید یک استخدام‌کننده یا مشاهده‌گر را به عضویت شرکت درآورید.</p>}</div>
        </form>}
        <div className="mt-4 space-y-2">{ownershipTransfers.filter((item) => item.status !== "pending" || new Date(item.expiresAt).getTime() <= currentTime).slice(-5).map((transfer) => {
          const labels: Record<string, string> = { accepted: "پذیرفته‌شده", revoked: "لغوشده", expired: "منقضی‌شده", delivery_failed: "ارسال ایمیل ناموفق" };
          const status = transfer.status === "pending" ? "expired" : transfer.status;
          return <div key={transfer.id} className="rounded-xl bg-[#f7faf9] px-3 py-2 text-xs text-[#647780]"><span dir="ltr">{transfer.targetEmail}</span> · {labels[status] ?? status}</div>;
        })}</div>
      </section>}
      {stats && <section className="mt-6 rounded-2xl border border-[#e5edeb] bg-white p-6">
        <div className="flex flex-wrap items-center justify-between gap-3"><div><h2 className="text-lg font-extrabold">آمار استخدام</h2><p className="mt-1 text-xs text-[#819096]">تجمیع آگهی‌ها، بازدیدها و درخواست‌های استخدام شرکت</p></div><span className="text-xs text-[#647780]">به‌روزرسانی با بارگذاری داشبورد</span></div>
        <div className="mt-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
          {[
            ["کل آگهی‌ها", stats.totalJobs], ["منتشرشده", stats.publishedJobs], ["در انتظار بازبینی", stats.pendingReviewJobs],
            ["بازدید کل", stats.totalViews], ["کل درخواست‌ها", stats.totalApplications], ["در قیف استخدام", stats.pipelineApplications],
          ].map(([label, value]) => <div key={String(label)} className="rounded-xl bg-[#f7faf9] p-4"><div className="text-xs text-[#647780]">{label}</div><div className="mt-2 text-2xl font-extrabold tabular-nums">{new Intl.NumberFormat("fa-IR").format(Number(value))}</div></div>)}
        </div>
        <div className="mt-5 flex flex-wrap gap-2">{Object.entries(stats.applicationStatusCounts).map(([status, count]) => <span key={status} className="rounded-lg bg-[#eef8f4] px-3 py-2 text-xs text-[#176c58]">{applicationStatusLabels[status] ?? status}: {new Intl.NumberFormat("fa-IR").format(count)}</span>)}</div>
        <div className="mt-6 grid gap-5 lg:grid-cols-2">
          <div><h3 className="text-sm font-bold">درخواست‌های اخیر</h3><div className="mt-3 space-y-2">{stats.recentApplications.map((item) => <div key={item.id} className="rounded-xl bg-[#f7faf9] p-3"><div className="flex flex-wrap items-center justify-between gap-2"><span className="text-sm font-semibold">{item.candidateName}</span><span className="text-xs text-[#647780]">{applicationStatusLabels[item.status] ?? item.status}</span></div><div className="mt-1 text-xs text-[#647780]">{item.jobTitle} · {item.city ?? "شهر نامشخص"}</div><div className="mt-1 text-[11px] text-[#819096]">{new Date(item.createdAt).toLocaleDateString("fa-IR")}</div></div>)}{stats.recentApplications.length === 0 && <p className="text-xs text-[#819096]">{company.memberRole === "viewer" ? "جزئیات متقاضیان برای نقش مشاهده‌گر در دسترس نیست." : "هنوز درخواستی ثبت نشده است."}</p>}</div></div>
          <div><h3 className="text-sm font-bold">آگهی‌های پربازدید</h3><div className="mt-3 space-y-2">{stats.topJobs.map((job) => <div key={job.id} className="rounded-xl bg-[#f7faf9] p-3"><div className="font-semibold text-sm">{job.title}</div><div className="mt-2 flex flex-wrap gap-3 text-xs text-[#647780]"><span>{new Intl.NumberFormat("fa-IR").format(job.viewCount)} بازدید</span><span>{new Intl.NumberFormat("fa-IR").format(job.applicationCount)} درخواست</span><span>{jobStatus[job.status] ?? job.status}</span></div></div>)}{stats.topJobs.length === 0 && <p className="text-xs text-[#819096]">هنوز آگهی‌ای برای نمایش وجود ندارد.</p>}</div></div>
        </div>
      </section>}
      {canManageHiring && <section className="mt-6 rounded-2xl border border-[#e5edeb] bg-white p-6">
        <div><h2 className="text-lg font-extrabold">زمان‌های مصاحبه</h2><p className="mt-1 text-xs leading-6 text-[#819096]">پیشنهادها، پاسخ کارجو و تداخل زمانی مصاحبه‌ها در این بخش مدیریت می‌شوند.</p></div>
        <div className="mt-4 space-y-3">{appointments.map((appointment) => {
          const start = new Date(appointment.scheduledAt);
          const end = start.getTime() + appointment.durationMinutes * 60_000;
          const statusLabel: Record<string, string> = { proposed: "در انتظار پاسخ کارجو", accepted: "پذیرفته‌شده", declined: "پذیرفته‌نشده", cancelled: "لغوشده", completed: "تکمیل‌شده" };
          const modeLabel: Record<string, string> = { in_person: "حضوری", video: "آنلاین", phone: "تلفنی" };
          return <article key={appointment.id} className="rounded-xl bg-[#f7faf9] p-4">
            <div className="flex flex-wrap items-start justify-between gap-3"><div><div className="font-bold">{appointment.candidateName} · {appointment.jobTitle}</div><div className="mt-1 text-xs text-[#647780]">{start.toLocaleString("fa-IR")} · {appointment.durationMinutes} دقیقه · {modeLabel[appointment.mode] ?? appointment.mode}</div><div className="mt-1 text-xs text-[#647780]">{appointment.candidateCity ?? "شهر نامشخص"}</div></div><span className="rounded-lg bg-white px-3 py-2 text-xs font-semibold">{statusLabel[appointment.status] ?? appointment.status}</span></div>
            {appointment.location && <p className="mt-2 text-xs leading-6">نشانی: {appointment.location}</p>}
            {appointment.meetingUrl && <a href={appointment.meetingUrl} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex max-w-full break-all text-xs font-bold text-[#087e78]">لینک جلسه: {appointment.meetingUrl} ←</a>}
            {appointment.note && <p className="mt-2 text-xs leading-6 text-[#647780]">{appointment.note}</p>}
            <div className="mt-3 flex flex-wrap gap-2">{(appointment.status === "proposed" || appointment.status === "accepted") && <button type="button" disabled={busy} onClick={() => void updateAppointment(appointment.id, "cancel")} className="rounded-lg bg-red-50 px-3 py-2 text-xs font-semibold text-red-700">لغو مصاحبه</button>}{appointment.status === "accepted" && end <= currentTime && <button type="button" disabled={busy} onClick={() => void updateAppointment(appointment.id, "complete")} className="rounded-lg bg-[#eaf6f1] px-3 py-2 text-xs font-semibold text-[#087e78]">ثبت تکمیل مصاحبه</button>}</div>
          </article>;
        })}{appointments.length === 0 && <p className="text-sm text-[#819096]">هنوز زمان مصاحبه‌ای برنامه‌ریزی نشده است.</p>}</div>
      </section>}
      {isOwner && <section className="mt-6 rounded-2xl border border-[#e5edeb] bg-white p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><h2 className="text-lg font-extrabold">مدارک احراز شرکت</h2><p className="mt-1 text-xs leading-6 text-[#819096]">فایل PDF، JPG یا PNG تا ۱۰ مگابایت. مدارک خصوصی می‌مانند؛ پس از اسکن سالم، مدیر کاربان آن‌ها را بررسی می‌کند.</p></div>
          <span className="text-xs text-[#647780]">{companyDocuments.length} مدرک</span>
        </div>
        <form onSubmit={uploadCompanyDocument} className="mt-4 flex flex-wrap items-center gap-3">
          <input type="file" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" onChange={(event) => setDocumentFile(event.target.files?.[0] ?? null)} className="min-w-0 flex-1 text-sm file:ml-3 file:rounded-lg file:border-0 file:bg-[#eef8f4] file:px-3 file:py-2 file:font-semibold file:text-[#087e78]" />
          <button type="submit" disabled={documentBusy || !documentFile || company.verificationStatus === "verified" || company.verificationStatus === "rejected"} className="btn btn-primary disabled:opacity-40">{documentBusy ? "در حال بارگذاری و بررسی..." : "بارگذاری مدرک"}</button>
        </form>
        <div className="mt-4 space-y-2">{companyDocuments.map((document) => <div key={document.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[#f7faf9] p-3"><div><div className="text-sm font-semibold">{document.originalFilename}</div><div className="mt-1 text-xs text-[#647780]">{(document.sizeBytes / 1024 / 1024).toFixed(2)} مگابایت · {document.scanStatus === "clean" ? "اسکن سالم" : document.scanStatus === "infected" ? "فایل ناسالم" : "در انتظار اسکن"} · {document.status === "approved" ? "تأییدشده" : document.status === "rejected" ? "ردشده" : document.status === "quarantined" ? "در انتظار بازبینی مدیر" : document.status}</div></div>{document.scanStatus === "clean" && document.status !== "rejected" && <button type="button" disabled={documentBusy} onClick={() => void downloadCompanyDocument(document.id)} className="text-xs font-bold text-[#087e78]">دریافت فایل</button>}</div>)}{companyDocuments.length === 0 && <p className="text-sm text-[#819096]">هنوز مدرکی برای بررسی ثبت نشده است.</p>}</div>
      </section>}
      <div className={"mt-8 grid gap-6 " + (canManageHiring ? "lg:grid-cols-[1fr_1fr]" : "lg:grid-cols-1")}>
        {canManageHiring && <section className="rounded-2xl border border-[#e5edeb] bg-white p-6">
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
        </section>}
        <section className="rounded-2xl border border-[#e5edeb] bg-white p-6">
          <h2 className="text-lg font-extrabold">آگهی‌های شرکت</h2>
          <div className="mt-4 space-y-3">{jobs.map((job) => <div key={job.id} className="rounded-xl bg-[#f7faf9] p-4"><div className="font-bold">{job.title}</div><div className="mt-2 flex flex-wrap items-center justify-between gap-2"><span className="text-xs text-[#647780]">{job.city ?? "بدون شهر"}</span><span className="rounded-lg bg-white px-3 py-2 text-xs font-bold text-[#54716c]">{jobStatus[job.status] ?? job.status}</span></div>{canManageHiring && <button onClick={() => loadApplicants(job.id)} className="mt-3 text-xs font-bold text-[#087e78]">مشاهده متقاضیان ←</button>}</div>)}{jobs.length === 0 && <p className="text-sm text-[#819096]">هنوز آگهی‌ای ثبت نکرده‌اید.</p>}</div>
        </section>
      </div>
      {canManageHiring && selectedJobId && <section className="mt-8 rounded-2xl border border-[#e5edeb] bg-white p-6">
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
            {applicant.canDownloadResume && <button type="button" onClick={() => void downloadApplicantResume(applicant.id)} className="mr-4 mt-3 inline-flex text-xs font-bold text-[#087e78]">دریافت رزومه با اجازه کارجو ↓</button>}
            <div className="mt-3 flex flex-wrap gap-2">{actions.map((action) => <button key={action.status} disabled={busy} onClick={() => updateApplicant(applicant.id, action.status)} className={"rounded-lg px-3 py-2 text-xs font-semibold " + (action.status === "rejected" ? "bg-red-50 text-red-700" : "bg-[#eaf6f1] text-[#087e78]")}>{action.label}</button>)}</div>
            {(applicant.status === "shortlisted" || applicant.status === "interview") && <AppointmentProposalForm token={token} applicationId={applicant.id} onCreated={() => { setMessage("پیشنهاد مصاحبه برای کارجو ارسال شد."); void load(); }} />}
          </article>;
        })}{applicants.length === 0 && <p className="text-sm text-[#819096]">برای این آگهی هنوز درخواستی ثبت نشده است.</p>}</div>
      </section>}
    </>}
  </section>;
}
