"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { useAuth } from "@/lib/auth";

const API = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000/api/v1";
type Filters = {
  q?: string;
  city?: string;
  employmentType?: string;
  workplaceMode?: string;
  categoryId?: string;
  skillId?: string;
};

export function SaveSearchButton({ filters, nameSuggestion }: { filters: Filters; nameSuggestion: string }) {
  const { user, accessToken, loading } = useAuth();
  const [name, setName] = useState(nameSuggestion.slice(0, 100));
  const [emailEnabled, setEmailEnabled] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!accessToken) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(API + "/saved-searches", {
        method: "POST",
        headers: { Authorization: "Bearer " + accessToken, "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          filters: Object.fromEntries(Object.entries(filters).filter(([, value]) => Boolean(value))),
          emailEnabled,
        }),
      });
      const data = await response.json() as { message?: string };
      if (!response.ok) throw new Error(data.message ?? "ذخیره جستجو ناموفق بود.");
      setMessage("جستجو ذخیره شد. مدیریت اعلان‌ها در داشبورد کارجو انجام می‌شود.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "ذخیره جستجو ناموفق بود.");
    } finally {
      setBusy(false);
    }
  }

  const hasFilters = Object.values(filters).some((value) => Boolean(value));
  if (loading || !hasFilters) return null;
  if (!user || !accessToken) return <div className="mb-8 rounded-xl border border-dashed border-[#cbdad5] bg-white px-4 py-3 text-xs text-[#647780]">برای ذخیره این جستجو، <Link href="/login" className="font-bold text-[#087e78]">وارد حساب کاربری</Link> شوید.</div>;
  if (user.role !== "candidate") return null;

  return <form onSubmit={save} className="mb-8 rounded-xl border border-[#dcebe5] bg-[#f2faf6] p-4">
    <div className="grid gap-3 md:grid-cols-[1fr_auto_auto] md:items-end">
      <label className="text-xs font-bold text-[#29464d]">نام این جستجو
        <input required minLength={2} maxLength={100} value={name} onChange={(event) => setName(event.target.value)} className="mt-2 w-full rounded-lg border border-[#d5e5de] bg-white px-3 py-2.5 text-sm outline-none focus:border-[#087e78]" />
      </label>
      <label className="flex items-center gap-2 pb-3 text-xs text-[#49645f]"><input type="checkbox" checked={emailEnabled} onChange={(event) => setEmailEnabled(event.target.checked)} /> اعلان ایمیلی فرصت‌های تازه</label>
      <button type="submit" disabled={busy} className="btn btn-primary disabled:opacity-50">{busy ? "در حال ذخیره..." : "ذخیره جستجو"}</button>
    </div>
    <p className="mt-2 text-[11px] leading-6 text-[#718780]">اعلان ایمیلی فقط پس از تأیید نشانی ایمیل حساب ارسال می‌شود؛ هر جستجو را می‌توان از داشبورد کارجو غیرفعال یا حذف کرد.</p>
    {message && <p role="status" className="mt-2 text-xs font-semibold text-[#176c58]">{message}</p>}
    {error && <p role="alert" className="mt-2 text-xs text-red-700">{error}</p>}
  </form>;
}
