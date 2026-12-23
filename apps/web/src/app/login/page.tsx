"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { useAuth } from "@/lib/auth";

type Stage = "credentials" | "mfa_setup" | "mfa_verify" | "recovery";
const API = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000/api/v1";

export default function LoginPage() {
  const router = useRouter();
  const {
    login,
    beginMfaSetup,
    completeMfaSetup,
    verifyMfa,
  } = useAuth();

  const [stage, setStage] = useState<Stage>("credentials");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [challengeToken, setChallengeToken] = useState("");
  const [mfaSecret, setMfaSecret] = useState("");
  const [otpAuthUri, setOtpAuthUri] = useState("");
  const [code, setCode] = useState("");
  const [recoveryCode, setRecoveryCode] = useState("");
  const [useRecoveryCode, setUseRecoveryCode] = useState(false);
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [showDeletionCancel, setShowDeletionCancel] = useState(false);
  const [deletionCancelCode, setDeletionCancelCode] = useState("");
  const [deletionCancelRecoveryCode, setDeletionCancelRecoveryCode] = useState("");
  const [deletionCancelBusy, setDeletionCancelBusy] = useState(false);

  async function submitCredentials(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await login(email, password);
      if (result.kind === "authenticated") {
        router.push("/dashboard");
        return;
      }

      setChallengeToken(result.challengeToken);
      if (result.kind === "mfa_setup") {
        const setup = await beginMfaSetup(result.challengeToken);
        setMfaSecret(setup.secret);
        setOtpAuthUri(setup.otpauthUri);
        setStage("mfa_setup");
        setNotice("برای حساب مدیریتی، فعال‌سازی احراز هویت دومرحله‌ای الزامی است.");
      } else {
        setStage("mfa_verify");
        setNotice("کد برنامه Authenticator یا یکی از recovery codeهای ذخیره‌شده را وارد کنید.");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "ورود ناموفق بود.");
    } finally {
      setBusy(false);
    }
  }

  async function cancelDeletionWithoutSession(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setDeletionCancelBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(API + "/auth/account-deletion/cancel-by-credentials", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: email.trim(),
          password,
          ...(deletionCancelCode.trim() ? { code: deletionCancelCode.trim() } : {}),
          ...(deletionCancelRecoveryCode.trim() ? { recoveryCode: deletionCancelRecoveryCode.trim() } : {}),
        }),
      });
      const data = await response.json().catch(() => null) as { message?: string | string[] } | null;
      if (!response.ok) {
        const raw = data?.message;
        throw new Error(typeof raw === "string" ? raw : Array.isArray(raw) ? raw.join("، ") : "لغو درخواست انجام نشد.");
      }
      setNotice(typeof data?.message === "string" ? data.message : Array.isArray(data?.message) ? data.message.join("، ") : "اگر درخواست حذف فعالی وجود داشته باشد، لغو شده است.");
      setShowDeletionCancel(false);
      setDeletionCancelCode("");
      setDeletionCancelRecoveryCode("");
      setPassword("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "لغو درخواست حذف ناموفق بود.");
    } finally {
      setDeletionCancelBusy(false);
    }
  }

  async function submitMfaSetup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const codes = await completeMfaSetup(challengeToken, code);
      setRecoveryCodes(codes);
      setCode("");
      setStage("recovery");
      setNotice("MFA فعال شد. این کدهای بازیابی فقط همین‌بار نمایش داده می‌شوند.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "فعال‌سازی MFA انجام نشد.");
    } finally {
      setBusy(false);
    }
  }

  async function submitMfaVerification(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await verifyMfa(
        challengeToken,
        useRecoveryCode ? { recoveryCode: recoveryCode.trim() } : { code },
      );
      router.push("/dashboard");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "تأیید MFA انجام نشد.");
    } finally {
      setBusy(false);
    }
  }

  async function copyRecoveryCodes() {
    try {
      await navigator.clipboard.writeText(recoveryCodes.join("\n"));
      setNotice("کدها در کلیپ‌بورد کپی شدند. آن‌ها را در محل امنی ذخیره کنید.");
    } catch {
      setError("کپی خودکار در دسترس نیست؛ کدها را به‌صورت دستی در محل امن ذخیره کنید.");
    }
  }

  function restartLogin() {
    setStage("credentials");
    setChallengeToken("");
    setMfaSecret("");
    setOtpAuthUri("");
    setCode("");
    setRecoveryCode("");
    setError("");
    setNotice("");
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#f5faf8] px-4 py-10">
      <section className="w-full max-w-[500px] rounded-3xl border border-[#e4eeea] bg-white p-8 shadow-[0_20px_60px_rgba(18,61,66,.06)]">
        <Link href="/" className="brand mb-8 inline-flex">
          <span className="brand-mark">ک</span>
          <span>کاربان</span>
        </Link>

        <div className="eyebrow">ورود امن</div>
        <h1 className="mt-4 text-2xl font-extrabold">
          {stage === "credentials" && "خوش برگشتی"}
          {stage === "mfa_setup" && "راه‌اندازی ورود دومرحله‌ای"}
          {stage === "mfa_verify" && "تأیید هویت دوم"}
          {stage === "recovery" && "کدهای بازیابی"}
        </h1>
        <p className="mt-2 text-sm leading-7 text-[#647780]">
          {stage === "credentials" && "برای ادامه مسیر کاریابی یا مدیریت استخدام وارد شو."}
          {stage === "mfa_setup" && "حساب‌های مدیریتی باید یک برنامه Authenticator برای تولید کد یک‌بارمصرف داشته باشند."}
          {stage === "mfa_verify" && "کد شش‌رقمی برنامه Authenticator را وارد کن. هر کد فقط یک‌بار قابل استفاده است."}
          {stage === "recovery" && "این کدها جایگزین ورود دومرحله‌ای هستند و هرکدام فقط یک‌بار استفاده می‌شوند."}
        </p>

        {notice && (
          <div role="status" className="mt-5 rounded-xl border border-[#b9e3d4] bg-[#effaf5] p-3 text-sm leading-7 text-[#176c58]">
            {notice}
          </div>
        )}
        {error && (
          <div role="alert" className="mt-5 rounded-xl border border-red-200 bg-red-50 p-3 text-sm leading-7 text-red-700">
            {error}
          </div>
        )}

        {stage === "credentials" && (
          <>
            <form onSubmit={submitCredentials} className="mt-6 space-y-4">
              <label className="block text-sm font-semibold">
                ایمیل
                <input
                  required
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  dir="ltr"
                  autoComplete="username"
                  className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-4 py-3 text-left outline-none focus:border-[#087e78]"
                  placeholder="name@example.com"
                />
              </label>
              <label className="block text-sm font-semibold">
                گذرواژه
                <input
                  required
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  dir="ltr"
                  autoComplete="current-password"
                  className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-4 py-3 text-left outline-none focus:border-[#087e78]"
                  placeholder="گذرواژه حساب"
                />
              </label>
              <div className="-mt-2 text-left text-sm">
                <Link href="/forgot-password" className="font-semibold text-[#087e78]">
                  گذرواژه را فراموش کرده‌ای؟
                </Link>
              </div>
              <button disabled={busy} className="btn btn-primary w-full py-3">
                {busy ? "در حال بررسی..." : "ورود به کاربان"}
              </button>
            </form>
            <div className="mt-5 border-t border-[#edf1ef] pt-4">
              {!showDeletionCancel ? <button type="button" onClick={() => { setShowDeletionCancel(true); setError(""); setNotice(""); }} className="w-full text-sm font-semibold text-[#087e78]">به نشست قبلی دسترسی ندارم؛ لغو درخواست حذف حساب</button> : <form onSubmit={(event) => void cancelDeletionWithoutSession(event)} className="space-y-3">
                <p className="text-sm leading-7 text-[#647780]">برای لغو درخواست از دستگاه یا نشست دیگری، ایمیل، گذرواژه و در صورت فعال‌بودن MFA، کد TOTP یا کد بازیابی را وارد کنید. پاسخ سامانه درباره وجود حساب یا درخواست، اطلاعاتی افشا نمی‌کند.</p>
                <label className="block text-sm font-semibold">ایمیل حساب
                  <input required type="email" value={email} onChange={(event) => setEmail(event.target.value)} dir="ltr" autoComplete="username" className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-4 py-3 text-left" />
                </label>
                <label className="block text-sm font-semibold">گذرواژه فعلی
                  <input required type="password" minLength={12} maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} dir="ltr" autoComplete="current-password" className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-4 py-3 text-left" />
                </label>
                <div className="grid gap-3 sm:grid-cols-2">
                  <input inputMode="numeric" maxLength={6} value={deletionCancelCode} onChange={(event) => { setDeletionCancelCode(event.target.value.replace(/\D/g, "").slice(0, 6)); setDeletionCancelRecoveryCode(""); }} placeholder="کد TOTP شش‌رقمی" className="w-full rounded-xl border border-[#dfe9e5] px-3 py-3 text-sm" />
                  <input maxLength={27} value={deletionCancelRecoveryCode} onChange={(event) => { setDeletionCancelRecoveryCode(event.target.value.toUpperCase().slice(0, 27)); setDeletionCancelCode(""); }} placeholder="یا کد بازیابی MFA" className="w-full rounded-xl border border-[#dfe9e5] px-3 py-3 text-sm" />
                </div>
                <label className="flex items-start gap-2 text-xs leading-6 text-[#647780]"><input required type="checkbox" className="mt-1" /> تأیید می‌کنم که لغو درخواست، پروفایل کارجو را خودکار عمومی نمی‌کند.</label>
                <button disabled={deletionCancelBusy} className="btn btn-primary w-full py-3">{deletionCancelBusy ? "در حال لغو..." : "تأیید و لغو درخواست حذف"}</button>
                <button type="button" onClick={() => setShowDeletionCancel(false)} className="w-full py-2 text-sm font-semibold text-[#647780]">بازگشت به ورود</button>
              </form>}
            </div>
            <div className="mt-7 border-t border-[#edf1ef] pt-5 text-center text-sm text-[#647780]">
              حساب نداری؟{" "}
              <Link href="/register" className="font-bold text-[#087e78]">
                ثبت‌نام رایگان
              </Link>
            </div>
          </>
        )}

        {stage === "mfa_setup" && (
          <form onSubmit={submitMfaSetup} className="mt-6 space-y-5">
            <div className="rounded-2xl border border-[#e5edeb] bg-[#f7faf9] p-4">
              <div className="text-sm font-bold">۱. برنامه Authenticator را باز کن</div>
              <p className="mt-2 text-sm leading-7 text-[#647780]">
                در برنامه‌ای مانند Google Authenticator، Microsoft Authenticator یا ابزار سازگار با TOTP، یک حساب جدید اضافه کن و کلید زیر را به‌صورت دستی وارد کن.
              </p>
              <code dir="ltr" className="mt-3 block break-all rounded-xl bg-white p-3 text-center text-sm font-bold tracking-wider text-[#173b3c]">
                {mfaSecret}
              </code>
              <button
                type="button"
                onClick={() => void navigator.clipboard.writeText(mfaSecret).then(
                  () => setNotice("کلید راه‌اندازی کپی شد."),
                  () => setError("کپی خودکار ممکن نیست؛ کلید را دستی وارد کنید."),
                )}
                className="mt-3 w-full rounded-xl border border-[#dfe9e5] px-3 py-2 text-sm font-semibold text-[#087e78]"
              >
                کپی کلید راه‌اندازی
              </button>
              <details className="mt-3 text-xs text-[#647780]">
                <summary className="cursor-pointer font-semibold">نمایش پیوند استاندارد otpauth</summary>
                <code dir="ltr" className="mt-2 block break-all rounded-lg bg-white p-2">
                  {otpAuthUri}
                </code>
              </details>
            </div>

            <label className="block text-sm font-semibold">
              ۲. کد شش‌رقمی برنامه را وارد کن
              <input
                required
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9]{6}"
                minLength={6}
                maxLength={6}
                value={code}
                onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
                dir="ltr"
                className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-4 py-3 text-center text-xl tracking-[.5em] outline-none focus:border-[#087e78]"
                placeholder="000000"
              />
            </label>
            <button disabled={busy || code.length !== 6} className="btn btn-primary w-full py-3">
              {busy ? "در حال تأیید..." : "فعال‌سازی و ورود"}
            </button>
            <button type="button" onClick={restartLogin} className="w-full py-2 text-sm font-semibold text-[#647780]">
              بازگشت به ورود
            </button>
          </form>
        )}

        {stage === "mfa_verify" && (
          <form onSubmit={submitMfaVerification} className="mt-6 space-y-5">
            {useRecoveryCode ? (
              <label className="block text-sm font-semibold">
                کد بازیابی
                <input
                  required
                  value={recoveryCode}
                  onChange={(event) => setRecoveryCode(event.target.value.toUpperCase().slice(0, 27))}
                  dir="ltr"
                  autoComplete="off"
                  className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-4 py-3 text-center font-mono tracking-wider outline-none focus:border-[#087e78]"
                  placeholder="XXXXXX-XXXXXX-XXXXXX-XXXXXX"
                />
              </label>
            ) : (
              <label className="block text-sm font-semibold">
                کد شش‌رقمی
                <input
                  required
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  pattern="[0-9]{6}"
                  minLength={6}
                  maxLength={6}
                  value={code}
                  onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
                  dir="ltr"
                  className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-4 py-3 text-center text-xl tracking-[.5em] outline-none focus:border-[#087e78]"
                  placeholder="000000"
                />
              </label>
            )}
            <button
              disabled={busy || (useRecoveryCode ? recoveryCode.length !== 27 : code.length !== 6)}
              className="btn btn-primary w-full py-3"
            >
              {busy ? "در حال تأیید..." : "تأیید و ورود"}
            </button>
            <button
              type="button"
              onClick={() => {
                setUseRecoveryCode((value) => !value);
                setCode("");
                setRecoveryCode("");
                setError("");
              }}
              className="w-full rounded-xl border border-[#dfe9e5] px-3 py-3 text-sm font-semibold text-[#087e78]"
            >
              {useRecoveryCode ? "استفاده از کد Authenticator" : "استفاده از recovery code"}
            </button>
            <button type="button" onClick={restartLogin} className="w-full py-2 text-sm font-semibold text-[#647780]">
              شروع دوباره ورود
            </button>
          </form>
        )}

        {stage === "recovery" && (
          <div className="mt-6 space-y-5">
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm leading-7 text-amber-900">
              هر کد فقط یک‌بار کار می‌کند. کدها را در password manager یا محل امن خارج از این دستگاه ذخیره کن. پس از ترک این صفحه دوباره نمایش داده نمی‌شوند.
            </div>
            <div className="grid grid-cols-1 gap-2 rounded-2xl border border-[#e5edeb] bg-[#f7faf9] p-4 sm:grid-cols-2">
              {recoveryCodes.map((recovery, index) => (
                <code key={recovery} dir="ltr" className="rounded-lg bg-white p-2 text-center text-sm font-bold tracking-wider">
                  {index + 1}. {recovery}
                </code>
              ))}
            </div>
            <button type="button" onClick={() => void copyRecoveryCodes()} className="w-full rounded-xl border border-[#dfe9e5] px-3 py-3 text-sm font-semibold text-[#087e78]">
              کپی همه کدهای بازیابی
            </button>
            <button onClick={() => router.push("/dashboard")} className="btn btn-primary w-full py-3">
              کدها را ذخیره کردم؛ ورود به داشبورد
            </button>
          </div>
        )}
      </section>
    </main>
  );
}
