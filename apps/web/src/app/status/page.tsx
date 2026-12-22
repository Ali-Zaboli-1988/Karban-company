import Link from "next/link";
import type { Metadata } from "next";
import { StatusClient } from "./status-client";

export const metadata: Metadata = {
  title: "وضعیت سامانه",
  description: "وضعیت عملیاتی سرویس‌های اصلی کاربان.",
};

export default function StatusPage() {
  return <main className="min-h-screen bg-[#f8fbfa]">
    <header className="site-header bg-white"><div className="container flex items-center justify-between">
      <Link href="/" className="brand"><span className="brand-mark">ک</span><span>کاربان</span></Link>
      <Link href="/" className="nav-link">بازگشت به خانه</Link>
    </div></header>
    <div className="container max-w-3xl py-12 md:py-16">
      <div className="eyebrow">شفافیت سرویس</div>
      <h1 className="mt-3 text-3xl font-extrabold text-[#142c36]">وضعیت سامانه کاربان</h1>
      <p className="mt-3 mb-8 text-sm leading-7 text-[#718187]">این صفحه وضعیت کلی API و وابستگی‌های ضروری آن را نشان می‌دهد. جزئیات داخلی زیرساخت برای حفظ امنیت عمومی نمایش داده نمی‌شوند.</p>
      <StatusClient />
      <p className="mt-6 text-xs leading-6 text-[#87969a]">این صفحه وضعیت زنده را بررسی می‌کند و هنوز جایگزین سامانه مستقل پایش بیرونی یا گزارش تاریخچه رخدادها نیست.</p>
    </div>
  </main>;
}
