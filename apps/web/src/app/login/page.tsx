"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { useAuth } from "@/lib/auth";

export default function LoginPage() {
  const router = useRouter();
  const { login } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError("");
    try {
      await login(email, password);
      router.push("/dashboard");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "ورود ناموفق بود.");
    } finally { setBusy(false); }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#f5faf8] px-4 py-10">
      <section className="w-full max-w-[460px] rounded-3xl border border-[#e4eeea] bg-white p-8 shadow-[0_20px_60px_rgba(18,61,66,.06)]">
        <Link href="/" className="brand mb-8 inline-flex"><span className="brand-mark">ک</span><span>کاربان</span></Link>
        <div className="eyebrow">ورود امن</div>
        <h1 className="mt-4 text-2xl font-extrabold">خوش برگشتی</h1>
        <p className="mt-2 text-sm leading-7 text-[#647780]">برای ادامه مسیر کاریابی یا مدیریت استخدام وارد شو.</p>
        {error && <div role="alert" className="mt-5 rounded-xl border border-red-200 bg-red-50 p-3 text-sm leading-7 text-red-700">{error}</div>}
        <form onSubmit={submit} className="mt-6 space-y-4">
          <label className="block text-sm font-semibold">ایمیل<input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} dir="ltr" className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-4 py-3 text-left outline-none focus:border-[#087e78]" placeholder="name@example.com" /></label>
          <label className="block text-sm font-semibold">گذرواژه<input required type="password" value={password} onChange={(e) => setPassword(e.target.value)} dir="ltr" className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-4 py-3 text-left outline-none focus:border-[#087e78]" placeholder="گذرواژه حساب" /></label>
          <div className="-mt-2 text-left text-sm"><Link href="/forgot-password" className="font-semibold text-[#087e78]">گذرواژه را فراموش کرده‌ای؟</Link></div>
          <button disabled={busy} className="btn btn-primary w-full py-3">{busy ? "در حال ورود..." : "ورود به کاربان"}</button>
        </form>
        <div className="mt-7 border-t border-[#edf1ef] pt-5 text-center text-sm text-[#647780]">حساب نداری؟ <Link href="/register" className="font-bold text-[#087e78]">ثبت‌نام رایگان</Link></div>
      </section>
    </main>
  );
}
