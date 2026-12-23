import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

export const metadata: Metadata = {
  title: "پروفایل عمومی کارجو",
  description: "پروفایل حرفه‌ای و مهارت‌های منتشرشده در کاربان.",
};

export const instant = false;
const API = process.env.API_INTERNAL_URL ?? "http://127.0.0.1:4000";
const money = new Intl.NumberFormat("fa-IR");
const proficiencyLabels: Record<string, string> = {
  beginner: "مقدماتی",
  intermediate: "متوسط",
  advanced: "پیشرفته",
  expert: "حرفه‌ای",
};

type PublicProfile = {
  fullName: string;
  headline: string | null;
  bio: string | null;
  city: string | null;
  province: string | null;
  experienceYears: number;
  skills: { id: string; name: string; proficiency: string; yearsExperience: number | null }[];
};

export default async function PublicCandidatePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) notFound();

  const response = await fetch(`${API}/api/v1/candidates/${encodeURIComponent(id)}/public`, { cache: "no-store" });
  if (response.status === 404 || response.status === 400) notFound();
  if (!response.ok) throw new Error("Public candidate profile API returned " + response.status);
  const profile = await response.json() as PublicProfile;

  return (
    <main className="min-h-screen bg-[#f8fbfa]">
      <header className="site-header bg-white">
        <div className="container flex items-center justify-between">
          <Link href="/" className="brand"><span className="brand-mark">ک</span><span>کاربان</span></Link>
          <Link href="/jobs" className="nav-link">فرصت‌های شغلی</Link>
        </div>
      </header>
      <section className="container max-w-4xl py-10">
        <div className="mb-5 text-xs text-[#819096]"><Link href="/">خانه</Link> / پروفایل عمومی کارجو</div>
        <article className="rounded-3xl border border-[#e5edeb] bg-white p-6 sm:p-9">
          <div className="eyebrow">پروفایل حرفه‌ای</div>
          <h1 className="mt-4 text-2xl font-extrabold sm:text-3xl">{profile.fullName}</h1>
          {profile.headline && <p className="mt-3 text-base font-semibold text-[#087e78]">{profile.headline}</p>}
          <div className="mt-6 grid gap-3 rounded-2xl bg-[#f7faf9] p-5 sm:grid-cols-2">
            <div><div className="text-xs text-[#839399]">محدوده فعالیت</div><div className="mt-1 text-sm font-bold">{[profile.city, profile.province].filter(Boolean).join("، ") || "مشخص نشده"}</div></div>
            <div><div className="text-xs text-[#839399]">سابقه حرفه‌ای</div><div className="mt-1 text-sm font-bold">{money.format(profile.experienceYears)} سال</div></div>
          </div>
          {profile.bio && <section className="mt-8"><h2 className="text-lg font-extrabold">درباره من</h2><p className="mt-3 whitespace-pre-line text-sm leading-8 text-[#526970]">{profile.bio}</p></section>}
          <section className="mt-8">
            <h2 className="text-lg font-extrabold">مهارت‌ها</h2>
            {profile.skills.length ? (
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                {profile.skills.map((skill) => <div key={skill.id} className="rounded-xl border border-[#e5edeb] p-4">
                  <div className="font-bold">{skill.name}</div>
                  <div className="mt-2 flex flex-wrap gap-2 text-xs text-[#71848a]">
                    <span>{proficiencyLabels[skill.proficiency] ?? "سطح ثبت‌شده"}</span>
                    {skill.yearsExperience !== null && <span>· {money.format(skill.yearsExperience)} سال تجربه</span>}
                  </div>
                </div>)}
              </div>
            ) : <p className="mt-3 text-sm text-[#819096]">هنوز مهارتی برای نمایش ثبت نشده است.</p>}
          </section>
          <p className="mt-9 rounded-xl bg-[#f7faf9] p-4 text-xs leading-6 text-[#71848a]">این صفحه فقط اطلاعاتی را نمایش می‌دهد که کارجو برای انتشار عمومی انتخاب کرده است. اطلاعات تماس و فایل رزومه در این صفحه منتشر نمی‌شوند.</p>
        </article>
      </section>
    </main>
  );
}
