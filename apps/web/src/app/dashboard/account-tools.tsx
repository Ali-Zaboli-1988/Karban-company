"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { useAuth } from "@/lib/auth";

const API = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000/api/v1";
type Notice = { id: string; title: string; body: string | null; readAt: string | null; createdAt: string };
type Ticket = { id: string; subject: string; status: string; priority: string; createdAt: string; updatedAt: string };
type TicketMessage = { id: string; authorUserId: string; authorType: "customer" | "support" | "admin"; body: string; createdAt: string };
type DeletionRequest = { id: string; status: string; requestedAt: string; scheduledFor: string; cancelledAt: string | null };

async function parseResponse<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => null) as { message?: string | string[] } | T | null;
  if (!response.ok) {
    const raw = data && typeof data === "object" && "message" in data ? data.message : undefined;
    throw new Error(typeof raw === "string" ? raw : Array.isArray(raw) ? raw.join("، ") : "عملیات پشتیبانی ناموفق بود.");
  }
  return data as T;
}

const statusLabel: Record<string, string> = {
  open: "باز",
  in_progress: "در حال پیگیری",
  resolved: "حل‌شده",
  closed: "بسته",
};

export function AccountTools({ token }: { token: string }) {
  const { refreshCurrentUser } = useAuth();
  const headers = useMemo(() => ({ Authorization: "Bearer " + token, "Content-Type": "application/json" }), [token]);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [selectedTicketId, setSelectedTicketId] = useState("");
  const [ticketMessages, setTicketMessages] = useState<TicketMessage[]>([]);
  const [ticketReply, setTicketReply] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [replyBusy, setReplyBusy] = useState(false);
  const [deletionRequest, setDeletionRequest] = useState<DeletionRequest | null>(null);
  const [deletionPassword, setDeletionPassword] = useState("");
  const [deletionCode, setDeletionCode] = useState("");
  const [deletionRecoveryCode, setDeletionRecoveryCode] = useState("");
  const [deletionError, setDeletionError] = useState("");
  const [deletionMessage, setDeletionMessage] = useState("");
  const [deletionBusy, setDeletionBusy] = useState(false);
  const [deletionStatusReady, setDeletionStatusReady] = useState(false);
  const [deletionStatusError, setDeletionStatusError] = useState("");

  const load = useCallback(async () => {
    const [noticeRes, ticketRes] = await Promise.all([
      fetch(API + "/notifications", { headers }),
      fetch(API + "/support/tickets/me", { headers }),
    ]);
    if (noticeRes.ok) setNotices((await noticeRes.json() as { data: Notice[] }).data);
    if (ticketRes.ok) setTickets(await ticketRes.json() as Ticket[]);
    try {
      const deletionRes = await fetch(API + "/auth/account-deletion", { headers, cache: "no-store" });
      if (!deletionRes.ok) throw new Error("دریافت وضعیت درخواست حذف حساب ناموفق بود.");
      setDeletionRequest(await deletionRes.json() as DeletionRequest | null);
      setDeletionStatusError("");
    } catch {
      setDeletionStatusError("وضعیت درخواست حذف حساب در دسترس نیست. صفحه را دوباره بارگذاری کنید.");
    } finally {
      setDeletionStatusReady(true);
    }
  }, [headers]);

  const loadTicketMessages = useCallback(async (ticketId: string) => {
    const response = await fetch(API + "/support/tickets/" + ticketId + "/messages", { headers, cache: "no-store" });
    setTicketMessages(await parseResponse<TicketMessage[]>(response));
  }, [headers]);

  useEffect(() => { void Promise.resolve().then(load); }, [load]);

  async function openTicket(ticketId: string) {
    setSelectedTicketId(ticketId); setTicketMessages([]); setError("");
    try { await loadTicketMessages(ticketId); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "دریافت گفت‌وگوی تیکت ناموفق بود."); }
  }

  async function markRead(id: string) {
    await fetch(API + "/notifications/" + id + "/read", { method: "PATCH", headers });
    await load();
  }

  async function createTicket(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(API + "/support/tickets", { method: "POST", headers, body: JSON.stringify({ subject, body }) });
      const created = await parseResponse<{ id: string }>(response);
      setSubject(""); setBody(""); setMessage("درخواست پشتیبانی ثبت شد.");
      await load();
      await openTicket(created.id);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "خطا در ثبت تیکت."); }
    finally { setBusy(false); }
  }

  async function sendTicketReply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedTicketId || !ticketReply.trim()) return;
    setReplyBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(API + "/support/tickets/" + selectedTicketId + "/messages", {
        method: "POST", headers, body: JSON.stringify({ body: ticketReply }),
      });
      await parseResponse<TicketMessage>(response);
      setTicketReply(""); setMessage("پیام شما به گفت‌وگوی تیکت اضافه شد.");
      await load();
      await loadTicketMessages(selectedTicketId);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "ارسال پیام ناموفق بود."); }
    finally { setReplyBusy(false); }
  }

  function deletionProof() {
    return {
      password: deletionPassword,
      ...(deletionCode.trim() ? { code: deletionCode.trim() } : {}),
      ...(deletionRecoveryCode.trim() ? { recoveryCode: deletionRecoveryCode.trim() } : {}),
    };
  }

  function clearDeletionProof() {
    setDeletionPassword("");
    setDeletionCode("");
    setDeletionRecoveryCode("");
  }

  async function requestDeletion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setDeletionBusy(true); setDeletionError(""); setDeletionMessage("");
    try {
      const response = await fetch(API + "/auth/account-deletion", {
        method: "POST", headers, body: JSON.stringify(deletionProof()),
      });
      const created = await parseResponse<DeletionRequest>(response);
      setDeletionRequest(created);
      clearDeletionProof();
      setDeletionMessage("درخواست ثبت شد. حساب شما اکنون در وضعیت انتظار برای حذف است.");
      try { await refreshCurrentUser(); }
      catch { setDeletionError("درخواست ثبت شد، اما بازیابی وضعیت نشست کامل نشد. صفحه را تازه‌سازی کنید."); }
    } catch (cause) {
      setDeletionError(cause instanceof Error ? cause.message : "ثبت درخواست حذف ناموفق بود.");
    } finally {
      setDeletionBusy(false);
    }
  }

  async function cancelDeletion(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setDeletionBusy(true); setDeletionError(""); setDeletionMessage("");
    try {
      const response = await fetch(API + "/auth/account-deletion/cancel", {
        method: "POST", headers, body: JSON.stringify(deletionProof()),
      });
      await parseResponse<{ id: string; status: string; cancelledAt: string }>(response);
      setDeletionRequest((current) => current ? { ...current, status: "cancelled", cancelledAt: new Date().toISOString() } : current);
      clearDeletionProof();
      setDeletionMessage("درخواست حذف لغو شد. حساب فعال شده است؛ پروفایل کارجو همچنان خصوصی می‌ماند.");
      try { await refreshCurrentUser(); }
      catch { setDeletionError("درخواست لغو شد، اما بازیابی وضعیت نشست کامل نشد. صفحه را تازه‌سازی کنید."); }
    } catch (cause) {
      setDeletionError(cause instanceof Error ? cause.message : "لغو درخواست حذف ناموفق بود.");
    } finally {
      setDeletionBusy(false);
    }
  }

  const selectedTicket = tickets.find((ticket) => ticket.id === selectedTicketId) ?? null;
  const deletionPending = deletionRequest?.status === "requested";

  return <section className="container pb-12">
    <section className="mb-6 rounded-2xl border border-[#e5edeb] bg-white p-6">
      <h2 className="text-lg font-extrabold">مدیریت حذف حساب</h2>
      {deletionMessage && <p role="status" className="mt-3 rounded-lg bg-[#effaf5] p-3 text-xs text-[#176c58]">{deletionMessage}</p>}
      {deletionError && <p role="alert" className="mt-3 rounded-lg bg-red-50 p-3 text-xs text-red-700">{deletionError}</p>}
      {!deletionStatusReady ? <p className="mt-3 text-sm text-[#819096]">در حال دریافت وضعیت درخواست...</p> : deletionStatusError ? <p role="alert" className="mt-3 text-sm text-red-700">{deletionStatusError}</p> : deletionPending ? <>
        <p className="mt-3 text-sm leading-7 text-[#647780]">درخواست حذف حساب شما ثبت شده است. حساب در وضعیت انتظار قرار دارد، پروفایل کارجو از انتشار عمومی خارج شده و نشست‌های دیگر لغو شده‌اند. برای لغو درخواست، گذرواژه و روش تأیید دومرحله‌ای را دوباره وارد کنید. تا زمان لغو، از این نشست خارج نشوید. پس از لغو، پروفایل همچنان خصوصی می‌ماند.</p>
        <p className="mt-2 text-xs text-[#819096]">زمان ثبت: {new Date(deletionRequest.requestedAt).toLocaleString("fa-IR")}</p>
        <form onSubmit={(event) => void cancelDeletion(event)} className="mt-4 space-y-3">
          <input required type="password" minLength={12} maxLength={128} autoComplete="current-password" value={deletionPassword} onChange={(event) => setDeletionPassword(event.target.value)} placeholder="گذرواژه فعلی" className="w-full rounded-xl border border-[#dfe9e5] px-3 py-3 text-sm" />
          <div className="grid gap-3 sm:grid-cols-2">
            <input inputMode="numeric" maxLength={6} value={deletionCode} onChange={(event) => { setDeletionCode(event.target.value.replace(/\D/g, "").slice(0, 6)); setDeletionRecoveryCode(""); }} placeholder="کد TOTP شش‌رقمی" className="w-full rounded-xl border border-[#dfe9e5] px-3 py-3 text-sm" />
            <input maxLength={27} value={deletionRecoveryCode} onChange={(event) => { setDeletionRecoveryCode(event.target.value.toUpperCase().slice(0, 27)); setDeletionCode(""); }} placeholder="یا کد بازیابی MFA" className="w-full rounded-xl border border-[#dfe9e5] px-3 py-3 text-sm" />
          </div>
          <label className="flex items-start gap-2 text-xs leading-6 text-[#647780]"><input required type="checkbox" className="mt-1" /> تأیید می‌کنم که لغو درخواست، پروفایل کارجو را به‌صورت خودکار عمومی نمی‌کند.</label>
          <button disabled={deletionBusy} className="btn btn-primary !px-5 !py-2 disabled:opacity-40">{deletionBusy ? "در حال لغو..." : "لغو درخواست حذف"}</button>
        </form>
      </> : <>
        {deletionRequest?.status === "cancelled" && <p className="mt-3 text-xs text-[#176c58]">آخرین درخواست حذف لغو شده است.</p>}
        <p className="mt-3 text-sm leading-7 text-[#647780]">ثبت درخواست، حساب را به وضعیت انتظار برای حذف می‌برد، پروفایل کارجو را خصوصی می‌کند و نشست‌های دیگر را لغو می‌کند. ورود جدید و استفاده از بخش‌های عادی حساب تا زمان لغو درخواست مسدود خواهد بود. این مرحله به‌تنهایی هیچ داده یا فایل ذخیره‌شده‌ای را به‌صورت فیزیکی پاک نمی‌کند.</p>
        <p className="mt-2 text-xs leading-6 text-[#819096]">برای امنیت، گذرواژه فعلی را وارد کنید. اگر MFA فعال است، کد TOTP یا یک کد بازیابی استفاده‌نشده نیز لازم است.</p>
        <form onSubmit={(event) => void requestDeletion(event)} className="mt-4 space-y-3">
          <input required type="password" minLength={12} maxLength={128} autoComplete="current-password" value={deletionPassword} onChange={(event) => setDeletionPassword(event.target.value)} placeholder="گذرواژه فعلی" className="w-full rounded-xl border border-[#dfe9e5] px-3 py-3 text-sm" />
          <div className="grid gap-3 sm:grid-cols-2">
            <input inputMode="numeric" maxLength={6} value={deletionCode} onChange={(event) => { setDeletionCode(event.target.value.replace(/\D/g, "").slice(0, 6)); setDeletionRecoveryCode(""); }} placeholder="کد TOTP شش‌رقمی" className="w-full rounded-xl border border-[#dfe9e5] px-3 py-3 text-sm" />
            <input maxLength={27} value={deletionRecoveryCode} onChange={(event) => { setDeletionRecoveryCode(event.target.value.toUpperCase().slice(0, 27)); setDeletionCode(""); }} placeholder="یا کد بازیابی MFA" className="w-full rounded-xl border border-[#dfe9e5] px-3 py-3 text-sm" />
          </div>
          <label className="flex items-start gap-2 text-xs leading-6 text-[#647780]"><input required type="checkbox" className="mt-1" /> متوجه هستم که با ثبت درخواست، دسترسی عادی حسابم محدود و پروفایلم خصوصی می‌شود.</label>
          <button disabled={deletionBusy} className="rounded-xl bg-red-700 px-5 py-3 text-sm font-bold text-white disabled:opacity-40">{deletionBusy ? "در حال ثبت..." : "ثبت درخواست حذف حساب"}</button>
        </form>
      </>}
    </section>
    {!deletionPending && <div className="grid gap-6 lg:grid-cols-2">
      <section className="rounded-2xl border border-[#e5edeb] bg-white p-6">
        <div className="flex items-center justify-between"><h2 className="text-lg font-extrabold">اعلان‌ها</h2><span className="text-xs text-[#819096]">{notices.filter((item) => !item.readAt).length} خوانده‌نشده</span></div>
        <div className="mt-4 space-y-2">{notices.map((notice) => <article key={notice.id} className={"rounded-xl p-4 " + (notice.readAt ? "bg-[#f7faf9]" : "bg-[#eef8f4]")}><div className="font-bold text-sm">{notice.title}</div>{notice.body && <p className="mt-1 text-xs leading-6 text-[#647780]">{notice.body}</p>}{!notice.readAt && <button onClick={() => void markRead(notice.id)} className="mt-2 text-xs font-bold text-[#087e78]">علامت‌گذاری به‌عنوان خوانده‌شده</button>}</article>)}{notices.length === 0 && <p className="text-sm text-[#819096]">اعلانی برای نمایش وجود ندارد.</p>}</div>
      </section>
      <section className="rounded-2xl border border-[#e5edeb] bg-white p-6">
        <h2 className="text-lg font-extrabold">پشتیبانی کاربان</h2>
        {message && <p role="status" className="mt-3 rounded-lg bg-[#effaf5] p-3 text-xs text-[#176c58]">{message}</p>}
        {error && <p role="alert" className="mt-3 rounded-lg bg-red-50 p-3 text-xs text-red-700">{error}</p>}
        <form onSubmit={(event) => void createTicket(event)} className="mt-4 space-y-3">
          <input required minLength={3} maxLength={180} value={subject} onChange={(event) => setSubject(event.target.value)} placeholder="موضوع درخواست" className="w-full rounded-xl border border-[#dfe9e5] px-3 py-3 text-sm" />
          <textarea required minLength={10} maxLength={5000} rows={3} value={body} onChange={(event) => setBody(event.target.value)} placeholder="شرح درخواست یا مشکل..." className="w-full rounded-xl border border-[#dfe9e5] px-3 py-3 text-sm" />
          <button disabled={busy} className="btn btn-primary w-full !py-2 disabled:opacity-40">{busy ? "در حال ثبت..." : "ثبت درخواست پشتیبانی"}</button>
        </form>
        <div className="mt-5 border-t border-[#edf1ef] pt-4"><h3 className="text-sm font-bold">درخواست‌های قبلی</h3><div className="mt-3 space-y-2">{tickets.map((ticket) => <button key={ticket.id} type="button" onClick={() => void openTicket(ticket.id)} className={"flex w-full items-center justify-between gap-3 rounded-lg p-3 text-right " + (ticket.id === selectedTicketId ? "bg-[#eef8f4] ring-1 ring-[#b9d9d0]" : "bg-[#f7faf9]")}><span className="text-xs font-semibold">{ticket.subject}</span><span className="text-[11px] text-[#647780]">{statusLabel[ticket.status] ?? ticket.status}</span></button>)}{tickets.length === 0 && <p className="text-xs text-[#819096]">هنوز تیکتی ثبت نکرده‌اید.</p>}</div></div>
        {selectedTicket && <div className="mt-5 border-t border-[#edf1ef] pt-4">
          <div className="flex items-center justify-between gap-3"><h3 className="text-sm font-bold">گفت‌وگوی: {selectedTicket.subject}</h3><span className="text-[11px] text-[#647780]">{statusLabel[selectedTicket.status] ?? selectedTicket.status}</span></div>
          <div className="mt-3 max-h-80 space-y-3 overflow-y-auto rounded-xl bg-[#f7faf9] p-3">
            {ticketMessages.map((item) => <article key={item.id} className={"rounded-lg p-3 " + (item.authorType === "customer" ? "bg-white" : "bg-[#eaf7f3]")}><div className="flex items-center justify-between gap-3 text-[11px] text-[#647780]"><span>{item.authorType === "customer" ? "شما" : "پشتیبانی کاربان"}</span><time>{new Date(item.createdAt).toLocaleString("fa-IR")}</time></div><p className="mt-2 whitespace-pre-wrap text-sm leading-7">{item.body}</p></article>)}
            {ticketMessages.length === 0 && <p className="text-xs text-[#819096]">هنوز پیامی ثبت نشده است.</p>}
          </div>
          {selectedTicket.status !== "closed" ? <form onSubmit={(event) => void sendTicketReply(event)} className="mt-3 space-y-2"><textarea required minLength={1} maxLength={5000} rows={3} value={ticketReply} onChange={(event) => setTicketReply(event.target.value)} placeholder="پیام تکمیلی خود را بنویسید..." className="w-full rounded-xl border border-[#dfe9e5] px-3 py-3 text-sm" /><button disabled={replyBusy || !ticketReply.trim()} className="btn btn-primary !px-4 !py-2 !text-xs disabled:opacity-40">{replyBusy ? "در حال ارسال..." : "ارسال پیام"}</button></form> : <p className="mt-3 rounded-lg bg-[#f7faf9] p-3 text-xs text-[#647780]">این تیکت بسته شده است. برای درخواست جدید، تیکت تازه‌ای ثبت کنید.</p>}
        </div>}
      </section>
    </div>}
  </section>;
}
