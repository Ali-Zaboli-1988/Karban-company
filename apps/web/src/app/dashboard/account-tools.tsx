"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";

const API = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000/api/v1";
type Notice = { id: string; title: string; body: string | null; readAt: string | null; createdAt: string };
type Ticket = { id: string; subject: string; status: string; priority: string; createdAt: string };

export function AccountTools({ token }: { token: string }) {
  const headers = useMemo(() => ({ Authorization: "Bearer " + token, "Content-Type": "application/json" }), [token]);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [noticeRes, ticketRes] = await Promise.all([
      fetch(API + "/notifications", { headers }),
      fetch(API + "/support/tickets/me", { headers }),
    ]);
    if (noticeRes.ok) setNotices((await noticeRes.json() as { data: Notice[] }).data);
    if (ticketRes.ok) setTickets(await ticketRes.json() as Ticket[]);
  }, [headers]);

  useEffect(() => { void Promise.resolve().then(load); }, [load]);

  async function markRead(id: string) {
    await fetch(API + "/notifications/" + id + "/read", { method: "PATCH", headers });
    await load();
  }

  async function createTicket(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(API + "/support/tickets", { method: "POST", headers, body: JSON.stringify({ subject, body }) });
      const data = await response.json() as { message?: string };
      if (!response.ok) throw new Error(data.message ?? "ثبت تیکت ناموفق بود.");
      setSubject(""); setBody(""); setMessage("درخواست پشتیبانی ثبت شد."); await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "خطا در ثبت تیکت."); }
    finally { setBusy(false); }
  }

  return <section className="container pb-12">
    <div className="grid gap-6 lg:grid-cols-2">
      <section className="rounded-2xl border border-[#e5edeb] bg-white p-6">
        <div className="flex items-center justify-between"><h2 className="text-lg font-extrabold">اعلان‌ها</h2><span className="text-xs text-[#819096]">{notices.filter((item) => !item.readAt).length} خوانده‌نشده</span></div>
        <div className="mt-4 space-y-2">{notices.map((notice) => <article key={notice.id} className={"rounded-xl p-4 " + (notice.readAt ? "bg-[#f7faf9]" : "bg-[#eef8f4]")}><div className="font-bold text-sm">{notice.title}</div>{notice.body && <p className="mt-1 text-xs leading-6 text-[#647780]">{notice.body}</p>}{!notice.readAt && <button onClick={() => markRead(notice.id)} className="mt-2 text-xs font-bold text-[#087e78]">علامت‌گذاری به‌عنوان خوانده‌شده</button>}</article>)}{notices.length === 0 && <p className="text-sm text-[#819096]">اعلانی برای نمایش وجود ندارد.</p>}</div>
      </section>
      <section className="rounded-2xl border border-[#e5edeb] bg-white p-6">
        <h2 className="text-lg font-extrabold">پشتیبانی کاربان</h2>
        {message && <p role="status" className="mt-3 rounded-lg bg-[#effaf5] p-3 text-xs text-[#176c58]">{message}</p>}
        {error && <p role="alert" className="mt-3 rounded-lg bg-red-50 p-3 text-xs text-red-700">{error}</p>}
        <form onSubmit={createTicket} className="mt-4 space-y-3">
          <input required minLength={3} maxLength={180} value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="موضوع درخواست" className="w-full rounded-xl border border-[#dfe9e5] px-3 py-3 text-sm" />
          <textarea required minLength={10} maxLength={5000} rows={3} value={body} onChange={(e) => setBody(e.target.value)} placeholder="شرح درخواست یا مشکل..." className="w-full rounded-xl border border-[#dfe9e5] px-3 py-3 text-sm" />
          <button disabled={busy} className="btn btn-primary w-full !py-2">{busy ? "در حال ثبت..." : "ثبت درخواست پشتیبانی"}</button>
        </form>
        <div className="mt-5 border-t border-[#edf1ef] pt-4"><h3 className="text-sm font-bold">درخواست‌های قبلی</h3><div className="mt-3 space-y-2">{tickets.map((ticket) => <div key={ticket.id} className="flex items-center justify-between gap-3 rounded-lg bg-[#f7faf9] p-3"><span className="text-xs font-semibold">{ticket.subject}</span><span className="text-[11px] text-[#647780]">{ticket.status}</span></div>)}{tickets.length === 0 && <p className="text-xs text-[#819096]">هنوز تیکتی ثبت نکرده‌اید.</p>}</div></div>
      </section>
    </div>
  </section>;
}
