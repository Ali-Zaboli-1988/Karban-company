"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";

const API = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000/api/v1";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [devResetUrl, setDevResetUrl] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    setDevResetUrl("");
    try {
      const response = await fetch(API + "/auth/request-password-reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = await response.json() as { message?: string; devResetToken?: string };
      if (!response.ok) throw new Error(data.message ?? "ثبت درخواست بازیابی ناموفق بود.");
      setMessage(data.message ?? "اگر حساب فعالی با این ایمیل وجود داشته باشد، راهنمای بازیابی ارسال خواهد شد.");
      if (data.devResetToken) setDevResetUrl("/reset-password#token=" + encodeURIComponent(data.devResetToken));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "ارتباط با سرویس بازیابی برقرار نشد.");
    } finally {
      setBusy(false);
    }
  }

  return <main className="flex min-h-screen items-center justify-center bg-[#f5faf8] px-4 py-10">
    <section className="w-full max-w-[460px] rounded-3xl border border-[#e4eeea] bg-white p-8 shadow-[0_20px_60px_rgba(18,61,66,.06)]">
      <Link href="/" className="brand mb-8 inline-flex"><span className="brand-mark">ک</span><span>کاربان</span></Link>
      <div className="eyebrow">بازیابی حساب</div>
      <h1 className="mt-4 text-2xl font-extrabold">گذرواژه را فراموش کرده‌ای؟</h1>
      <p className="mt-2 text-sm leading-7 text-[#647780]">ایمیل حساب را وارد کن. اگر حساب فعالی با این ایمیل وجود داشته باشد، راهنمای تنظیم گذرواژه جدید ارسال می‌شود.</p>
      {message && <p role="status" className="mt-5 rounded-xl border border-[#b9e3d4] bg-[#effaf5] p-3 text-sm leading-7 text-[#176c58]">{message}</p>}
      {devResetUrl && <Link href={devResetUrl} className="mt-3 inline-flex font-semibold text-[#087e78]">باز کردن پیوند آزمایشی بازیابی</Link>}
      {error && <p role="alert" className="mt-5 rounded-xl border border-red-200 bg-red-50 p-3 text-sm leading-7 text-red-700">{error}</p>}
      <form onSubmit={submit} className="mt-6 space-y-4">
        <label className="block text-sm font-semibold">ایمیل<input required type="email" maxLength={254} autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} dir="ltr" className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-4 py-3 text-left outline-none focus:border-[#087e78]" placeholder="name@example.com" /></label>
        <button disabled={busy} className="btn btn-primary w-full py-3">{busy ? "در حال ثبت درخواست..." : "ارسال راهنمای بازیابی"}</button>
      </form>
      <div className="mt-7 border-t border-[#edf1ef] pt-5 text-center text-sm text-[#647780]"><Link href="/login" className="font-bold text-[#087e78]">بازگشت به ورود</Link></div>
    </section>
  </main>;
}
