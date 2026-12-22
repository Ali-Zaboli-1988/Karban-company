"use client";

import { useState, type FormEvent } from "react";

const API = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000/api/v1";
type Mode = "in_person" | "video" | "phone";

function toLocalDateTime(value: Date): string {
  return new Date(value.getTime() - value.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

export function AppointmentProposalForm({
  token,
  applicationId,
  onCreated,
}: {
  token: string;
  applicationId: string;
  onCreated: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [scheduledAt, setScheduledAt] = useState(() => toLocalDateTime(new Date(Date.now() + 2 * 60 * 60 * 1000)));
  const [dateBounds] = useState(() => ({
    min: toLocalDateTime(new Date(Date.now() + 30 * 60 * 1000)),
    max: toLocalDateTime(new Date(Date.now() + 90 * 24 * 60 * 60 * 1000)),
  }));
  const [durationMinutes, setDurationMinutes] = useState("45");
  const [mode, setMode] = useState<Mode>("video");
  const [location, setLocation] = useState("");
  const [meetingUrl, setMeetingUrl] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true); setError("");
    try {
      const localDate = new Date(scheduledAt);
      if (!Number.isFinite(localDate.getTime())) throw new Error("تاریخ و زمان معتبر نیست.");
      const body = {
        scheduledAt: localDate.toISOString(),
        durationMinutes: Number(durationMinutes),
        mode,
        ...(mode === "in_person" ? { location } : {}),
        ...(mode === "video" ? { meetingUrl } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      };
      const response = await fetch(API + "/employer/applications/" + applicationId + "/appointments", {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await response.json() as { message?: string };
      if (!response.ok) throw new Error(data.message ?? "ثبت پیشنهاد مصاحبه ناموفق بود.");
      setOpen(false);
      onCreated();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "ثبت پیشنهاد مصاحبه ناموفق بود.");
    } finally {
      setBusy(false);
    }
  }

  return <div className="mt-3">
    <button type="button" onClick={() => { setOpen((value) => !value); setError(""); }} className="rounded-lg border border-[#b9ded1] bg-white px-3 py-2 text-xs font-bold text-[#087e78]">{open ? "بستن فرم مصاحبه" : "برنامه‌ریزی مصاحبه"}</button>
    {open && <form onSubmit={submit} className="mt-3 grid gap-3 rounded-xl border border-[#dcebe5] bg-white p-4 sm:grid-cols-2">
      <label className="text-xs font-semibold sm:col-span-2">تاریخ و ساعت<input required type="datetime-local" min={dateBounds.min} max={dateBounds.max} value={scheduledAt} onChange={(event) => setScheduledAt(event.target.value)} className="mt-2 w-full rounded-lg border border-[#d5e5de] px-3 py-2.5 text-sm" /></label>
      <label className="text-xs font-semibold">مدت مصاحبه<select value={durationMinutes} onChange={(event) => setDurationMinutes(event.target.value)} className="mt-2 w-full rounded-lg border border-[#d5e5de] bg-white px-3 py-2.5 text-sm"><option value="15">۱۵ دقیقه</option><option value="30">۳۰ دقیقه</option><option value="45">۴۵ دقیقه</option><option value="60">۶۰ دقیقه</option><option value="90">۹۰ دقیقه</option><option value="120">۱۲۰ دقیقه</option></select></label>
      <label className="text-xs font-semibold">نوع مصاحبه<select value={mode} onChange={(event) => setMode(event.target.value as Mode)} className="mt-2 w-full rounded-lg border border-[#d5e5de] bg-white px-3 py-2.5 text-sm"><option value="video">آنلاین</option><option value="in_person">حضوری</option><option value="phone">تلفنی</option></select></label>
      {mode === "in_person" && <label className="text-xs font-semibold sm:col-span-2">نشانی محل مصاحبه<input required maxLength={500} value={location} onChange={(event) => setLocation(event.target.value)} className="mt-2 w-full rounded-lg border border-[#d5e5de] px-3 py-2.5 text-sm" /></label>}
      {mode === "video" && <label className="text-xs font-semibold sm:col-span-2">لینک جلسه (HTTPS)<input required type="url" pattern="https://.*" dir="ltr" placeholder="https://..." value={meetingUrl} onChange={(event) => setMeetingUrl(event.target.value)} className="mt-2 w-full rounded-lg border border-[#d5e5de] px-3 py-2.5 text-left text-sm" /></label>}
      <label className="text-xs font-semibold sm:col-span-2">توضیحات اختیاری<textarea maxLength={1000} rows={2} value={note} onChange={(event) => setNote(event.target.value)} className="mt-2 w-full rounded-lg border border-[#d5e5de] px-3 py-2.5 text-sm" /></label>
      <p className="text-[11px] leading-5 text-[#819096] sm:col-span-2">زمان باید حداقل ۳۰ دقیقه و حداکثر ۹۰ روز آینده باشد. سیستم از تداخل زمان برای کارجو و شرکت جلوگیری می‌کند.</p>
      {error && <p role="alert" className="text-xs text-red-700 sm:col-span-2">{error}</p>}
      <button type="submit" disabled={busy} className="btn btn-primary sm:col-span-2">{busy ? "در حال ثبت..." : "ارسال پیشنهاد مصاحبه"}</button>
    </form>}
  </div>;
}
