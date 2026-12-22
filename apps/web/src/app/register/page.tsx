"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState, type FormEvent } from "react";

const API = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000/api/v1";

function RegisterForm() {
  const searchParams = useSearchParams();
  const [role, setRole] = useState<"candidate" | "employer">(
    searchParams.get("role") === "employer" ? "employer" : "candidate",
  );
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [password, setPassword] = useState("");
  const [token, setToken] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(API + "/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password, role, ...(role === "candidate" ? { fullName } : {}), ...(phone ? { phone } : {}) }),
      });
      const data = await response.json() as { message?: string; devVerificationToken?: string; error?: string };
      if (!response.ok) throw new Error(Array.isArray(data.message) ? data.message.join("، ") : data.message ?? "ثبت‌نام انجام نشد.");
      setMessage(data.message ?? "حساب ساخته شد.");
      setToken(data.devVerificationToken ?? "");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "خطای ارتباط با سرور.");
    } finally { setBusy(false); }
  }

  async function verify() {
    setBusy(true); setError("");
    try {
      const response = await fetch(API + "/auth/verify-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const data = await response.json() as { message?: string };
      if (!response.ok) throw new Error(data.message ?? "تأیید ایمیل ناموفق بود.");
      setMessage(data.message ?? "ایمیل تأیید شد.");
      setToken("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "خطای ارتباط با سرور.");
    } finally { setBusy(false); }
  }

  return (
    <main className="min-h-screen bg-[#f5faf8] px-4 py-10">
      <div className="mx-auto w-full max-w-[520px]">
        <Link href="/" className="brand mb-8 inline-flex"><span className="brand-mark">ک</span><span>کاربان</span></Link>
        <section className="rounded-3xl border border-[#e4eeea] bg-white p-7 shadow-[0_20px_60px_rgba(18,61,66,.06)] sm:p-9">
          <div className="eyebrow">شروع رایگان</div>
          <h1 className="mt-4 text-2xl font-extrabold">به کاربان خوش آمدی</h1>
          <p className="mt-2 text-sm leading-7 text-[#647780]">نوع حساب را انتخاب کن و اطلاعات اولیه را وارد کن.</p>
          <p className="mt-3 rounded-xl bg-[#f3f8f5] p-3 text-xs leading-6 text-[#53666e]">هر فرد فقط یک حساب دارد و می‌تواند هم‌زمان کارجو و کارفرما باشد. اگر قبلاً حساب ساخته‌ای، وارد شو و نقش دوم را از داشبورد فعال کن؛ با همان ایمیل دوباره ثبت‌نام نکن.</p>

          {message && <div className="mt-5 rounded-xl border border-[#b9e3d4] bg-[#effaf5] p-3 text-sm leading-7 text-[#176c58]">{message}</div>}
          {error && <div role="alert" className="mt-5 rounded-xl border border-red-200 bg-red-50 p-3 text-sm leading-7 text-red-700">{error}</div>}

          {token ? (
            <div className="mt-6">
              <p className="text-sm leading-7 text-[#53666e]">برای تست محیط توسعه، ایمیل را با توکن آزمایشی تأیید کن. در نسخه عملیاتی این مرحله از طریق ایمیل انجام می‌شود.</p>
              <button onClick={verify} disabled={busy} className="btn btn-primary mt-4 w-full">{busy ? "در حال تأیید..." : "تأیید آزمایشی ایمیل"}</button>
            </div>
          ) : !message ? (
            <form onSubmit={submit} className="mt-6 space-y-4">
              <div className="grid grid-cols-2 gap-2 rounded-xl bg-[#f3f7f5] p-1">
                <button type="button" onClick={() => setRole("candidate")} className={"rounded-lg px-3 py-3 text-sm font-bold " + (role === "candidate" ? "bg-white text-[#087e78] shadow-sm" : "text-[#72848a]")}>کارجو هستم</button>
                <button type="button" onClick={() => setRole("employer")} className={"rounded-lg px-3 py-3 text-sm font-bold " + (role === "employer" ? "bg-white text-[#087e78] shadow-sm" : "text-[#72848a]")}>کارفرما هستم</button>
              </div>
              {role === "candidate" && <label className="block text-sm font-semibold">نام و نام خانوادگی<input required minLength={2} maxLength={120} value={fullName} onChange={(e) => setFullName(e.target.value)} className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-4 py-3 outline-none focus:border-[#087e78]" placeholder="مثلاً علی رضایی" /></label>}
              <label className="block text-sm font-semibold">ایمیل<input required type="email" maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-4 py-3 text-left outline-none focus:border-[#087e78]" dir="ltr" placeholder="name@example.com" /></label>
              <label className="block text-sm font-semibold">شماره موبایل <span className="font-normal text-[#8a9a9e]">(اختیاری)</span><input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-4 py-3 text-left outline-none focus:border-[#087e78]" dir="ltr" placeholder="09123456789" /></label>
              <label className="block text-sm font-semibold">گذرواژه<input required type="password" minLength={12} maxLength={128} value={password} onChange={(e) => setPassword(e.target.value)} className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-4 py-3 text-left outline-none focus:border-[#087e78]" dir="ltr" placeholder="حداقل ۱۲ کاراکتر" /></label>
              <button disabled={busy} className="btn btn-primary w-full py-3">{busy ? "در حال ثبت‌نام..." : "ایجاد حساب کاربری"}</button>
            </form>
          ) : null}
          {message && !token && <Link href="/verify-email" className="btn btn-quiet mt-5 w-full">ارسال مجدد پیوند تأیید ایمیل</Link>}

          <div className="mt-7 border-t border-[#edf1ef] pt-5 text-center text-sm text-[#647780]">قبلاً حساب ساخته‌ای؟ <Link href="/login" className="font-bold text-[#087e78]">وارد شو</Link></div>
        </section>
        <p className="mt-5 text-center text-xs leading-6 text-[#87969a]">با ثبت‌نام، <Link href="/terms" className="text-[#087e78]">شرایط استفاده</Link> و <Link href="/privacy" className="text-[#087e78]">سیاست حریم خصوصی</Link> کاربان را می‌پذیرید.</p>
      </div>
    </main>
  );
}

export default function RegisterPage() {
  return <Suspense fallback={<main className="grid min-h-screen place-items-center bg-[#f5faf8] text-sm text-[#647780]">در حال آماده‌سازی فرم...</main>}>
    <RegisterForm />
  </Suspense>;
}
