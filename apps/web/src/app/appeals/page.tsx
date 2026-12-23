"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useAuth } from "@/lib/auth";

const API = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000/api/v1";
type AppealableReport = {
  id: string;
  targetType: string;
  targetId: string;
  targetLabel: string | null;
  moderationAction: string | null;
  resolutionNote: string | null;
  status: string;
  appealId: string | null;
  appealStatus: string | null;
  appealReason: string | null;
  appealDecisionNote: string | null;
  createdAt: string;
};

const targetLabels: Record<string, string> = {
  job: "آگهی شغلی", company: "شرکت", profile: "پروفایل", message: "پیام", user: "حساب کاربری",
};
const actionLabels: Record<string, string> = { hide_content: "مخفی‌سازی محتوا", suspend_user: "تعلیق حساب" };

export default function AppealsPage() {
  const router = useRouter();
  const { user, accessToken, loading } = useAuth();
  const [items, setItems] = useState<AppealableReport[]>([]);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const headers = useMemo(() => ({ Authorization: "Bearer " + accessToken, "Content-Type": "application/json" }), [accessToken]);

  const load = useCallback(async () => {
    const response = await fetch(API + "/reports/appealable/me", { headers });
    const data = await response.json() as AppealableReport[] & { message?: string };
    if (!response.ok) throw new Error(data.message ?? "دریافت تصمیم‌های قابل اعتراض ناموفق بود.");
    setItems(data);
  }, [headers]);

  useEffect(() => {
    if (!loading && !user) router.replace("/login");
    if (user && accessToken) void Promise.resolve().then(load).catch((cause) => setError(cause instanceof Error ? cause.message : "خطا در دریافت اطلاعات."));
  }, [loading, user, accessToken, router, load]);

  async function submit(reportId: string) {
    const reason = reasons[reportId]?.trim() ?? "";
    if (reason.length < 10) { setError("توضیح اعتراض باید حداقل ۱۰ نویسه داشته باشد."); return; }
    setBusyId(reportId); setError(""); setMessage("");
    try {
      const response = await fetch(API + "/reports/" + reportId + "/appeals", {
        method: "POST", headers, body: JSON.stringify({ reason }),
      });
      const data = await response.json() as { message?: string };
      if (!response.ok) throw new Error(data.message ?? "ثبت اعتراض ناموفق بود.");
      setMessage("اعتراض ثبت شد و برای بررسی به تیم نظارت ارسال شد.");
      await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "خطا در ثبت اعتراض."); }
    finally { setBusyId(""); }
  }

  if (loading || !user || !accessToken) return <main className="grid min-h-screen place-items-center bg-[#f8fbfa] text-sm text-[#647780]">در حال بررسی نشست...</main>;

  return <main className="min-h-screen bg-[#f8fbfa]">
    <header className="site-header bg-white"><div className="container flex items-center justify-between"><Link href="/" className="brand"><span className="brand-mark">ک</span><span>کاربان</span></Link><Link href={user.status === "suspended" ? "/appeals" : "/dashboard"} className="nav-link">{user.status === "suspended" ? "مرکز اعتراض" : "بازگشت به داشبورد"}</Link></div></header>
    <section className="container max-w-3xl py-10">
      <div className="eyebrow">رسیدگی و بازبینی</div><h1 className="mt-3 text-2xl font-extrabold">اعتراض به تصمیم نظارتی</h1>
      <p className="mt-3 text-sm leading-7 text-[#647780]">اگر محتوای شما مخفی شده یا حساب شما تعلیق شده است، می‌توانید توضیح و مستندات خود را برای بازبینی ثبت کنید. تصمیم نهایی همراه با توضیح در همین صفحه نمایش داده می‌شود.</p>
      {user.status === "suspended" && <p className="mt-5 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm leading-7 text-amber-900">حساب شما در حالت تعلیق است. در این وضعیت فقط امکان مشاهده و پیگیری اعتراض‌ها وجود دارد.</p>}
      {message && <p role="status" className="mt-5 rounded-xl border border-[#b9e3d4] bg-[#effaf5] p-3 text-sm text-[#176c58]">{message}</p>}
      {error && <p role="alert" className="mt-5 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>}
      <div className="mt-6 space-y-4">{items.map((item) => <article key={item.id} className="rounded-2xl border border-[#e5edeb] bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-3"><div><div className="font-bold">{targetLabels[item.targetType] ?? item.targetType}: {item.targetLabel ?? item.targetId}</div><div className="mt-1 text-xs text-[#819096]">اقدام: {actionLabels[item.moderationAction ?? ""] ?? item.moderationAction}</div></div><span className="rounded-lg bg-[#f3f6f5] px-3 py-2 text-xs font-semibold">{item.appealStatus === "open" ? "در انتظار بررسی" : item.appealStatus === "accepted" ? "اعتراض پذیرفته شد" : item.appealStatus === "rejected" ? "اعتراض رد شد" : "نیازمند ثبت اعتراض"}</span></div>
        {item.resolutionNote && <p className="mt-3 rounded-lg bg-[#f7faf9] p-3 text-sm leading-7 text-[#526970]">دلیل اقدام: {item.resolutionNote}</p>}
        {item.appealStatus && item.appealReason && <p className="mt-3 text-sm leading-7 text-[#526970]">متن اعتراض شما: {item.appealReason}</p>}
        {item.appealDecisionNote && <p className="mt-3 rounded-lg bg-[#f7faf9] p-3 text-sm leading-7 text-[#526970]">نتیجه بازبینی: {item.appealDecisionNote}</p>}
        {item.status === "actioned" && !item.appealId && <div className="mt-4"><label className="block text-xs font-semibold">توضیح اعتراض<textarea value={reasons[item.id] ?? ""} onChange={(event) => setReasons((current) => ({ ...current, [item.id]: event.target.value }))} minLength={10} maxLength={2000} rows={4} placeholder="شرح دقیق موضوع و اطلاعاتی که نشان می‌دهد تصمیم باید بازبینی شود..." className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-3 py-3 text-sm outline-none focus:border-[#087e78]" /></label><button type="button" disabled={!!busyId || (reasons[item.id] ?? "").trim().length < 10} onClick={() => void submit(item.id)} className="btn btn-primary mt-3 disabled:opacity-50">{busyId === item.id ? "در حال ثبت..." : "ثبت اعتراض"}</button></div>}
      </article>)}{items.length === 0 && <div className="rounded-2xl border border-dashed border-[#cddbd5] bg-white p-8 text-center text-sm text-[#819096]">تصمیم نظارتی قابل اعتراضی برای حساب شما ثبت نشده است.</div>}</div>
    </section>
  </main>;
}
