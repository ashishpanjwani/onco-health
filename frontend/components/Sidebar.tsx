"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Users, FileSearch, Activity, ScanSearch, ClipboardCheck, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { api, AlertList, CandidateList } from "@/lib/api";
import { keys, useCached } from "@/lib/cache";

type NavItem = { href: string; label: string; hint: string; icon: LucideIcon; match: (path: string) => boolean; badge?: "candidates" | "alerts" };

// Two directions, named for what they answer:
//   Patients → a patient → Matching Trials   ("which trials fit this patient?")
//   Trial Screening                          ("which patients fit this trial?")
//   Candidates                               ("where does each flagged patient stand?")
const NAV: { section: string; items: NavItem[] }[] = [
  {
    section: "Workspace",
    items: [
      { href: "/", label: "Patients", hint: "Records and their matching trials", icon: Users,
        match: (p) => p === "/" || p.startsWith("/patients") },
      { href: "/screening", label: "Trial Screening", hint: "Find and watch patients for a trial", icon: ScanSearch,
        match: (p) => p.startsWith("/screening"), badge: "alerts" },
      { href: "/candidates", label: "Candidates", hint: "Track flagged patients to enrollment", icon: ClipboardCheck,
        match: (p) => p.startsWith("/candidates"), badge: "candidates" },
    ],
  },
  {
    section: "Tools",
    items: [
      { href: "/analyze", label: "Quick Analysis", hint: "Try any document, no saving", icon: FileSearch,
        match: (p) => p.startsWith("/analyze") },
    ],
  },
];

export function Sidebar() {
  const pathname = usePathname();
  // Badges refresh every minute: new candidates waiting for review, and unread monitoring updates.
  const candidates = useCached<CandidateList>(keys.candidates, api.listCandidates, 60_000).data;
  const alerts = useCached<AlertList>(keys.alerts, api.listAlerts, 60_000).data;
  const badges = { candidates: candidates?.counts.new ?? 0, alerts: alerts?.unread ?? 0 };
  const badgeTitles = { candidates: "new candidates to review", alerts: "unread monitoring updates" };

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
              {items.map(({ href, label, hint, icon: Icon, match, badge }) => {
                const active = match(pathname);
                const n = badge ? badges[badge] : 0;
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
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-2 text-[13px] font-medium leading-5">
                        {label}
                        {n > 0 && (
                          <span title={`${n} ${badgeTitles[badge!]}`}
                            className={cn("min-w-5 text-center text-[10px] font-semibold px-1.5 rounded-full", active ? "bg-white text-blue-700" : "bg-blue-600 text-white")}>
                            {n}
                          </span>
                        )}
                      </span>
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
