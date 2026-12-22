"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";

const API = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000/api/v1";
type StaffRole = "admin" | "support";
type Ticket = {
  id: string;
  subject: string;
  status: string;
  priority: string;
  createdAt: string;
  updatedAt: string;
  userEmail: string;
  assignedToUserId: string | null;
  assignedToEmail: string | null;
};
type TicketMessage = {
  id: string;
  authorUserId: string;
  authorType: "customer" | "support" | "admin";
  body: string;
  createdAt: string;
};

async function parseResponse<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => null) as { message?: string | string[] } | T | null;
  if (!response.ok) {
    const raw = data && typeof data === "object" && "message" in data ? data.message : undefined;
    throw new Error(typeof raw === "string" ? raw : Array.isArray(raw) ? raw.join("، ") : "عملیات تیکت ناموفق بود.");
  }
  return data as T;
}

export function SupportQueue({ token, userId, role }: { token: string; userId: string; role: StaffRole }) {
  const headers = useMemo(() => ({ Authorization: "Bearer " + token, "Content-Type": "application/json" }), [token]);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const selectedIdRef = useRef("");
  const [messages, setMessages] = useState<TicketMessage[]>([]);
  const [reply, setReply] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const loadMessages = useCallback(async (ticketId: string) => {
    const response = await fetch(API + "/admin/support/tickets/" + ticketId + "/messages", { headers, cache: "no-store" });
    setMessages(await parseResponse<TicketMessage[]>(response));
  }, [headers]);

  useEffect(() => { selectedIdRef.current = selectedId; }, [selectedId]);

  const loadQueue = useCallback(async () => {
    const response = await fetch(API + "/admin/support/tickets", { headers, cache: "no-store" });
    const rows = await parseResponse<Ticket[]>(response);
    setTickets(rows);
    const currentId = selectedIdRef.current;
    const nextId = rows.some((ticket) => ticket.id === currentId) ? currentId : rows[0]?.id ?? "";
    setSelectedId(nextId);
    if (nextId) await loadMessages(nextId);
    else setMessages([]);
  }, [headers, loadMessages]);

  useEffect(() => {
    void Promise.resolve().then(loadQueue)
      .catch((cause) => setError(cause instanceof Error ? cause.message : "بارگذاری صف پشتیبانی ناموفق بود."))
      .finally(() => setLoading(false));
  }, [loadQueue]);

  async function selectTicket(ticketId: string) {
    setSelectedId(ticketId); setMessages([]); setError(""); setNotice("");
    try { await loadMessages(ticketId); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "دریافت پیام‌ها ناموفق بود."); }
  }

  async function claimTicket() {
    if (!selectedId) return;
    setBusy(true); setError(""); setNotice("");
    try {
      await parseResponse(await fetch(API + "/admin/support/tickets/" + selectedId + "/claim", { method: "POST", headers }));
      setNotice("تیکت به شما تخصیص داده شد.");
      await loadQueue();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "تخصیص تیکت ناموفق بود."); }
    finally { setBusy(false); }
  }

  async function sendReply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedId || !reply.trim()) return;
    setBusy(true); setError(""); setNotice("");
    try {
      await parseResponse(await fetch(API + "/admin/support/tickets/" + selectedId + "/messages", {
        method: "POST", headers, body: JSON.stringify({ body: reply }),
      }));
      setReply(""); setNotice("پاسخ برای کاربر ارسال شد.");
      await loadQueue();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "ارسال پاسخ ناموفق بود."); }
    finally { setBusy(false); }
  }

  async function changeStatus(status: "resolved" | "closed") {
    if (!selectedId) return;
    setBusy(true); setError(""); setNotice("");
    try {
      await parseResponse(await fetch(API + "/admin/support/tickets/" + selectedId, {
        method: "PATCH", headers, body: JSON.stringify({ status }),
      }));
      setNotice(status === "resolved" ? "تیکت به‌عنوان حل‌شده ثبت شد." : "تیکت بسته شد.");
      await loadQueue();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "تغییر وضعیت ناموفق بود."); }
    finally { setBusy(false); }
  }

  const selected = tickets.find((ticket) => ticket.id === selectedId) ?? null;
  const assignedToMe = selected?.assignedToUserId === userId;
  const assignedElsewhere = !!selected?.assignedToUserId && !assignedToMe;

  return <section className="mt-8 rounded-2xl border border-[#e5edeb] bg-white p-6" dir="rtl">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h2 className="text-lg font-extrabold">صف پشتیبانی</h2><p className="mt-1 text-xs text-[#647780]">تخصیص تیکت، گفت‌وگوی ثبت‌شده و تغییر وضعیت با ثبت رویداد ممیزی.</p></div>
      <button type="button" disabled={busy || loading} onClick={() => { setLoading(true); setError(""); void loadQueue().catch((cause) => setError(cause instanceof Error ? cause.message : "بارگذاری ناموفق بود.")).finally(() => setLoading(false)); }} className="btn btn-quiet !px-3 !py-2 !text-xs disabled:opacity-40">به‌روزرسانی صف</button>
    </div>
    {notice && <p role="status" className="mt-4 rounded-lg border border-[#b9e3d4] bg-[#effaf5] p-3 text-sm text-[#176c58]">{notice}</p>}
    {error && <p role="alert" className="mt-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>}
    {loading ? <p className="mt-5 text-sm text-[#647780]">در حال دریافت صف...</p> : <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(250px,0.8fr)_minmax(0,1.6fr)]">
      <aside className="space-y-2">
        <div className="mb-2 text-xs font-bold text-[#647780]">{tickets.length} تیکت فعال</div>
        {tickets.map((ticket) => <button key={ticket.id} type="button" onClick={() => void selectTicket(ticket.id)} className={"w-full rounded-xl border p-3 text-right transition " + (ticket.id === selectedId ? "border-[#087e78] bg-[#eef8f4]" : "border-[#e5edeb] bg-[#f9fbfa] hover:border-[#b9d9d0]")}>
          <div className="font-bold text-sm">{ticket.subject}</div>
          <div className="mt-1 text-xs text-[#647780]">{ticket.userEmail}</div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#819096]"><span>{ticket.priority === "high" ? "اولویت بالا" : "عادی"}</span><span>{ticket.assignedToUserId === userId ? "تخصیص به شما" : ticket.assignedToEmail ? ticket.assignedToEmail : "بدون تخصیص"}</span></div>
        </button>)}
        {tickets.length === 0 && <p className="rounded-xl bg-[#f7faf9] p-4 text-sm text-[#819096]">تیکت بازی در صف وجود ندارد.</p>}
      </aside>
      <main className="min-w-0 rounded-xl border border-[#e5edeb] p-4">
        {!selected ? <p className="py-12 text-center text-sm text-[#819096]">برای مشاهده جزئیات، یک تیکت را انتخاب کنید.</p> : <>
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#edf1ef] pb-4">
            <div><h3 className="font-extrabold">{selected.subject}</h3><p className="mt-1 text-xs text-[#647780]">{selected.userEmail} · {selected.priority === "high" ? "اولویت بالا" : "اولویت عادی"} · {selected.status === "in_progress" ? "در حال پیگیری" : "باز"}</p><p className="mt-1 text-xs text-[#647780]">مسئول: {assignedToMe ? "شما" : selected.assignedToEmail ?? "هنوز تخصیص داده نشده"}</p></div>
            <div className="flex flex-wrap gap-2">
              {!assignedToMe && (!assignedElsewhere || role === "admin") && <button type="button" disabled={busy} onClick={() => void claimTicket()} className="btn btn-primary !px-3 !py-2 !text-xs disabled:opacity-40">{assignedElsewhere ? "تخصیص مجدد به من" : "تخصیص به من"}</button>}
              {assignedToMe && <span className="rounded-lg bg-[#effaf5] px-3 py-2 text-xs font-bold text-[#176c58]">تخصیص‌یافته به شما</span>}
            </div>
          </div>
          <div className="mt-4 space-y-3">
            <h4 className="text-sm font-bold">گفت‌وگو</h4>
            {messages.map((item) => <article key={item.id} className={"max-w-[92%] rounded-xl p-3 " + (item.authorType === "customer" ? "bg-[#f1f5f3]" : "mr-auto bg-[#eaf7f3]")}>
              <div className="flex items-center justify-between gap-3 text-[11px] text-[#647780]"><span>{item.authorType === "customer" ? "کاربر" : item.authorType === "admin" ? "مدیر" : "پشتیبانی"}</span><time>{new Date(item.createdAt).toLocaleString("fa-IR")}</time></div>
              <p className="mt-2 whitespace-pre-wrap text-sm leading-7">{item.body}</p>
            </article>)}
            {messages.length === 0 && <p className="text-xs text-[#819096]">پیامی ثبت نشده است.</p>}
          </div>
          {assignedToMe ? <>
            <form onSubmit={(event) => void sendReply(event)} className="mt-5 border-t border-[#edf1ef] pt-4">
              <label className="text-sm font-bold" htmlFor="support-reply">پاسخ به کاربر</label>
              <textarea id="support-reply" required minLength={1} maxLength={5000} rows={4} value={reply} onChange={(event) => setReply(event.target.value)} placeholder="پاسخ خود را بنویسید..." className="mt-2 w-full rounded-xl border border-[#dfe9e5] px-3 py-3 text-sm outline-none focus:border-[#087e78]" />
              <button type="submit" disabled={busy || !reply.trim()} className="btn btn-primary !px-4 !py-2 !text-xs disabled:opacity-40">ارسال پاسخ</button>
            </form>
            <div className="mt-4 flex flex-wrap gap-2 border-t border-[#edf1ef] pt-4">
              <button type="button" disabled={busy} onClick={() => void changeStatus("resolved")} className="btn btn-quiet !px-3 !py-2 !text-xs disabled:opacity-40">علامت‌گذاری به‌عنوان حل‌شده</button>
              <button type="button" disabled={busy} onClick={() => void changeStatus("closed")} className="btn btn-quiet !px-3 !py-2 !text-xs disabled:opacity-40">بستن تیکت</button>
            </div>
          </> : <p className="mt-5 rounded-lg bg-[#f7faf9] p-3 text-xs text-[#647780]">برای پاسخ‌گویی ابتدا تیکت را به خود تخصیص دهید. کارشناس دیگر نمی‌تواند تیکت تخصیص‌یافته به همکارش را تصاحب کند؛ مدیر امکان تخصیص مجدد دارد.</p>}
        </>}
      </main>
    </div>}
  </section>;
}
