"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { useAuth } from "@/lib/auth";
import { CandidateDashboard } from "./candidate-dashboard";
import { EmployerDashboard } from "./employer-dashboard";
import { AdminDashboard } from "./admin-dashboard";
import { SupportDashboard } from "./support-dashboard";
import { AccountTools } from "./account-tools";

export default function DashboardPage() {
  const router = useRouter();
  const { user, loading, logout, accessToken, activateRole } = useAuth();
  const [candidateFullName, setCandidateFullName] = useState("");
  const [roleMessage, setRoleMessage] = useState<string | null>(null);
  const [roleBusy, setRoleBusy] = useState(false);

  useEffect(() => {
    if (!loading && !user) router.replace("/login");
  }, [loading, user, router]);

  const changeRole = async (role: "candidate" | "employer", fullName?: string) => {
    setRoleBusy(true);
    setRoleMessage(null);
    try {
      await activateRole(role, fullName);
      setCandidateFullName("");
    } catch (error) {
      setRoleMessage(error instanceof Error ? error.message : "تغییر نقش انجام نشد.");
    } finally {
      setRoleBusy(false);
    }
  };

  const activateCandidate = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void changeRole("candidate", candidateFullName);
  };

  if (loading || !user) return <main className="grid min-h-screen place-items-center bg-[#f8fbfa] text-sm text-[#647780]">در حال بررسی نشست...</main>;

  const hasCandidate = user.roles.includes("candidate");
  const hasEmployer = user.roles.includes("employer");

  return (
    <main className="min-h-screen bg-[#f8fbfa]">
      <header className="site-header bg-white"><div className="container flex items-center justify-between gap-4">
        <Link href="/" className="brand"><span className="brand-mark">ک</span><span>کاربان</span></Link>
        <div className="flex items-center gap-3">{user.status !== "deletion_pending" ? <><Link href="/messages" className="nav-link">پیام‌ها</Link><Link href="/appeals" className="nav-link">اعتراض‌ها</Link></> : null}<span className="hidden text-xs text-[#647780] sm:block" dir="ltr">{user.email}</span>{user.status === "deletion_pending" ? <span className="text-[11px] text-[#8a5b22]">برای لغو درخواست، این نشست را حفظ کنید.</span> : <button onClick={async () => { await logout(); router.replace("/"); }} className="btn btn-quiet">خروج</button>}</div>
      </div></header>

      {user.status !== "deletion_pending" && (hasCandidate || hasEmployer) ? <section className="container pt-5">
        <div className="flex flex-wrap items-center gap-3 rounded-2xl border border-[#e3ece8] bg-white p-4">
          <span className="text-sm font-bold text-[#344b44]">نقش فعال:</span>
          {hasCandidate && <button type="button" disabled={roleBusy || user.role === "candidate"} onClick={() => void changeRole("candidate")} className="btn btn-quiet disabled:opacity-50">پنل کارجو</button>}
          {hasEmployer && <button type="button" disabled={roleBusy || user.role === "employer"} onClick={() => void changeRole("employer")} className="btn btn-quiet disabled:opacity-50">پنل کارفرما</button>}
          {!hasEmployer && <button type="button" disabled={roleBusy} onClick={() => void changeRole("employer")} className="btn btn-primary disabled:opacity-50">فعال‌سازی پنل کارفرما</button>}
          {!hasCandidate && <form onSubmit={activateCandidate} className="flex flex-wrap items-center gap-2">
            <input value={candidateFullName} onChange={(event) => setCandidateFullName(event.target.value)} minLength={2} maxLength={120} required placeholder="نام و نام خانوادگی" className="input min-w-48" />
            <button type="submit" disabled={roleBusy || candidateFullName.trim().length < 2} className="btn btn-primary disabled:opacity-50">فعال‌سازی پنل کارجو</button>
          </form>}
          {roleBusy && <span className="text-xs text-[#647780]">در حال اعمال تغییر...</span>}
        </div>
        {roleMessage && <p role="alert" className="mt-2 text-sm text-red-700">{roleMessage}</p>}
      </section> : null}

      {user.status !== "deletion_pending" && user.role === "candidate" && accessToken ? <CandidateDashboard token={accessToken} /> : null}
      {user.status !== "deletion_pending" && user.role === "employer" && accessToken ? <EmployerDashboard token={accessToken} /> : null}
      {user.status !== "deletion_pending" && user.role === "admin" && accessToken ? <AdminDashboard token={accessToken} userId={user.id} /> : null}
      {accessToken ? <AccountTools token={accessToken} /> : null}
      {user.status !== "deletion_pending" && user.role === "support" && accessToken ? <SupportDashboard token={accessToken} userId={user.id} /> : null}
    </main>
  );
}
