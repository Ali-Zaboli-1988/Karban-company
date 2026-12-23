"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/lib/auth";

const API = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000/api/v1";

export default function AcceptCompanyInvitationPage() {
  const router = useRouter();
  const { user, accessToken, loading, activateRole } = useAuth();
  const [token, setToken] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [accepted, setAccepted] = useState(false);

  useEffect(() => {
    void Promise.resolve().then(() => {
      const value = new URLSearchParams(window.location.hash.slice(1)).get("token");
      if (value) {
        window.history.replaceState(null, "", window.location.pathname);
        setToken(value);
      } else {
        setError("توکن دعوت در این پیوند وجود ندارد. از مالک شرکت بخواهید دعوت تازه‌ای ارسال کند.");
      }
    });
  }, []);

  async function switchToEmployer() {
    setBusy(true); setError("");
    try {
      await activateRole("employer");
      setMessage("نقش کارفرما فعال شد. اکنون می‌توانید دعوت را بپذیرید.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "فعال‌سازی نقش کارفرما ناموفق بود.");
    } finally { setBusy(false); }
  }

  async function acceptInvitation() {
    if (!accessToken || !token) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(API + "/companies/invitations/accept", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + accessToken },
        body: JSON.stringify({ token }),
      });
      const data = await response.json() as { message?: string; companyId?: string; memberRole?: string };
      if (!response.ok) throw new Error(data.message ?? "پذیرش دعوت انجام نشد. ممکن است دعوت منقضی یا لغو شده باشد.");
      setAccepted(true);
      setMessage("دعوت شرکت با موفقیت پذیرفته شد. دسترسی جدید به حساب شما اضافه شد.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "پذیرش دعوت ناموفق بود.");
    } finally { setBusy(false); }
  }

  const hasEmployerRole = user?.roles.includes("employer") ?? false;
  const isEmployerActive = user?.role === "employer";

  return <main className="flex min-h-screen items-center justify-center bg-[#f5faf8] px-4 py-10">
    <section className="w-full max-w-[500px] rounded-3xl border border-[#e4eeea] bg-white p-8 shadow-[0_20px_60px_rgba(18,61,66,.06)]">
      <Link href="/" className="brand mb-8 inline-flex"><span className="brand-mark">ک</span><span>کاربان</span></Link>
      <div className="eyebrow">عضویت در شرکت</div>
      <h1 className="mt-4 text-2xl font-extrabold">پذیرش دعوت همکاری</h1>
      {loading ? <p className="mt-5 text-sm text-[#647780]">در حال بررسی نشست...</p> : !user ? <div className="mt-5 space-y-3">
        <p className="text-sm leading-7 text-[#647780]">برای پذیرش دعوت ابتدا وارد حساب کارفرمایی خود شوید. پس از ورود، پیوند دعوت را دوباره از ایمیل باز کنید.</p>
        <Link href="/login" className="btn btn-primary w-full">ورود به کاربان</Link>
      </div> : !hasEmployerRole ? <div className="mt-5 space-y-3">
        <p className="text-sm leading-7 text-[#647780]">برای پذیرش دعوت، ابتدا نقش کارفرما را به حساب خود اضافه کنید. این کار حساب فعلی شما را حذف یا جایگزین نمی‌کند.</p>
        <button type="button" disabled={busy} onClick={() => void switchToEmployer()} className="btn btn-primary w-full">{busy ? "در حال فعال‌سازی..." : "فعال‌سازی نقش کارفرما"}</button>
      </div> : !isEmployerActive ? <div className="mt-5 space-y-3">
        <p className="text-sm leading-7 text-[#647780]">برای پذیرش دعوت، نقش کارفرما را در این نشست فعال کنید.</p>
        <button type="button" disabled={busy} onClick={() => void switchToEmployer()} className="btn btn-primary w-full">{busy ? "در حال تغییر نقش..." : "فعال‌سازی نقش کارفرما"}</button>
      </div> : <>
        <p className="mt-4 text-sm leading-7 text-[#647780]">دعوت فقط برای ایمیل تأییدشده‌ای که مالک شرکت مشخص کرده معتبر است. پذیرش دعوت شما را به یک شرکت متصل می‌کند و اگر هم‌اکنون عضو شرکت دیگری باشید، عملیات رد می‌شود.</p>
        {message && <p role="status" className="mt-5 rounded-xl border border-[#b9e3d4] bg-[#effaf5] p-3 text-sm leading-7 text-[#176c58]">{message}</p>}
        {error && <p role="alert" className="mt-5 rounded-xl border border-red-200 bg-red-50 p-3 text-sm leading-7 text-red-700">{error}</p>}
        {!accepted ? <button type="button" disabled={busy || !token} onClick={() => void acceptInvitation()} className="btn btn-primary mt-6 w-full disabled:opacity-40">{busy ? "در حال بررسی دعوت..." : "پذیرش دعوت"}</button> : <button type="button" onClick={() => router.replace("/dashboard")} className="btn btn-primary mt-6 w-full">رفتن به داشبورد شرکت</button>}
      </>}
      {error && !user && <p role="alert" className="mt-4 text-sm text-red-700">{error}</p>}
      <p className="mt-6 text-center text-xs text-[#819096]">توکن دعوت فقط در مرورگر نگهداری می‌شود و پس از بارگذاری از نشانی صفحه حذف می‌شود.</p>
    </section>
  </main>;
}
