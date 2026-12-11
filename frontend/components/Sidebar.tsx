"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Users, FileSearch, BarChart3, Activity, ScanSearch, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

type NavItem = { href: string; label: string; hint: string; icon: LucideIcon; match: (path: string) => boolean };

// Two directions, named for what they answer:
//   Patients → a patient → Matching Trials   ("which trials fit this patient?")
//   Trial Screening                          ("which patients fit this trial?")
const NAV: { section: string; items: NavItem[] }[] = [
  {
    section: "Workspace",
    items: [
      { href: "/", label: "Patients", hint: "Records and their matching trials", icon: Users,
        match: (p) => p === "/" || p.startsWith("/patients") },
      { href: "/screening", label: "Trial Screening", hint: "Find patients for a trial", icon: ScanSearch,
        match: (p) => p.startsWith("/screening") },
    ],
  },
  {
    section: "Tools",
    items: [
      { href: "/analyze", label: "Quick Analysis", hint: "Try any document, no saving", icon: FileSearch,
        match: (p) => p.startsWith("/analyze") },
      { href: "/evaluation", label: "Evaluation", hint: "Extraction accuracy", icon: BarChart3,
        match: (p) => p.startsWith("/evaluation") },
    ],
  },
];

export function Sidebar() {
  const pathname = usePathname();

  return (
    <aside className="w-60 min-h-screen bg-white border-r border-blue-100/70 flex flex-col shadow-sm shrink-0">
      {/* Logo */}
      <Link href="/" className="block px-5 py-5 border-b border-blue-50">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-blue-600 flex items-center justify-center shadow-md shadow-blue-200">
            <Activity className="w-4 h-4 text-white" />
          </div>
          <span className="font-bold text-[15px] text-slate-800 tracking-tight">OncoAgent</span>
        </div>
        <p className="text-[11px] text-slate-400 mt-1.5 ml-0.5 font-medium">Clinical trial matching</p>
      </Link>

      {/* Nav */}
      <nav className="flex-1 px-3 py-4 space-y-5">
        {NAV.map(({ section, items }) => (
          <div key={section}>
            <p className="px-3 mb-1.5 text-[10px] font-semibold text-slate-400 uppercase tracking-widest">{section}</p>
            <div className="space-y-0.5">
              {items.map(({ href, label, hint, icon: Icon, match }) => {
                const active = match(pathname);
                return (
                  <Link
                    key={href}
                    href={href}
                    className={cn(
                      "flex items-start gap-3 px-3 py-2 rounded-xl transition-all",
                      active ? "bg-blue-600 text-white shadow-md shadow-blue-200" : "text-slate-600 hover:bg-blue-50 hover:text-slate-800"
                    )}
                  >
                    <Icon className={cn("w-4 h-4 shrink-0 mt-0.5", active ? "text-white" : "text-slate-400")} />
                    <span className="min-w-0">
                      <span className="block text-[13px] font-medium leading-5">{label}</span>
                      <span className={cn("block text-[11px] leading-4", active ? "text-blue-100" : "text-slate-400")}>{hint}</span>
                    </span>
                  </Link>
                );
              })}
            </div>
          </div>
        ))}
      </nav>
    </aside>
  );
}
