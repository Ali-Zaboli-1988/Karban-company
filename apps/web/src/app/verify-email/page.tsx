"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";

const API = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000/api/v1";

export default function VerifyEmailPage() {
  const [email, setEmail] = useState("");
  const [token, setToken] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [verified, setVerified] = useState(false);

  useEffect(() => {
    const fragmentToken = new URLSearchParams(window.location.hash.slice(1)).get("token");
    // Keep compatibility with verification links sent before fragment-based tokens.
    const queryToken = new URLSearchParams(window.location.search).get("token");
    const verificationToken = fragmentToken ?? queryToken;
    if (verificationToken) {
      // Remove the one-time credential from browser history before making the API request.
      window.history.replaceState(null, "", window.location.pathname);
      void Promise.resolve().then(() => verify(verificationToken));
    }
  }, []);

  async function verify(value: string) {
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(API + "/auth/verify-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: value }),
      });
      const data = await response.json() as { message?: string };
      if (!response.ok) throw new Error(data.message ?? "پیوند تأیید معتبر نیست یا منقضی شده است.");
      setMessage(data.message ?? "ایمیل تأیید شد.");
      setVerified(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "تأیید ایمیل ناموفق بود.");
    } finally { setBusy(false); }
  }

  async function resend(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(API + "/auth/resend-verification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = await response.json() as { message?: string; devVerificationToken?: string };
      if (!response.ok) throw new Error(data.message ?? "ارسال مجدد ناموفق بود.");
      setMessage(data.message ?? "درخواست ارسال مجدد ثبت شد.");
      if (data.devVerificationToken) setToken(data.devVerificationToken);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "خطا در ارسال مجدد.");
    } finally { setBusy(false); }
  }

  return <main className="flex min-h-screen items-center justify-center bg-[#f5faf8] px-4 py-10">
    <section className="w-full max-w-[480px] rounded-3xl border border-[#e4eeea] bg-white p-8 shadow-[0_20px_60px_rgba(18,61,66,.06)]">
      <Link href="/" className="brand mb-8 inline-flex"><span className="brand-mark">ک</span><span>کاربان</span></Link>
      <div className="eyebrow">تأیید حساب</div>
      <h1 className="mt-4 text-2xl font-extrabold">{verified ? "ایمیل تأیید شد" : "ایمیل خود را تأیید کن"}</h1>
      {message && <p role="status" className="mt-5 rounded-xl border border-[#b9e3d4] bg-[#effaf5] p-3 text-sm leading-7 text-[#176c58]">{message}</p>}
      {error && <p role="alert" className="mt-5 rounded-xl border border-red-200 bg-red-50 p-3 text-sm leading-7 text-red-700">{error}</p>}
      {verified ? <Link href="/login" className="btn btn-primary mt-6 w-full">ورود به کاربان</Link> : <>
        {token && <button disabled={busy} onClick={() => verify(token)} className="btn btn-primary mt-5 w-full">{busy ? "در حال تأیید..." : "تأیید ایمیل"}</button>}
        <form onSubmit={resend} className="mt-6 space-y-3 border-t border-[#edf1ef] pt-5">
          <p className="text-sm leading-7 text-[#647780]">اگر پیوند را دریافت نکرده‌ای یا منقضی شده است، درخواست ارسال مجدد بده.</p>
          <input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} dir="ltr" placeholder="name@example.com" className="w-full rounded-xl border border-[#dfe9e5] px-4 py-3 text-left outline-none focus:border-[#087e78]" />
          <button disabled={busy} className="btn btn-quiet w-full">{busy ? "در حال ارسال..." : "ارسال مجدد پیوند"}</button>
        </form>
      </>}
    </section>
  </main>;
}
