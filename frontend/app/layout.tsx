import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";
import { Sidebar } from "@/components/Sidebar";
import { ServerWakeBanner } from "@/components/ServerWakeBanner";

// Bundled (variable font, weights 200–800, SIL OFL: see fonts/OFL.txt) so builds don't depend on reaching Google Fonts.
const jakarta = localFont({
  src: "./fonts/PlusJakartaSans-Variable.ttf",
  variable: "--font-jakarta",
  weight: "200 800",
  display: "swap",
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
