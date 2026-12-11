import Link from "next/link";
import { ClipboardCheck } from "lucide-react";
import type { Candidate, CandidateStatus } from "@/lib/api";
import { cn } from "@/lib/utils";

/** The pipeline a flagged patient moves through for one trial, in order. */
export const STAGES: Record<CandidateStatus, { label: string; hint: string; className: string }> = {
  new: { label: "New", hint: "Flagged by screening, not reviewed yet", className: "bg-blue-50 text-blue-700 border-blue-200" },
  reviewing: { label: "Reviewing", hint: "Being checked against the record", className: "bg-indigo-50 text-indigo-700 border-indigo-200" },
  referred: { label: "Referred", hint: "Sent to the trial team", className: "bg-amber-50 text-amber-700 border-amber-200" },
  consented: { label: "Consented", hint: "Patient agreed; trial screening under way", className: "bg-violet-50 text-violet-700 border-violet-200" },
  enrolled: { label: "Enrolled", hint: "On the trial", className: "bg-green-50 text-green-700 border-green-200" },
  screen_failed: { label: "Screen failed", hint: "Didn't pass the trial's own screening", className: "bg-red-50 text-red-700 border-red-200" },
  not_pursued: { label: "Not pursued", hint: "Not taken forward", className: "bg-slate-100 text-slate-600 border-slate-200" },
};

export const OPEN_STAGES: CandidateStatus[] = ["new", "reviewing", "referred", "consented", "enrolled"];
export const CLOSED_STAGES: CandidateStatus[] = ["screen_failed", "not_pursued"];

/** The one forward step from each stage, as a button label. */
export const NEXT_STEP: Partial<Record<CandidateStatus, { to: CandidateStatus; label: string }>> = {
  new: { to: "reviewing", label: "Start review" },
  reviewing: { to: "referred", label: "Mark referred" },
  referred: { to: "consented", label: "Mark consented" },
  consented: { to: "enrolled", label: "Mark enrolled" },
  screen_failed: { to: "reviewing", label: "Reopen" },
  not_pursued: { to: "reviewing", label: "Reopen" },
};

export const ORIGIN_LABELS: Record<Candidate["origin"], string> = {
  screening: "Trial Screening",
  monitor: "Automatic screening",
  patient_match: "Matching Trials",
};

export function StageBadge({ status, className }: { status: CandidateStatus; className?: string }) {
  const s = STAGES[status];
  return (
    <span title={s.hint} className={cn("inline-flex items-center text-[11px] font-medium px-2 py-0.5 rounded-full border whitespace-nowrap", s.className, className)}>
      {s.label}
    </span>
  );
}

/** "Candidate: Referred" with a link to the pipeline; shown wherever a tracked patient–trial pair appears. */
export function TrackedLink({ status }: { status: CandidateStatus }) {
  return (
    <Link href="/candidates" className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-blue-600" title="Open in Candidates">
      <ClipboardCheck className="w-3.5 h-3.5" /> Candidate: <StageBadge status={status} />
    </Link>
  );
}
