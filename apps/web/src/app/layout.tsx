import type { Metadata } from "next";
import "@fontsource/vazirmatn/400.css";
import "@fontsource/vazirmatn/500.css";
import "@fontsource/vazirmatn/600.css";
import "@fontsource/vazirmatn/700.css";
import "./globals.css";
import { AuthProvider } from "@/lib/auth";
import { PwaRegister } from "./pwa-register";

export const instant = false;

export const metadata: Metadata = {
  title: {
    default: "کاربان | فرصت شغلی متناسب با مهارت تو",
    template: "%s | کاربان",
  },
  description: "در کاربان، مهارت‌هایت را به فرصت‌های شغلی واقعی وصل کن.",
  applicationName: "کاربان",
  openGraph: {
    title: "کاربان | همراه کار",
    description: "کاریابی مهارت‌محور؛ فرصت مناسب، بر اساس توانایی‌های تو.",
    locale: "fa_IR",
    type: "website",
  },
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="fa" dir="rtl">
      <body><AuthProvider>{children}</AuthProvider><PwaRegister /></body>
    </html>
  );
}
