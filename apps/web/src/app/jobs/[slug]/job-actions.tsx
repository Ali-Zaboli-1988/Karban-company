"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/lib/auth";

const API = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000/api/v1";

export function JobActions({ jobId, companyId }: { jobId: string; companyId?: string }) {
  const router = useRouter();
  const { user, accessToken } = useAuth();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [reportReason, setReportReason] = useState("fake_job");

  async function apply() {
    if (!user) { router.push("/login"); return; }
    if (user.role !== "candidate") { setMessage("ارسال درخواست استخدام فقط با حساب کارجو امکان‌پذیر است."); return; }
    if (!accessToken) { setMessage("نشست شما در حال بازیابی است؛ صفحه را تازه‌سازی کنید."); return; }
    setBusy(true); setMessage("");
    try {
      const response = await fetch(API + "/jobs/" + jobId + "/applications", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + accessToken },
        body: JSON.stringify({}),
      });
      const data = await response.json() as { message?: string };
      if (!response.ok) throw new Error(data.message ?? "ارسال درخواست ناموفق بود.");
      setMessage("درخواست شما با موفقیت ثبت شد.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "خطای ارتباط با سرور.");
    } finally { setBusy(false); }
  }

  async function save() {
    if (!user) { router.push("/login"); return; }
    if (user.role !== "candidate" || !accessToken) { setMessage("این امکان برای حساب کارجو فعال است."); return; }
    setBusy(true); setMessage("");
    try {
      const response = await fetch(API + "/jobs/" + jobId + "/save", {
        method: "POST", credentials: "include",
        headers: { Authorization: "Bearer " + accessToken },
      });
      const data = await response.json() as { message?: string };
      if (!response.ok) throw new Error(data.message ?? "ذخیره آگهی ناموفق بود.");
      setMessage("آگهی به علاقه‌مندی‌ها اضافه شد.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "خطای ارتباط با سرور.");
    } finally { setBusy(false); }
  }

  async function reportTarget(targetType: "job" | "company", targetId: string) {
    if (!user) { router.push("/login"); return; }
    if (!accessToken) { setMessage("برای گزارش تخلف وارد حساب شوید."); return; }
    setBusy(true); setMessage("");
    try {
      const response = await fetch(API + "/reports", {
        method: "POST", credentials: "include",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + accessToken },
        body: JSON.stringify({ targetType, targetId, reason: reportReason }),
      });
      const data = await response.json() as { message?: string };
      if (!response.ok) throw new Error(data.message ?? "ثبت گزارش ناموفق بود.");
      setMessage("گزارش شما ثبت شد و توسط تیم کاربان بررسی می‌شود.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "خطای ارتباط با سرور.");
    } finally { setBusy(false); }
  }

  async function report() {
    await reportTarget("job", jobId);
  }


  return <div className="mt-5 space-y-2">
    <button onClick={apply} disabled={busy} className="btn btn-primary w-full">{busy ? "در حال انجام..." : "ارسال درخواست استخدام"}</button>
    <button onClick={save} disabled={busy} className="btn btn-quiet w-full">☆ ذخیره آگهی</button>
    <div className="pt-3"><label className="block text-xs font-semibold text-[#647780]">گزارش تخلف<select value={reportReason} onChange={(e) => setReportReason(e.target.value)} className="mt-2 w-full rounded-lg border border-[#e5edeb] bg-white px-3 py-2 text-xs"><option value="fake_job">آگهی جعلی یا غیرواقعی</option><option value="discrimination">محتوای تبعیض‌آمیز</option><option value="payment_request">درخواست وجه از کارجو</option><option value="misleading">اطلاعات گمراه‌کننده</option><option value="harassment">رفتار نامناسب</option><option value="privacy">نقض حریم خصوصی</option><option value="impersonation">جعل هویت</option><option value="spam">هرزنامه</option><option value="other">سایر موارد</option></select></label><button onClick={report} disabled={busy} className="mt-2 w-full rounded-lg border border-[#e5edeb] px-3 py-2 text-xs font-semibold text-[#647780]">گزارش آگهی</button>{companyId && <button onClick={() => void reportTarget("company", companyId)} disabled={busy} className="mt-2 w-full rounded-lg border border-[#e5edeb] px-3 py-2 text-xs font-semibold text-[#647780]">گزارش شرکت</button>}</div>
    {message && <p role="status" className="rounded-lg bg-[#f0f6f4] p-3 text-xs leading-6 text-[#365d58]">{message}</p>}
  </div>;
}
