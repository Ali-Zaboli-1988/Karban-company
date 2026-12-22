"use client";

import { SupportQueue } from "./support-queue";

export function SupportDashboard({ token, userId }: { token: string; userId: string }) {
  return <section className="container py-10">
    <div className="eyebrow">کاربان · پشتیبانی</div>
    <h1 className="mt-4 text-3xl font-extrabold">مرکز رسیدگی به درخواست‌ها</h1>
    <p className="mt-3 text-sm text-[#647780]">تیکت‌های فعال را دریافت کنید، مسئولیت آن‌ها را بپذیرید و از طریق گفت‌وگوی ثبت‌شده پاسخ دهید.</p>
    <SupportQueue token={token} userId={userId} role="support" />
  </section>;
}
