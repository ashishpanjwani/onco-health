"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Users,
  FileSearch,
  FlaskConical,
  ClipboardList,
  BarChart3,
  Activity,
} from "lucide-react";
import { cn } from "@/lib/utils";

const NAV_ITEMS = [
  { href: "/", label: "Patients", icon: Users },
  { href: "/analyze", label: "Document Analysis", icon: FileSearch },
  { href: "/trials", label: "Trial Matching", icon: FlaskConical },
  { href: "/visit-prep", label: "Visit Prep", icon: ClipboardList },
  { href: "/evaluation", label: "Evaluation", icon: BarChart3 },
];

export function Sidebar() {
  const pathname = usePathname();

  return (
    <aside className="w-60 min-h-screen bg-white border-r border-blue-100/70 flex flex-col shadow-sm">
      {/* Logo */}
      <div className="px-5 py-5 border-b border-blue-50">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-blue-600 flex items-center justify-center shadow-md shadow-blue-200">
            <Activity className="w-4 h-4 text-white" />
          </div>
          <span className="font-bold text-[15px] text-slate-800 tracking-tight">OncoAgent</span>
        </div>
        <p className="text-[11px] text-slate-400 mt-1.5 ml-0.5 font-medium">Oncology Intelligence</p>
      </div>

      {/* Nav */}
      <nav className="flex-1 px-3 py-4 space-y-0.5">
        <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest px-3 mb-3">
          Navigation
        </p>
        {NAV_ITEMS.map(({ href, label, icon: Icon }) => {
          const active = pathname === href || pathname.startsWith("/patients");
          const isPatients = href === "/";
          return (
            <Link
              key={href}
              href={href}
              className={cn(
                "flex items-center gap-3 px-3 py-2.5 rounded-xl text-[13px] font-medium transition-all",
                (isPatients ? active && pathname === "/" || pathname.startsWith("/patients") : pathname === href)
                  ? "bg-blue-600 text-white shadow-md shadow-blue-200"
                  : "text-slate-500 hover:bg-blue-50 hover:text-slate-800"
              )}
            >
              <Icon className={cn("w-4 h-4 shrink-0",
                (isPatients ? pathname === "/" || pathname.startsWith("/patients") : pathname === href)
                  ? "text-white" : "text-slate-400"
              )} />
              {label}
            </Link>
          );
        })}
      </nav>
    </aside>
  );
}
