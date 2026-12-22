import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "کاربان | همراه کار",
    short_name: "کاربان",
    description: "کاریابی مهارت‌محور برای کارجویان و کارفرمایان ایرانی",
    lang: "fa-IR",
    dir: "rtl",
    start_url: "/",
    display: "standalone",
    background_color: "#f7faf9",
    theme_color: "#087e78",
    icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" }],
  };
}
