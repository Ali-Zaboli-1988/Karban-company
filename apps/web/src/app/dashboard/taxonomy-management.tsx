"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";

const API = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://localhost:4000/api/v1";

type Category = {
  id: string;
  name: string;
  slug: string;
  parentId: string | null;
  sortOrder: number;
  isActive: boolean;
};

type Skill = {
  id: string;
  name: string;
  normalizedName: string;
  categoryId: string | null;
  categoryName: string | null;
  categoryIsActive: boolean | null;
  isActive: boolean;
};

type CategoryDraft = { name: string; slug: string; sortOrder: string; isActive: boolean };
type SkillDraft = { name: string; categoryId: string; isActive: boolean };

async function readResponse<T>(response: Response): Promise<T> {
  const data = await response.json().catch(() => null) as { message?: string | string[] } | T | null;
  if (!response.ok) {
    const rawMessage = data && typeof data === "object" && "message" in data ? data.message : undefined;
    const message = typeof rawMessage === "string"
      ? rawMessage
      : Array.isArray(rawMessage)
        ? rawMessage.join("، ")
        : "درخواست مدیریت دسته‌بندی و مهارت ناموفق بود.";
    throw new Error(message);
  }
  return data as T;
}

export function TaxonomyManagement({ token }: { token: string }) {
  const headers = useMemo(() => ({ Authorization: "Bearer " + token, "Content-Type": "application/json" }), [token]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [categoryDrafts, setCategoryDrafts] = useState<Record<string, CategoryDraft>>({});
  const [skillDrafts, setSkillDrafts] = useState<Record<string, SkillDraft>>({});
  const [categoryForm, setCategoryForm] = useState({ name: "", slug: "", parentId: "", sortOrder: "0" });
  const [skillForm, setSkillForm] = useState({ name: "", categoryId: "" });
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    const [categoryResponse, skillResponse] = await Promise.all([
      fetch(API + "/admin/taxonomy/categories", { headers, cache: "no-store" }),
      fetch(API + "/admin/taxonomy/skills", { headers, cache: "no-store" }),
    ]);
    const [categoryRows, skillRows] = await Promise.all([
      readResponse<Category[]>(categoryResponse),
      readResponse<Skill[]>(skillResponse),
    ]);
    setCategories(categoryRows);
    setSkills(skillRows);
    setCategoryDrafts(Object.fromEntries(categoryRows.map((category) => [category.id, {
      name: category.name,
      slug: category.slug,
      sortOrder: String(category.sortOrder),
      isActive: category.isActive,
    }])));
    setSkillDrafts(Object.fromEntries(skillRows.map((skill) => [skill.id, {
      name: skill.name,
      categoryId: skill.categoryId ?? "",
      isActive: skill.isActive,
    }])));
  }, [headers]);

  useEffect(() => {
    void Promise.resolve()
      .then(load)
      .catch((cause) => setError(cause instanceof Error ? cause.message : "بارگذاری Taxonomy ناموفق بود."))
      .finally(() => setLoading(false));
  }, [load]);

  async function createCategory(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusyId("category:create"); setError(""); setMessage("");
    try {
      await readResponse<Category>(await fetch(API + "/admin/taxonomy/categories", {
        method: "POST", headers, body: JSON.stringify({
          name: categoryForm.name,
          slug: categoryForm.slug,
          parentId: categoryForm.parentId || undefined,
          sortOrder: Number(categoryForm.sortOrder),
        }),
      }));
      setCategoryForm({ name: "", slug: "", parentId: "", sortOrder: "0" });
      setMessage("دسته‌بندی جدید ثبت شد.");
      await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "ساخت دسته‌بندی ناموفق بود."); }
    finally { setBusyId(""); }
  }

  async function saveCategory(id: string) {
    const draft = categoryDrafts[id];
    if (!draft) return;
    setBusyId("category:" + id); setError(""); setMessage("");
    try {
      await readResponse<Category>(await fetch(API + "/admin/taxonomy/categories/" + id, {
        method: "PATCH", headers, body: JSON.stringify({
          name: draft.name,
          slug: draft.slug,
          sortOrder: Number(draft.sortOrder),
          isActive: draft.isActive,
        }),
      }));
      setMessage("تغییرات دسته‌بندی ذخیره شد.");
      await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "ویرایش دسته‌بندی ناموفق بود."); }
    finally { setBusyId(""); }
  }

  async function createSkill(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusyId("skill:create"); setError(""); setMessage("");
    try {
      await readResponse<Skill>(await fetch(API + "/admin/taxonomy/skills", {
        method: "POST", headers, body: JSON.stringify({
          name: skillForm.name,
          categoryId: skillForm.categoryId || undefined,
        }),
      }));
      setSkillForm({ name: "", categoryId: "" });
      setMessage("مهارت جدید ثبت شد.");
      await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "ساخت مهارت ناموفق بود."); }
    finally { setBusyId(""); }
  }

  async function saveSkill(id: string) {
    const draft = skillDrafts[id];
    if (!draft) return;
    setBusyId("skill:" + id); setError(""); setMessage("");
    try {
      await readResponse<Skill>(await fetch(API + "/admin/taxonomy/skills/" + id, {
        method: "PATCH", headers, body: JSON.stringify({
          name: draft.name,
          categoryId: draft.categoryId || null,
          isActive: draft.isActive,
        }),
      }));
      setMessage("تغییرات مهارت ذخیره شد.");
      await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : "ویرایش مهارت ناموفق بود."); }
    finally { setBusyId(""); }
  }

  const activeCategories = categories.filter((category) => category.isActive);

  return <section className="mt-8 rounded-2xl border border-[#e5edeb] bg-white p-6" dir="rtl">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div><h2 className="text-lg font-extrabold">مدیریت دسته‌بندی و مهارت</h2><p className="mt-1 text-xs text-[#647780]">حذف فیزیکی وجود ندارد؛ غیرفعال‌سازی، سوابق آگهی‌ها و پروفایل‌ها را حفظ می‌کند.</p></div>
      <button type="button" onClick={() => { setLoading(true); setError(""); void load().catch((cause) => setError(cause instanceof Error ? cause.message : "بارگذاری ناموفق بود.")).finally(() => setLoading(false)); }} disabled={loading || busyId !== ""} className="btn btn-quiet !px-3 !py-2 !text-xs">به‌روزرسانی</button>
    </div>
    {message && <p role="status" className="mt-4 rounded-xl border border-[#b9e3d4] bg-[#effaf5] p-3 text-sm text-[#176c58]">{message}</p>}
    {error && <p role="alert" className="mt-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>}
    {loading ? <p className="mt-5 text-sm text-[#647780]">در حال دریافت اطلاعات...</p> : <>
      <div className="mt-6 grid gap-6 xl:grid-cols-2">
        <div>
          <h3 className="font-bold">افزودن دسته‌بندی</h3>
          <form onSubmit={(event) => void createCategory(event)} className="mt-3 grid gap-2 rounded-xl bg-[#f7faf9] p-4 sm:grid-cols-2">
            <input required maxLength={100} value={categoryForm.name} onChange={(event) => setCategoryForm((current) => ({ ...current, name: event.target.value }))} placeholder="نام فارسی دسته" className="input" />
            <input required maxLength={120} pattern="[a-z0-9]+(-[a-z0-9]+)*" value={categoryForm.slug} onChange={(event) => setCategoryForm((current) => ({ ...current, slug: event.target.value }))} placeholder="slug مانند technology" dir="ltr" className="input" />
            <select value={categoryForm.parentId} onChange={(event) => setCategoryForm((current) => ({ ...current, parentId: event.target.value }))} className="input">
              <option value="">بدون دسته والد</option>
              {activeCategories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
            </select>
            <input type="number" min={0} max={100000} value={categoryForm.sortOrder} onChange={(event) => setCategoryForm((current) => ({ ...current, sortOrder: event.target.value }))} aria-label="ترتیب نمایش" className="input" />
            <button type="submit" disabled={busyId !== "" || categoryForm.name.trim().length === 0 || categoryForm.slug.trim().length === 0} className="btn btn-primary sm:col-span-2 disabled:opacity-40">ثبت دسته‌بندی</button>
          </form>
          <div className="mt-4 space-y-2">
            {categories.map((category) => {
              const draft = categoryDrafts[category.id];
              if (!draft) return null;
              return <article key={category.id} className="rounded-xl border border-[#e5edeb] p-3">
                <div className="grid gap-2 sm:grid-cols-2">
                  <input value={draft.name} maxLength={100} onChange={(event) => setCategoryDrafts((current) => ({ ...current, [category.id]: { ...draft, name: event.target.value } }))} aria-label="نام دسته‌بندی" className="input" />
                  <input value={draft.slug} maxLength={120} pattern="[a-z0-9]+(-[a-z0-9]+)*" onChange={(event) => setCategoryDrafts((current) => ({ ...current, [category.id]: { ...draft, slug: event.target.value } }))} aria-label="شناسه دسته‌بندی" dir="ltr" className="input" />
                  <input type="number" min={0} max={100000} value={draft.sortOrder} onChange={(event) => setCategoryDrafts((current) => ({ ...current, [category.id]: { ...draft, sortOrder: event.target.value } }))} aria-label="ترتیب نمایش" className="input" />
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.isActive} onChange={(event) => setCategoryDrafts((current) => ({ ...current, [category.id]: { ...draft, isActive: event.target.checked } }))} />فعال</label>
                </div>
                <div className="mt-2 flex items-center justify-between gap-2"><span className="text-xs text-[#819096]">{category.parentId ? "زیردسته" : "دسته اصلی"} · {draft.isActive ? "فعال" : "غیرفعال"}</span><button type="button" disabled={busyId !== ""} onClick={() => void saveCategory(category.id)} className="btn btn-quiet !px-3 !py-2 !text-xs disabled:opacity-40">ذخیره تغییرات</button></div>
              </article>;
            })}
            {categories.length === 0 && <p className="text-sm text-[#819096]">دسته‌بندی ثبت نشده است.</p>}
          </div>
        </div>

        <div>
          <h3 className="font-bold">افزودن مهارت</h3>
          <form onSubmit={(event) => void createSkill(event)} className="mt-3 grid gap-2 rounded-xl bg-[#f7faf9] p-4">
            <input required maxLength={100} value={skillForm.name} onChange={(event) => setSkillForm((current) => ({ ...current, name: event.target.value }))} placeholder="نام مهارت" className="input" />
            <select value={skillForm.categoryId} onChange={(event) => setSkillForm((current) => ({ ...current, categoryId: event.target.value }))} className="input">
              <option value="">بدون دسته‌بندی</option>
              {activeCategories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
            </select>
            <button type="submit" disabled={busyId !== "" || skillForm.name.trim().length === 0} className="btn btn-primary disabled:opacity-40">ثبت مهارت</button>
          </form>
          <div className="mt-4 space-y-2">
            {skills.map((skill) => {
              const draft = skillDrafts[skill.id];
              if (!draft) return null;
              return <article key={skill.id} className="rounded-xl border border-[#e5edeb] p-3">
                <div className="grid gap-2">
                  <input value={draft.name} maxLength={100} onChange={(event) => setSkillDrafts((current) => ({ ...current, [skill.id]: { ...draft, name: event.target.value } }))} aria-label="نام مهارت" className="input" />
                  <select value={draft.categoryId} onChange={(event) => setSkillDrafts((current) => ({ ...current, [skill.id]: { ...draft, categoryId: event.target.value } }))} className="input">
                    <option value="">بدون دسته‌بندی</option>
                    {draft.categoryId && !activeCategories.some((category) => category.id === draft.categoryId) && <option value={draft.categoryId}>{skill.categoryName ?? "دسته‌بندی غیرفعال"} (غیرفعال)</option>}
                    {activeCategories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
                  </select>
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.isActive} onChange={(event) => setSkillDrafts((current) => ({ ...current, [skill.id]: { ...draft, isActive: event.target.checked } }))} />فعال</label>
                </div>
                <div className="mt-2 flex items-center justify-between gap-2"><span className="text-xs text-[#819096]">{skill.categoryName ?? "بدون دسته"}{skill.categoryIsActive === false ? " · دسته غیرفعال" : ""} · {draft.isActive ? "فعال" : "غیرفعال"}</span><button type="button" disabled={busyId !== ""} onClick={() => void saveSkill(skill.id)} className="btn btn-quiet !px-3 !py-2 !text-xs disabled:opacity-40">ذخیره تغییرات</button></div>
              </article>;
            })}
            {skills.length === 0 && <p className="text-sm text-[#819096]">مهارتی ثبت نشده است.</p>}
          </div>
        </div>
      </div>
    </>}
  </section>;
}
