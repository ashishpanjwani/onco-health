"use client";

import { useState } from "react";
import Link from "next/link";
import { ChevronDown, ChevronUp, ClipboardCheck, ExternalLink, Loader2 } from "lucide-react";
import { api, Candidate, CandidateList, CandidateStatus } from "@/lib/api";
import { candidatesChanged, keys, setCached, useCached } from "@/lib/cache";
import { PageHeader } from "@/components/PageHeader";
import { SourceBadge } from "@/components/SourceBadge";
import { EligibilityBadge } from "@/components/TrialMatchCard";
import { CLOSED_STAGES, NEXT_STEP, OPEN_STAGES, ORIGIN_LABELS, STAGES, StageBadge } from "@/components/CandidateStage";
import { cn } from "@/lib/utils";

type Filter = CandidateStatus | "open" | "closed";

const errorText = (e: unknown) => (e instanceof Error ? e.message.replace(/^API error \d+: /, "") : "Could not save.");

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

// ── One candidate ──────────────────────────────────────────────────────────────

function CandidateItem({ c, onSaved }: { c: Candidate; onSaved: (c: Candidate) => void }) {
  const [open, setOpen] = useState(false);
  const [closing, setClosing] = useState<CandidateStatus | null>(null);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const next = NEXT_STEP[c.status];
  const isClosed = CLOSED_STAGES.includes(c.status);

  const save = async (status: CandidateStatus) => {
    setSaving(true);
    setError(null);
    try {
      onSaved(await api.updateCandidate(c.id, status, note.trim() || undefined));
      setNote("");
      setClosing(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white">
      <button onClick={() => setOpen(!open)} className="w-full grid grid-cols-1 md:grid-cols-[1fr_1fr_auto] gap-x-4 gap-y-1 items-center px-4 py-3 text-left">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold text-slate-800 truncate">{c.patient.display_name || c.patient.label}</span>
            <SourceBadge source={c.patient.source} />
          </div>
          <p className="text-[11px] text-slate-500 truncate">{c.patient.display_name ? `${c.patient.label} · ` : ""}{c.patient.brief}</p>
        </div>
        <div className="min-w-0">
          <p className="text-xs text-slate-700 truncate">{c.trial.title}</p>
          <p className="text-[11px] text-slate-400"><span className="font-mono">{c.trial_id}</span> · {c.trial.phase}</p>
        </div>
        <div className="flex items-center gap-2 justify-self-start md:justify-self-end">
          <span className="text-[11px] text-slate-400 hidden lg:inline">{when(c.updated_at)}</span>
          <StageBadge status={c.status} />
          {open ? <ChevronUp className="w-4 h-4 text-slate-400" /> : <ChevronDown className="w-4 h-4 text-slate-400" />}
        </div>
      </button>

      {open && (
        <div className="border-t border-slate-100 px-4 py-3 grid grid-cols-1 lg:grid-cols-[1fr_280px] gap-5">
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
              Flagged by {ORIGIN_LABELS[c.origin]}
              {c.verdict && <EligibilityBadge verdict={c.verdict} />}
              {c.match_score !== null && <span>{Math.round(c.match_score * 100)}% match</span>}
            </div>

            {/* Move it along */}
            <div className="space-y-2">
              <textarea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                rows={2}
                placeholder={closing ? "Reason (required), e.g. eGFR below the trial's limit" : "Note (optional), e.g. emailed the site coordinator"}
                className="w-full text-sm border border-slate-200 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-300"
              />
              {closing ? (
                <div className="flex flex-wrap items-center gap-2">
                  <button onClick={() => save(closing)} disabled={saving || !note.trim()}
                    className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-red-600 text-white hover:bg-red-700 disabled:opacity-50">
                    Close as {STAGES[closing].label.toLowerCase()}
                  </button>
                  <button onClick={() => setClosing(null)} className="text-xs text-slate-500 hover:text-slate-700">Cancel</button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  {next && (
                    <button onClick={() => save(next.to)} disabled={saving}
                      className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50">
                      {next.label}
                    </button>
                  )}
                  {note.trim() && (
                    <button onClick={() => save(c.status)} disabled={saving}
                      className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 disabled:opacity-50">
                      Add note
                    </button>
                  )}
                  {!isClosed && c.status !== "enrolled" && (
                    <>
                      {(c.status === "referred" || c.status === "consented") && (
                        <button onClick={() => setClosing("screen_failed")} className="text-xs text-slate-500 hover:text-red-600">Screen failed…</button>
                      )}
                      <button onClick={() => setClosing("not_pursued")} className="text-xs text-slate-500 hover:text-red-600">Not pursuing…</button>
                    </>
                  )}
                  {saving && <Loader2 className="w-4 h-4 animate-spin text-slate-400" />}
                </div>
              )}
              {error && <p className="text-xs text-red-600">{error}</p>}
            </div>

            <div className="flex flex-wrap gap-4 text-xs">
              <Link href={`/patients/${c.patient.patient_id}`} className="text-blue-600 hover:underline">Open patient record</Link>
              <Link href={`/screening?trial=${c.trial_id}`} className="text-blue-600 hover:underline">Open trial in Trial Screening</Link>
              {c.trial.url && (
                <a href={c.trial.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-blue-600 hover:underline">
                  ClinicalTrials.gov <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
          </div>

          {/* History */}
          <div>
            <p className="text-[10px] font-semibold text-slate-500 uppercase tracking-wide mb-2">History</p>
            <ol className="space-y-2 border-l border-slate-200 pl-3">
              {[...c.history].reverse().map((h, i) => (
                <li key={i} className="text-xs">
                  <div className="flex items-center gap-2"><StageBadge status={h.status} /><span className="text-[11px] text-slate-400">{when(h.at)}</span></div>
                  {h.note && <p className="text-slate-600 mt-0.5">{h.note}</p>}
                </li>
              ))}
            </ol>
          </div>
        </div>
      )}
    </div>
  );
}

// ── Page ───────────────────────────────────────────────────────────────────────

/** Candidates: every patient flagged for a trial, and where each one stands. */
export function CandidatesView() {
  const q = useCached<CandidateList>(keys.candidates, api.listCandidates);
  const [filter, setFilter] = useState<Filter>("open");
  const [trial, setTrial] = useState<string>("");

  const items = q.data?.items ?? [];
  const counts = q.data?.counts;
  const trials = [...new Map(items.map((c) => [c.trial_id, c.trial.title])).entries()];

  const shown = items.filter((c) =>
    (!trial || c.trial_id === trial) &&
    (filter === "open" ? !CLOSED_STAGES.includes(c.status)
      : filter === "closed" ? CLOSED_STAGES.includes(c.status)
      : c.status === filter)
  );

  const onSaved = (updated: Candidate) => {
    if (q.data) {
      setCached(keys.candidates, {
        ...q.data,
        items: q.data.items.map((c) => (c.id === updated.id ? updated : c)),
        counts: Object.fromEntries(
          Object.keys(q.data.counts).map((s) => [s, q.data!.items.filter((c) => (c.id === updated.id ? updated : c).status === s).length])
        ) as CandidateList["counts"],
      });
    }
    candidatesChanged();
  };

  const closed = counts ? counts.screen_failed + counts.not_pursued : 0;
  const tab = (f: Filter, label: string, n?: number) => (
    <button key={f} onClick={() => setFilter(f)}
      className={cn("px-3 py-1.5 rounded-lg text-xs font-medium", filter === f ? "bg-blue-600 text-white" : "text-slate-600 hover:bg-slate-100")}>
      {label}{n !== undefined && <span className={filter === f ? "text-blue-100" : "text-slate-400"}> {n}</span>}
    </button>
  );

  return (
    <div className="p-6 max-w-6xl mx-auto">
      <PageHeader
        title="Candidates"
        description="Patients flagged for a trial, and where each one stands. Screening adds likely and potentially eligible patients here as New; move each one along as you review, refer and enroll them."
      />

      {q.loading ? (
        <div className="flex justify-center py-24"><Loader2 className="w-6 h-6 animate-spin text-slate-400" /></div>
      ) : q.error ? (
        <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg p-3">{q.error}</p>
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-24 gap-3 text-center border-2 border-dashed border-slate-200 rounded-xl">
          <ClipboardCheck className="w-8 h-8 text-slate-300" />
          <p className="text-sm text-slate-500 max-w-md">
            No candidates yet. Screen a trial in <Link href="/screening" className="text-blue-600 hover:underline">Trial Screening</Link>, or
            watch it so new patients are screened automatically. You can also track a trial from a patient&apos;s Matching Trials.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Funnel: the numbers a trial site reports */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
            {OPEN_STAGES.map((s) => (
              <button key={s} onClick={() => setFilter(s)}
                className={cn("rounded-xl border bg-white p-3 text-left transition-colors", filter === s ? "border-blue-300 ring-1 ring-blue-200" : "border-slate-200 hover:border-slate-300")}>
                <p className="text-2xl font-bold text-slate-800">{counts?.[s] ?? 0}</p>
                <p className="text-[11px] text-slate-500">{STAGES[s].label}</p>
              </button>
            ))}
            <button onClick={() => setFilter("closed")}
              className={cn("rounded-xl border bg-white p-3 text-left transition-colors", filter === "closed" ? "border-blue-300 ring-1 ring-blue-200" : "border-slate-200 hover:border-slate-300")}>
              <p className="text-2xl font-bold text-slate-400">{closed}</p>
              <p className="text-[11px] text-slate-500">Closed</p>
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1">
              {tab("open", "All open", items.length - closed)}
              {tab("new", "New", counts?.new)}
              {tab("closed", "Closed", closed)}
            </div>
            {trials.length > 1 && (
              <select value={trial} onChange={(e) => setTrial(e.target.value)}
                className="text-xs border border-slate-200 rounded-lg px-2 py-1.5 bg-white max-w-xs">
                <option value="">All trials</option>
                {trials.map(([id, title]) => <option key={id} value={id}>{id} · {title.slice(0, 50)}</option>)}
              </select>
            )}
          </div>

          <div className="space-y-2">
            {shown.map((c) => <CandidateItem key={c.id} c={c} onSaved={onSaved} />)}
            {shown.length === 0 && <p className="text-sm text-slate-500 py-6 text-center">No candidates here.</p>}
          </div>
        </div>
      )}
    </div>
  );
}
