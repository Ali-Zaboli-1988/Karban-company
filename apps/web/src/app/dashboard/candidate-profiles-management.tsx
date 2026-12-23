"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

const API = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000/api/v1";
type CandidateListItem = {
  userId: string; fullName: string; headline: string | null; city: string | null; province: string | null;
  isPublic: boolean; moderationHiddenAt: string | null; email: string; phone: string | null;
  accountStatus: string; updatedAt: string;
};
type CandidateProfile = CandidateListItem & {
  bio: string | null; experienceYears: number; expectedSalaryMinRial: number | null;
  expectedSalaryMaxRial: number | null; shareResumeWithEmployers: boolean;
  moderationHiddenByUserId: string | null; createdAt: string;
  skills: Array<{ id: string; name: string; proficiency: string; yearsExperience: number | null }>;
};
type SkillOption = { id: string; name: string; categoryId: string | null };
type ProfileForm = {
  fullName: string; headline: string; bio: string; city: string; province: string;
  experienceYears: string; expectedSalaryMinRial: string; expectedSalaryMaxRial: string;
};
const emptyForm: ProfileForm = {
  fullName: "", headline: "", bio: "", city: "", province: "", experienceYears: "0",
  expectedSalaryMinRial: "", expectedSalaryMaxRial: "",
};

export function CandidateProfilesManagement({ token }: { token: string }) {
  const headers = useMemo(() => ({ Authorization: "Bearer " + token, "Content-Type": "application/json" }), [token]);
  const [items, setItems] = useState<CandidateListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<CandidateProfile | null>(null);
  const [form, setForm] = useState<ProfileForm>(emptyForm);
  const [skillCatalog, setSkillCatalog] = useState<SkillOption[]>([]);
  const [skillSearch, setSkillSearch] = useState("");
  const [selectedSkillIds, setSelectedSkillIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    const params = new URLSearchParams({ search: search.trim(), limit: "50", offset: "0" });
    const response = await fetch(API + "/admin/candidates?" + params.toString(), { headers });
    const data = await response.json() as { items?: CandidateListItem[]; total?: number; message?: string };
    if (!response.ok) throw new Error(data.message ?? "دریافت فهرست کارجویان ناموفق بود.");
    setItems(data.items ?? []);
    setTotal(data.total ?? 0);
  }, [headers, search]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void load().catch((cause) => setError(cause instanceof Error ? cause.message : "خطا در دریافت کارجویان."));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [load]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams({ q: skillSearch.trim() });
      void fetch(API + "/skills?" + params.toString())
        .then(async (response) => {
          const data = await response.json() as SkillOption[] | { message?: string };
          if (!response.ok) throw new Error("دریافت فهرست مهارت‌ها ناموفق بود.");
          setSkillCatalog(Array.isArray(data) ? data : []);
        })
        .catch((cause) => setError(cause instanceof Error ? cause.message : "خطا در دریافت مهارت‌ها."));
    }, 200);
    return () => window.clearTimeout(timer);
  }, [skillSearch]);

  async function openProfile(userId: string) {
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(API + "/admin/candidates/" + userId, { headers });
      const data = await response.json() as CandidateProfile & { message?: string };
      if (!response.ok) throw new Error(data.message ?? "دریافت پروفایل ناموفق بود.");
      setSelected(data);
      setSelectedSkillIds(data.skills.map((skill) => skill.id));
      setForm({
        fullName: data.fullName ?? "", headline: data.headline ?? "", bio: data.bio ?? "",
        city: data.city ?? "", province: data.province ?? "", experienceYears: String(data.experienceYears ?? 0),
        expectedSalaryMinRial: data.expectedSalaryMinRial == null ? "" : String(data.expectedSalaryMinRial),
        expectedSalaryMaxRial: data.expectedSalaryMaxRial == null ? "" : String(data.expectedSalaryMaxRial),
      });
    } catch (cause) { setError(cause instanceof Error ? cause.message : "خطا در دریافت پروفایل."); }
    finally { setBusy(false); }
  }

  async function saveProfile(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) return;
    setBusy(true); setError(""); setMessage("");
    const payload = {
      fullName: form.fullName,
      headline: form.headline,
      bio: form.bio,
      city: form.city,
      province: form.province,
      experienceYears: Number(form.experienceYears),
      expectedSalaryMinRial: form.expectedSalaryMinRial.trim() === "" ? null : Number(form.expectedSalaryMinRial),
      expectedSalaryMaxRial: form.expectedSalaryMaxRial.trim() === "" ? null : Number(form.expectedSalaryMaxRial),
      skillIds: selectedSkillIds,
    };
    try {
      const response = await fetch(API + "/admin/candidates/" + selected.userId, { method: "PATCH", headers, body: JSON.stringify(payload) });
      const data = await response.json() as CandidateProfile & { message?: string };
      if (!response.ok) throw new Error(data.message ?? "ذخیره تغییرات پروفایل ناموفق بود.");
      setSelected(data);
      setSelectedSkillIds(data.skills.map((skill) => skill.id));
      setMessage("تغییرات پروفایل و مهارت‌ها ذخیره شد و در گزارش ممیزی ثبت شد.");
      await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "ذخیره پروفایل ناموفق بود."); }
    finally { setBusy(false); }
  }

  const updateField = (key: keyof ProfileForm, value: string) => setForm((current) => ({ ...current, [key]: value }));

  return <section className="mt-8 rounded-2xl border border-[#e5edeb] bg-white p-6">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h2 className="text-lg font-extrabold">مدیریت پروفایل کارجویان</h2><p className="mt-1 text-xs leading-6 text-[#647780]">پروفایل‌ها بدون تأیید ادمین منتشر می‌شوند؛ این بخش فقط برای پشتیبانی و اصلاح اطلاعات است.</p></div>
      <span className="text-xs text-[#819096]">{new Intl.NumberFormat("fa-IR").format(total)} پروفایل</span>
    </div>
    <div className="mt-4 flex flex-wrap gap-2">
      <input value={search} onChange={(event) => setSearch(event.target.value)} maxLength={120} placeholder="جستجو بر اساس نام، ایمیل یا شهر" className="min-w-56 flex-1 rounded-lg border border-[#dfe9e5] bg-white px-3 py-2 text-sm outline-none focus:border-[#087e78]" />
      <button type="button" disabled={busy} onClick={() => void load().catch((cause) => setError(cause instanceof Error ? cause.message : "خطا."))} className="btn btn-quiet !px-4 !py-2">به‌روزرسانی فهرست</button>
    </div>
    {error && <p role="alert" className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</p>}
    {message && <p role="status" className="mt-4 rounded-lg bg-[#effaf5] p-3 text-sm text-[#176c58]">{message}</p>}
    <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
      <div className="max-h-[620px] space-y-2 overflow-auto">
        {items.map((item) => <article key={item.userId} className={`rounded-xl border p-3 ${selected?.userId === item.userId ? "border-[#087e78] bg-[#f1f8f6]" : "border-[#e5edeb] bg-[#f9fbfa]"}`}>
          <div className="font-bold">{item.fullName}</div>
          <div className="mt-1 text-xs text-[#647780]" dir="ltr">{item.email}</div>
          <div className="mt-1 text-xs text-[#647780]">{[item.city, item.province].filter(Boolean).join("، ") || "مکان ثبت نشده"} · {item.accountStatus === "active" ? "حساب فعال" : item.accountStatus}</div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            <span className={`text-xs ${item.moderationHiddenAt ? "text-amber-700" : item.isPublic ? "text-emerald-700" : "text-[#647780]"}`}>{item.moderationHiddenAt ? "مخفی‌شده توسط نظارت" : item.isPublic ? "پروفایل عمومی" : "پروفایل خصوصی"}</span>
            <button type="button" disabled={busy} onClick={() => void openProfile(item.userId)} className="text-xs font-bold text-[#087e78]">مشاهده و ویرایش</button>
          </div>
        </article>)}
        {items.length === 0 && <p className="rounded-xl bg-[#f7faf9] p-4 text-sm text-[#819096]">پروفایلی با این مشخصات پیدا نشد.</p>}
      </div>
      <div className="rounded-xl border border-[#e5edeb] bg-[#f9fbfa] p-4">
        {!selected ? <p className="text-sm leading-7 text-[#819096]">برای مشاهده و ویرایش، یک پروفایل را از فهرست انتخاب کنید.</p> : <>
          <div className="flex flex-wrap items-start justify-between gap-2"><div><h3 className="font-extrabold">ویرایش پروفایل</h3><p className="mt-1 text-xs text-[#647780]" dir="ltr">{selected.email}{selected.phone ? " · " + selected.phone : ""}</p></div><span className="text-xs text-[#647780]">{selected.moderationHiddenAt ? "محدودیت نظارتی فعال" : selected.isPublic ? "عمومی" : "خصوصی"}</span></div>
          {selected.moderationHiddenAt && <p className="mt-3 rounded-lg bg-amber-50 p-3 text-xs leading-6 text-amber-800">این پروفایل با اقدام نظارتی مخفی شده است. ویرایش اطلاعات، محدودیت انتشار آن را تغییر نمی‌دهد.</p>}
          <form onSubmit={saveProfile} className="mt-4 space-y-3">
            <label className="block text-xs font-semibold text-[#526970]">نام و نام خانوادگی<input required minLength={2} maxLength={120} value={form.fullName} onChange={(event) => updateField("fullName", event.target.value)} className="mt-1 w-full rounded-lg border border-[#dfe9e5] bg-white px-3 py-2 text-sm" /></label>
            <label className="block text-xs font-semibold text-[#526970]">عنوان شغلی<input maxLength={180} value={form.headline} onChange={(event) => updateField("headline", event.target.value)} className="mt-1 w-full rounded-lg border border-[#dfe9e5] bg-white px-3 py-2 text-sm" /></label>
            <label className="block text-xs font-semibold text-[#526970]">درباره کارجو<textarea rows={4} maxLength={5000} value={form.bio} onChange={(event) => updateField("bio", event.target.value)} className="mt-1 w-full rounded-lg border border-[#dfe9e5] bg-white px-3 py-2 text-sm" /></label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-xs font-semibold text-[#526970]">شهر<input maxLength={80} value={form.city} onChange={(event) => updateField("city", event.target.value)} className="mt-1 w-full rounded-lg border border-[#dfe9e5] bg-white px-3 py-2 text-sm" /></label>
              <label className="block text-xs font-semibold text-[#526970]">استان<input maxLength={80} value={form.province} onChange={(event) => updateField("province", event.target.value)} className="mt-1 w-full rounded-lg border border-[#dfe9e5] bg-white px-3 py-2 text-sm" /></label>
              <label className="block text-xs font-semibold text-[#526970]">سابقه (سال)<input type="number" min={0} max={60} step={1} value={form.experienceYears} onChange={(event) => updateField("experienceYears", event.target.value)} className="mt-1 w-full rounded-lg border border-[#dfe9e5] bg-white px-3 py-2 text-sm" /></label>
              <label className="block text-xs font-semibold text-[#526970]">حداقل حقوق مورد انتظار (ریال)<input type="number" min={0} step={1} value={form.expectedSalaryMinRial} onChange={(event) => updateField("expectedSalaryMinRial", event.target.value)} className="mt-1 w-full rounded-lg border border-[#dfe9e5] bg-white px-3 py-2 text-sm" /></label>
              <label className="block text-xs font-semibold text-[#526970] sm:col-span-2">حداکثر حقوق مورد انتظار (ریال)<input type="number" min={0} step={1} value={form.expectedSalaryMaxRial} onChange={(event) => updateField("expectedSalaryMaxRial", event.target.value)} className="mt-1 w-full rounded-lg border border-[#dfe9e5] bg-white px-3 py-2 text-sm" /></label>
            </div>
            <div className="rounded-lg border border-[#e5edeb] bg-white p-3">
              <div className="text-xs font-bold">مدیریت مهارت‌ها</div>
              <p className="mt-1 text-[11px] leading-5 text-[#819096]">مهارت‌های ثبت‌شده را نگه دارید یا حذف کنید و برای افزودن موارد جدید، فهرست مهارت‌های فعال را جستجو کنید.</p>
              <input value={skillSearch} onChange={(event) => setSkillSearch(event.target.value)} maxLength={100} placeholder="جستجوی مهارت برای افزودن" className="mt-3 w-full rounded-lg border border-[#dfe9e5] bg-white px-3 py-2 text-sm" />
              <div className="mt-2 max-h-48 space-y-1 overflow-auto">
                {selected.skills.map((skill) => <label key={skill.id} className="flex items-center gap-2 rounded-md px-2 py-2 text-xs text-[#526970]"><input type="checkbox" checked={selectedSkillIds.includes(skill.id)} onChange={(event) => setSelectedSkillIds((current) => event.target.checked ? [...current, skill.id] : current.filter((id) => id !== skill.id))} />{skill.name}</label>)}
                {skillCatalog.filter((skill) => !selected.skills.some((current) => current.id === skill.id)).map((skill) => <label key={skill.id} className="flex items-center gap-2 rounded-md px-2 py-2 text-xs text-[#526970] hover:bg-[#f5f8f7]"><input type="checkbox" checked={selectedSkillIds.includes(skill.id)} onChange={(event) => setSelectedSkillIds((current) => event.target.checked ? [...current, skill.id] : current.filter((id) => id !== skill.id))} />{skill.name}</label>)}
                {skillCatalog.length === 0 && <p className="px-2 py-2 text-xs text-[#819096]">مهارت فعالی با این عبارت پیدا نشد.</p>}
              </div>
              <p className="mt-2 text-[11px] text-[#819096]">{new Intl.NumberFormat("fa-IR").format(selectedSkillIds.length)} مهارت انتخاب شده · حداکثر ۴۰ مهارت</p>
            </div>
            <div className="flex flex-wrap gap-2"><button type="submit" disabled={busy || selectedSkillIds.length > 40 || form.fullName.trim().length < 2 || !Number.isInteger(Number(form.experienceYears)) || Number(form.experienceYears) < 0 || Number(form.experienceYears) > 60} className="btn btn-primary disabled:opacity-50">{busy ? "در حال ذخیره..." : "ذخیره تغییرات"}</button><button type="button" disabled={busy} onClick={() => { setSelected(null); setForm(emptyForm); setSelectedSkillIds([]); setSkillSearch(""); }} className="btn btn-quiet">بستن</button></div>
          </form>
        </>}
      </div>
    </div>
  </section>;
}
