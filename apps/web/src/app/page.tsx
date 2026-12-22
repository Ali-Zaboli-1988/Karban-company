import Link from "next/link";

const categories = [
  { icon: "⌘", name: "فناوری اطلاعات و نرم‌افزار", count: "توسعه، داده، محصول" },
  { icon: "▤", name: "مالی و حسابداری", count: "حسابداری، مالی، حسابرسی" },
  { icon: "✳", name: "فروش و بازاریابی", count: "فروش، محتوا، دیجیتال" },
  { icon: "◇", name: "طراحی و خلاقیت", count: "UI/UX، گرافیک، صنعتی" },
  { icon: "⚙", name: "مهندسی و صنعت", count: "مکانیک، برق، عمران" },
  { icon: "＋", name: "درمان و سلامت", count: "پزشکی، پرستاری، آزمایشگاه" },
  { icon: "▣", name: "اداری و منابع انسانی", count: "منابع انسانی، پشتیبانی" },
  { icon: "↗", name: "لجستیک و عملیات", count: "انبار، حمل‌ونقل، زنجیره تأمین" },
];

export default function Home() {
  return (
    <main>
      <header className="site-header">
        <div className="container flex items-center justify-between">
          <Link href="/" className="brand" aria-label="کاربان، صفحه اصلی">
            <span className="brand-mark">ک</span><span>کاربان</span>
          </Link>
          <nav className="nav-desktop flex items-center gap-8">
            <Link className="nav-link" href="/jobs">فرصت‌های شغلی</Link>
            <a className="nav-link" href="#categories">دسته‌بندی مشاغل</a>
            <a className="nav-link" href="#how">چطور کار می‌کند؟</a>
          </nav>
          <div className="flex items-center gap-2">
            <Link href="/login" className="nav-link hidden sm:block">ورود</Link>
            <Link href="/register" className="btn btn-primary">شروع رایگان</Link>
          </div>
        </div>
      </header>

      <section className="hero">
        <div className="container hero-grid">
          <div>
            <div className="eyebrow"><span>✦</span> کاریابی بر پایه مهارت، نه فقط عنوان شغلی</div>
            <h1>مهارتت را به <span>فرصت درست</span> وصل کن.</h1>
            <p className="hero-copy">
              کاربان کمک می‌کند فرصت‌های شغلی متناسب با توانایی‌هایت را پیدا کنی؛
              و به کارفرما کمک می‌کند به‌جای انبوه رزومه‌های نامرتبط، افراد مناسب‌تری را ببیند.
            </p>
            <form action="/jobs" className="search-panel">
              <span className="text-xl text-[#7f9295] pr-2">⌕</span>
              <input name="q" placeholder="عنوان شغلی، مهارت یا نام شرکت..." aria-label="جستجوی شغل یا مهارت" />
              <span className="search-divider" />
              <input name="city" className="max-w-36" placeholder="همه شهرها" aria-label="شهر" />
              <button className="btn btn-primary" type="submit">جستجوی فرصت‌ها <span>←</span></button>
            </form>
            <p className="hero-note">جستجوی رایگان · فرصت‌های حضوری، دورکاری و ترکیبی · بدون دریافت هزینه از کارجو برای درخواست شغل</p>
          </div>
          <div className="hero-visual" aria-hidden="true">
            <div className="visual-orbit"><div className="visual-core">ک</div></div>
            <div className="float-card float-one"><span className="float-icon">✦</span><span><strong>مهارت‌محور</strong><small>فرصت نزدیک‌تر به توانایی تو</small></span></div>
            <div className="float-card float-two"><span className="float-icon">✓</span><span><strong>شفاف و قابل پیگیری</strong><small>از درخواست تا نتیجه استخدام</small></span></div>
          </div>
        </div>
      </section>

      <section className="section" id="categories">
        <div className="container">
          <div className="section-head">
            <div><h2 className="section-title">از مهارتت شروع کن</h2><p className="section-subtitle">حوزه‌ای را انتخاب کن و مسیر فرصت‌های مرتبط را ببین.</p></div>
            <Link href="/jobs" className="nav-link">مشاهده همه فرصت‌ها ←</Link>
          </div>
          <div className="category-grid">
            {categories.map((category) => (
              <Link href={"/jobs?category=" + encodeURIComponent(category.name)} className="category-card" key={category.name}>
                <span className="category-icon">{category.icon}</span>
                <span><strong>{category.name}</strong><small>{category.count}</small></span>
              </Link>
            ))}
          </div>
        </div>
      </section>

      <section className="section bg-[#f8fbfa]" id="how">
        <div className="container">
          <div className="section-head"><div><h2 className="section-title">کاریابی، با مسیر روشن‌تر</h2><p className="section-subtitle">از معرفی توانایی‌ها تا پیگیری درخواست، همه‌چیز یک‌جا.</p></div></div>
          <div className="steps-grid">
            <article className="step-card"><span className="step-number">۱</span><h3>پروفایل مهارتی بساز</h3><p>مهارت‌ها، تجربه و ترجیحات شغلی‌ات را ثبت کن تا تصویر دقیق‌تری از توانایی‌هایت داشته باشی.</p></article>
            <article className="step-card"><span className="step-number">۲</span><h3>فرصت‌های مرتبط را پیدا کن</h3><p>فرصت‌ها را بر اساس مهارت، شهر، نوع همکاری و شیوه انجام کار جستجو و مقایسه کن.</p></article>
            <article className="step-card"><span className="step-number">۳</span><h3>درخواست بده و پیگیری کن</h3><p>درخواست‌ها و پیام‌های مرتبط را در داشبورد خودت دنبال کن؛ بدون سردرگمی بین کانال‌های مختلف.</p></article>
          </div>
        </div>
      </section>

      <section className="container">
        <div className="trust-band">
          <div><strong className="text-xl">برای استخدام هم مسیر دقیق‌تری بسازید.</strong><p>پروفایل شرکت ایجاد کنید، مهارت‌های موردنیاز را مشخص کنید و متقاضیان را منظم‌تر بررسی کنید.</p></div>
          <Link href="/register?role=employer" className="btn bg-white text-[#123d42]">ثبت‌نام کارفرما <span>←</span></Link>
        </div>
      </section>

      <footer className="site-footer">
        <div className="container flex flex-wrap items-center justify-between gap-4">
          <div className="brand text-base"><span className="brand-mark !h-8 !w-8 !rounded-[10px] !text-base">ک</span><span>کاربان</span></div>
          <span>همراه کار؛ از مهارت تا فرصت.</span>
          <div className="flex items-center gap-4"><Link href="/terms" className="hover:text-[#087e78]">شرایط استفاده</Link><Link href="/privacy" className="hover:text-[#087e78]">حریم خصوصی</Link><Link href="/status" className="hover:text-[#087e78]">وضعیت سامانه</Link><span>© کاربان — نسخه در حال توسعه</span></div>
        </div>
      </footer>
    </main>
  );
}
