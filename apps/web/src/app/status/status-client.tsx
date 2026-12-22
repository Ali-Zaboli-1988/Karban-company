"use client";

import { useEffect, useState } from "react";

const API = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000/api/v1";
type PublicStatus = "operational" | "degraded" | "unknown" | "loading";

export function StatusClient() {
  const [status, setStatus] = useState<PublicStatus>("loading");
  const [checkedAt, setCheckedAt] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function refresh() {
      try {
        const response = await fetch(API + "/health/status", { cache: "no-store" });
        if (!response.ok) throw new Error("status unavailable");
        const data = await response.json() as { status: "operational" | "degraded"; checkedAt: string };
        if (!active) return;
        setStatus(data.status);
        setCheckedAt(data.checkedAt);
      } catch {
        if (!active) return;
        setStatus("unknown");
        setCheckedAt(new Date().toISOString());
      }
    }
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 60_000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);

  const details = {
    loading: { title: "در حال بررسی وضعیت سامانه", description: "در حال دریافت آخرین وضعیت سرویس‌ها هستیم.", tone: "border-[#dce7e3] bg-white text-[#52676b]", marker: "bg-[#9aa9a5]" },
    operational: { title: "همه سامانه‌ها عملیاتی هستند", description: "بررسی آخرین وضعیت سرویس‌های اصلی با موفقیت انجام شد.", tone: "border-[#cfe7dc] bg-[#f1faf5] text-[#176b53]", marker: "bg-[#23966d]" },
    degraded: { title: "اختلال یا کاهش کیفیت سرویس شناسایی شد", description: "ممکن است بخشی از خدمات کاربان موقتاً در دسترس نباشد. وضعیت به‌صورت خودکار دوباره بررسی می‌شود.", tone: "border-[#eadbbd] bg-[#fffaf0] text-[#8a5b18]", marker: "bg-[#c18a31]" },
    unknown: { title: "وضعیت سامانه قابل دریافت نیست", description: "ارتباط با سرویس بررسی وضعیت برقرار نشد؛ ممکن است API یا مسیر شبکه موقتاً در دسترس نباشد.", tone: "border-[#dce7e3] bg-white text-[#52676b]", marker: "bg-[#9aa9a5]" },
  }[status];

  return <section aria-live="polite" className={`rounded-2xl border p-6 md:p-8 ${details.tone}`}>
    <div className="flex items-center gap-3"><span className={`h-3 w-3 rounded-full ${details.marker}`} /><h2 className="text-lg font-extrabold">{details.title}</h2></div>
    <p className="mt-3 text-sm leading-7">{details.description}</p>
    <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-t border-current/10 pt-4 text-xs">
      <span>{checkedAt ? `آخرین بررسی: ${new Date(checkedAt).toLocaleString("fa-IR")}` : "در انتظار نخستین بررسی"}</span>
      <span>به‌روزرسانی خودکار هر ۶۰ ثانیه</span>
    </div>
  </section>;
}
