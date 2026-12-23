"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { useAuth } from "@/lib/auth";

const API = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000/api/v1";
type Conversation = { id: string; counterpartUserId: string; applicationId: string | null; jobTitle: string | null; companyName: string | null; candidateName: string | null; lastReadAt: string | null };
type Message = { id: string; senderId: string; body: string; createdAt: string; readAt: string | null; moderationHiddenAt: string | null };

export default function MessagesPage() {
  const router = useRouter();
  const { user, accessToken, loading } = useAuth();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [body, setBody] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [reportBusy, setReportBusy] = useState(false);
  const [reportReason, setReportReason] = useState("harassment");
  const [feedback, setFeedback] = useState("");

  const headers = useMemo(() => ({ Authorization: "Bearer " + accessToken, "Content-Type": "application/json" }), [accessToken]);

  const loadMessages = useCallback(async (conversationId: string) => {
    const response = await fetch(API + "/conversations/" + conversationId + "/messages", { headers });
    if (!response.ok) throw new Error("دریافت پیام‌ها ناموفق بود.");
    setMessages(await response.json() as Message[]);
    await fetch(API + "/conversations/" + conversationId + "/read", { method: "PATCH", headers });
  }, [headers]);

  useEffect(() => {
    if (!loading && !user) router.replace("/login");
  }, [loading, user, router]);

  useEffect(() => {
    if (!user || !accessToken) return;
    fetch(API + "/conversations", { headers })
      .then(async (response) => {
        if (!response.ok) throw new Error("دریافت گفت‌وگوها ناموفق بود.");
        const data = await response.json() as Conversation[];
        setConversations(data);
        const requested = new URLSearchParams(window.location.search).get("conversation");
        const initial = data.find((item) => item.id === requested)?.id ?? data[0]?.id ?? "";
        setSelectedId(initial);
      })
      .catch((cause) => setError(cause instanceof Error ? cause.message : "خطا."));
  }, [user, accessToken, headers]);

  useEffect(() => {
    if (!selectedId) return;
    void Promise.resolve().then(() => loadMessages(selectedId)).catch((cause) => setError(cause instanceof Error ? cause.message : "خطا در دریافت پیام‌ها."));
  }, [selectedId, loadMessages]);

  async function reportTarget(targetType: "message" | "user" | "profile", targetId: string) {
    setReportBusy(true); setError(""); setFeedback("");
    try {
      const response = await fetch(API + "/reports", {
        method: "POST", headers,
        body: JSON.stringify({ targetType, targetId, reason: reportReason, details: "گزارش از بخش پیام‌های کاربان" }),
      });
      const data = await response.json() as { message?: string };
      if (!response.ok) throw new Error(data.message ?? "ثبت گزارش ناموفق بود.");
      setFeedback("گزارش ثبت شد و برای بررسی به تیم نظارت ارسال شد.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "خطا در ثبت گزارش."); }
    finally { setReportBusy(false); }
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedId || !body.trim()) return;
    setBusy(true); setError("");
    try {
      const response = await fetch(API + "/conversations/" + selectedId + "/messages", {
        method: "POST", headers, body: JSON.stringify({ body }),
      });
      const data = await response.json() as { message?: string };
      if (!response.ok) throw new Error(data.message ?? "ارسال پیام ناموفق بود.");
      setBody("");
      await loadMessages(selectedId);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "خطا در ارسال پیام."); }
    finally { setBusy(false); }
  }

  if (loading || !user || !accessToken) return <main className="grid min-h-screen place-items-center bg-[#f8fbfa] text-sm text-[#647780]">در حال بررسی نشست...</main>;

  const selected = conversations.find((item) => item.id === selectedId);
  const counterpartId = selected?.counterpartUserId ?? messages.find((item) => item.senderId !== user.id)?.senderId;
  return <main className="min-h-screen bg-[#f8fbfa]">
    <header className="site-header bg-white"><div className="container flex items-center justify-between"><Link href="/" className="brand"><span className="brand-mark">ک</span><span>کاربان</span></Link><Link href="/dashboard" className="nav-link">بازگشت به داشبورد</Link></div></header>
    <section className="container py-8">
      <h1 className="text-2xl font-extrabold">پیام‌های کاربان</h1>
      <div className="mt-6 grid min-h-[620px] overflow-hidden rounded-2xl border border-[#e5edeb] bg-white lg:grid-cols-[300px_1fr]">
        <aside className="border-b border-[#e5edeb] p-4 lg:border-b-0 lg:border-l">
          <h2 className="mb-3 text-sm font-extrabold">گفت‌وگوها</h2>
          <div className="space-y-2">{conversations.map((conversation) => <button key={conversation.id} onClick={() => setSelectedId(conversation.id)} className={"w-full rounded-xl p-3 text-right " + (selectedId === conversation.id ? "bg-[#eef8f4]" : "bg-[#f8fbfa] hover:bg-[#f0f6f4]")}><div className="text-sm font-bold">{conversation.jobTitle ?? "گفت‌وگوی استخدامی"}</div><div className="mt-1 text-xs text-[#647780]">{user.role === "employer" ? conversation.candidateName : conversation.companyName}</div></button>)}{conversations.length === 0 && <p className="text-xs leading-6 text-[#819096]">هنوز گفت‌وگویی ندارید. پس از ثبت درخواست استخدام، گفت‌وگو ایجاد می‌شود.</p>}</div>
        </aside>
        <section className="flex min-h-[620px] flex-col">
          <div className="border-b border-[#e5edeb] p-4"><div className="flex flex-wrap items-start justify-between gap-3"><div><div className="font-bold">{selected?.jobTitle ?? "گفت‌وگو را انتخاب کنید"}</div><div className="mt-1 text-xs text-[#647780]">{selected ? (user.role === "employer" ? selected.candidateName : selected.companyName) : ""}</div></div>{selected && counterpartId && <div className="flex flex-wrap items-center gap-2"><select value={reportReason} onChange={(event) => setReportReason(event.target.value)} aria-label="دلیل گزارش" className="rounded-lg border border-[#dfe9e5] bg-white px-2 py-2 text-[11px]"><option value="harassment">آزار و رفتار نامناسب</option><option value="spam">هرزنامه</option><option value="discrimination">تبعیض</option><option value="privacy">نقض حریم خصوصی</option><option value="impersonation">جعل هویت</option><option value="other">سایر</option></select><button type="button" disabled={reportBusy} onClick={() => void reportTarget("user", counterpartId)} className="rounded-lg bg-red-50 px-2.5 py-2 text-[11px] font-semibold text-red-700">گزارش حساب</button>{user.role === "employer" && <button type="button" disabled={reportBusy} onClick={() => void reportTarget("profile", counterpartId)} className="rounded-lg bg-red-50 px-2.5 py-2 text-[11px] font-semibold text-red-700">گزارش پروفایل</button>}</div>}</div></div>
          {error && <p role="alert" className="m-4 rounded-lg bg-red-50 p-3 text-xs text-red-700">{error}</p>}
          {feedback && <p role="status" className="mx-4 mt-3 rounded-lg bg-[#effaf5] p-3 text-xs text-[#176c58]">{feedback}</p>}
          <div className="flex-1 space-y-3 overflow-y-auto p-4">
            {messages.map((message) => <div key={message.id} className={"flex " + (message.senderId === user.id ? "justify-start" : "justify-end")}><div className="max-w-[80%]"><div className={"rounded-2xl px-4 py-3 " + (message.senderId === user.id ? "bg-[#eaf6f1] text-[#234c47]" : "bg-[#f1f4f3] text-[#40545a]")}><p className="whitespace-pre-wrap text-sm leading-7">{message.body}</p><div className="mt-1 text-left text-[10px] text-[#829297]">{new Date(message.createdAt).toLocaleString("fa-IR")}</div></div>{message.senderId !== user.id && !message.moderationHiddenAt && <button type="button" disabled={reportBusy} onClick={() => void reportTarget("message", message.id)} className="mt-1 text-[10px] font-semibold text-red-700">گزارش این پیام</button>}</div></div>)}
            {selectedId && messages.length === 0 && <p className="pt-10 text-center text-xs text-[#819096]">هنوز پیامی ارسال نشده است.</p>}
          </div>
          <form onSubmit={send} className="flex gap-2 border-t border-[#e5edeb] p-4"><input value={body} onChange={(e) => setBody(e.target.value)} maxLength={5000} placeholder="پیام خود را بنویسید..." disabled={!selectedId || busy} className="min-w-0 flex-1 rounded-xl border border-[#dfe9e5] px-4 py-3 text-sm outline-none focus:border-[#087e78]" /><button disabled={!selectedId || busy || !body.trim()} className="btn btn-primary">{busy ? "..." : "ارسال"}</button></form>
        </section>
      </div>
    </section>
  </main>;
}
