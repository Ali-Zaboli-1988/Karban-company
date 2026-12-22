"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";

const API = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000/api/v1";

export default function ResetPasswordPage() {
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [completed, setCompleted] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    const token = new URLSearchParams(window.location.hash.slice(1)).get("token") ?? "";
    if (!token) {
      setError("پیوند بازیابی ناقص است. از صفحه بازیابی، درخواست جدید ثبت کنید.");
      return;
    }
    if (password !== confirmPassword) {
      setError("تکرار گذرواژه با گذرواژه جدید یکسان نیست.");
      return;
    }
    setBusy(true);
    try {
      const response = await fetch(API + "/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password }),
      });
      const data = await response.json() as { message?: string };
      if (!response.ok) throw new Error(data.message ?? "پیوند بازیابی معتبر نیست یا منقضی شده است.");
      setMessage(data.message ?? "گذرواژه تغییر کرد. اکنون دوباره وارد شوید.");
      setCompleted(true);
      window.history.replaceState(null, "", window.location.pathname);
      setPassword("");
      setConfirmPassword("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "تغییر گذرواژه انجام نشد.");
    } finally {
      setBusy(false);
    }
  }

  return <main className="flex min-h-screen items-center justify-center bg-[#f5faf8] px-4 py-10">
    <section className="w-full max-w-[460px] rounded-3xl border border-[#e4eeea] bg-white p-8 shadow-[0_20px_60px_rgba(18,61,66,.06)]">
      <Link href="/" className="brand mb-8 inline-flex"><span className="brand-mark">ک</span><span>کاربان</span></Link>
      <div className="eyebrow">امنیت حساب</div>
      <h1 className="mt-4 text-2xl font-extrabold">تنظیم گذرواژه جدید</h1>
      {message && <p role="status" className="mt-5 rounded-xl border border-[#b9e3d4] bg-[#effaf5] p-3 text-sm leading-7 text-[#176c58]">{message}</p>}
      {error && <p role="alert" className="mt-5 rounded-xl border border-red-200 bg-red-50 p-3 text-sm leading-7 text-red-700">{error}</p>}
      {!completed && <form onSubmit={submit} className="mt-6 space-y-4">
        <label className="block text-sm font-semibold">گذرواژه جدید<input required minLength={12} maxLength={128} autoComplete="new-password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} dir="ltr" className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-4 py-3 text-left outline-none focus:border-[#087e78]" /></label>
        <label className="block text-sm font-semibold">تکرار گذرواژه<input required minLength={12} maxLength={128} autoComplete="new-password" type="password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} dir="ltr" className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-4 py-3 text-left outline-none focus:border-[#087e78]" /></label>
        <p className="text-xs leading-6 text-[#647780]">حداقل ۱۲ نویسه، شامل حروف کوچک و بزرگ انگلیسی و عدد.</p>
        <button disabled={busy} className="btn btn-primary w-full py-3">{busy ? "در حال ذخیره..." : "ذخیره گذرواژه جدید"}</button>
      </form>}
      <div className="mt-7 border-t border-[#edf1ef] pt-5 text-center text-sm text-[#647780]"><Link href={completed ? "/login" : "/forgot-password"} className="font-bold text-[#087e78]">{completed ? "ورود به کاربان" : "درخواست پیوند جدید"}</Link></div>
    </section>
  </main>;
}
