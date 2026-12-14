import type { Metadata } from "next";
import { Plus_Jakarta_Sans } from "next/font/google";
import "./globals.css";
import { Sidebar } from "@/components/Sidebar";
import { ServerWakeBanner } from "@/components/ServerWakeBanner";

const jakarta = Plus_Jakarta_Sans({
  variable: "--font-jakarta",
  subsets: ["latin"],
  weight: ["400", "500", "600", "700", "800"],
});

export const metadata: Metadata = {
  title: "OncoAgent — Oncology Intelligence Platform",
  description: "AI-powered oncology document analysis, trial matching, and visit prep",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className={`${jakarta.variable} h-full antialiased`}>
      <body className="h-full flex bg-background">
        <Sidebar />
        <main className="flex-1 overflow-y-auto">{children}</main>
        <ServerWakeBanner />
      </body>
    </html>
  );
}
