"use client";

import { useState } from "react";
import Link from "next/link";
import {
  CheckCircle2, XCircle, HelpCircle, AlertCircle, ChevronDown, ChevronUp, ExternalLink, ClipboardCheck, ClipboardPlus,
  Loader2, Quote, Users,
} from "lucide-react";
import {
  CandidateStatus, CriterionResult, CriterionStatus, MatchPipelineStats, Region, REGION_LABELS, TrialMatch,
} from "@/lib/api";
import { TrackedLink } from "@/components/CandidateStage";

// ── Eligibility badge ──────────────────────────────────────────────────────────

export function EligibilityBadge({ verdict }: { verdict: TrialMatch["eligibility_verdict"] }) {
  const styles = {
    "Likely Eligible": "bg-green-100 text-green-800 border-green-200",
    "Potentially Eligible": "bg-yellow-100 text-yellow-800 border-yellow-200",
    "Likely Ineligible": "bg-red-100 text-red-800 border-red-200",
  };
  const icons = {
    "Likely Eligible": <CheckCircle2 className="w-3.5 h-3.5" />,
    "Potentially Eligible": <AlertCircle className="w-3.5 h-3.5" />,
    "Likely Ineligible": <XCircle className="w-3.5 h-3.5" />,
  };
  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold border ${styles[verdict]}`}>
      {icons[verdict]} {verdict}
    </span>
  );
}

// ── Region picker ──────────────────────────────────────────────────────────────

export function RegionPicker({ value, onChange, disabled }: {
  value: Region; onChange: (r: Region) => void; disabled?: boolean;
}) {
  return (
    <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5">
      {(Object.keys(REGION_LABELS) as Region[]).map((r) => (
        <button
          key={r}
          onClick={() => onChange(r)}
          disabled={disabled}
          className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
            value === r ? "bg-blue-600 text-white" : "text-slate-600 hover:bg-slate-100"
          }`}
        >
          {REGION_LABELS[r]}
        </button>
      ))}
    </div>
  );
}

// ── Shared pieces (used by Matching Trials and Trial Screening alike) ───────────

export function SiteBadges({ us, india }: { us?: number | null; india?: number | null }) {
  return (
    <>
      {!!us && <span className="text-[11px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">US · {us} site{us === 1 ? "" : "s"}</span>}
      {!!india && <span className="text-[11px] px-1.5 py-0.5 rounded bg-orange-50 text-orange-700">India · {india} site{india === 1 ? "" : "s"}</span>}
    </>
  );
}

export function CriteriaCounts({ counts, compact }: { counts: NonNullable<TrialMatch["counts"]>; compact?: boolean }) {
  return (
    <div className="flex items-center gap-3 text-[11px] font-medium">
      <span className="inline-flex items-center gap-1 text-green-700" title="Criteria met">
        <CheckCircle2 className="w-3 h-3" />{counts.satisfied}{!compact && " met"}
      </span>
      <span className="inline-flex items-center gap-1 text-red-600" title="Criteria not met">
        <XCircle className="w-3 h-3" />{counts.violated}{!compact && " not met"}
      </span>
      <span className="inline-flex items-center gap-1 text-amber-600" title="Not enough information in the record">
        <HelpCircle className="w-3 h-3" />{counts.unknown}{!compact && " unknown"}
      </span>
    </div>
  );
}

export function ToConfirm({ items }: { items?: string[] }) {
  if (!items?.length) return null;
  return (
    <div className="rounded-lg bg-amber-50 border border-amber-100 p-3">
      <p className="text-xs font-semibold text-amber-800 mb-1 flex items-center gap-1">
        <ClipboardCheck className="w-3.5 h-3.5" /> To confirm eligibility
      </p>
      <ul className="space-y-0.5">{items.map((t, i) => <li key={i} className="text-xs text-amber-900">☐ {t}</li>)}</ul>
    </div>
  );
}

// ── Pipeline stats line ────────────────────────────────────────────────────────

export function PipelineSummary({ stats }: { stats?: MatchPipelineStats }) {
  if (!stats) return null;
  const tokens = Object.values(stats.usage).reduce((n, u) => n + u.input_tokens + u.output_tokens, 0);
  const parts = [
    `${stats.fetched} trials fetched`,
    `${stats.screened} screened in depth`,
    `${stats.criteria_checked} criteria checked`,
    stats.evidence_verified_rate !== null ? `${Math.round(stats.evidence_verified_rate * 100)}% of evidence quotes verified` : null,
    `${stats.seconds}s`,
    `${(tokens / 1000).toFixed(0)}k tokens`,
  ].filter(Boolean);
  return <p className="text-[11px] text-slate-400">{parts.join(" · ")}</p>;
}

// ── Criterion row ──────────────────────────────────────────────────────────────

const STATUS_STYLE: Record<CriterionStatus, { icon: React.ReactNode; label: string; row: string }> = {
  satisfied: { icon: <CheckCircle2 className="w-3.5 h-3.5 text-green-600" />, label: "Met", row: "" },
  violated: { icon: <XCircle className="w-3.5 h-3.5 text-red-600" />, label: "Not met", row: "bg-red-50/60" },
  unknown: { icon: <HelpCircle className="w-3.5 h-3.5 text-amber-500" />, label: "Unknown: not in the record", row: "" },
};

function CriterionRow({ c }: { c: CriterionResult }) {
  const s = STATUS_STYLE[c.status];
  return (
    <li className={`flex gap-2 px-2 py-1.5 rounded ${s.row}`}>
      <span className="mt-0.5 shrink-0" title={s.label}>{s.icon}</span>
      <div className="min-w-0">
        <p className="text-xs text-slate-700">
          <span className="font-mono text-[10px] text-slate-400 mr-1">{c.id}</span>
          {c.text}
        </p>
        {c.reason && <p className="text-[11px] text-slate-500 mt-0.5">{c.reason}</p>}
        {c.evidence && (
          <p className="text-[11px] text-slate-500 mt-0.5 flex gap-1 italic">
            <Quote className="w-3 h-3 shrink-0 mt-0.5 text-slate-300" />“{c.evidence}”
          </p>
        )}
      </div>
    </li>
  );
}

export function CriteriaList({ title, items }: { title: string; items: CriterionResult[] }) {
  if (items.length === 0) return null;
  return (
    <div>
      <p className="text-[10px] font-semibold text-slate-500 uppercase tracking-wide mb-1">{title}</p>
      <ul className="space-y-0.5">{items.map((c) => <CriterionRow key={c.id} c={c} />)}</ul>
    </div>
  );
}

// ── Legacy (pre per-criterion) breakdown ───────────────────────────────────────

function LegacyCriteria({ match }: { match: TrialMatch }) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <div className="bg-green-50 rounded-lg p-3 border border-green-100">
        <p className="text-xs font-semibold text-green-800 mb-2">Criteria met</p>
        <ul className="space-y-1">
          {match.criteria_met.map((c, i) => <li key={i} className="text-xs text-green-700">• {c}</li>)}
        </ul>
      </div>
      <div className="bg-red-50 rounded-lg p-3 border border-red-100">
        <p className="text-xs font-semibold text-red-800 mb-2">Not met / to verify</p>
        <ul className="space-y-1">
          {match.criteria_unmet.map((c, i) => <li key={i} className="text-xs text-red-700">• {c}</li>)}
        </ul>
      </div>
    </div>
  );
}

// ── Card ───────────────────────────────────────────────────────────────────────

/** One trial for one patient. `showScreenLink` offers the reverse direction: all patients for this trial. */
export function TrialMatchCard({ match, rank, showScreenLink = true, tracked, onTrack }: {
  match: TrialMatch;
  rank: number;
  showScreenLink?: boolean;
  /** Pipeline status if this patient is already a candidate for this trial. */
  tracked?: CandidateStatus;
  /** Add this patient to the trial's candidates (saved patients only). */
  onTrack?: () => Promise<void>;
}) {
  const [expanded, setExpanded] = useState(false);
  const [tracking, setTracking] = useState(false);
  const [trackError, setTrackError] = useState<string | null>(null);
  const track = async () => {
    if (!onTrack) return;
    setTracking(true);
    setTrackError(null);
    try {
      await onTrack();
    } catch (e) {
      setTrackError(e instanceof Error ? e.message.replace(/^API error \d+: /, "") : "Could not add.");
    } finally {
      setTracking(false);
    }
  };
  const scorePct = Math.round(match.match_score * 100);
  const criteria = match.criteria;
  const counts = match.counts;

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 hover:border-blue-200 transition-colors">
      <div className="flex items-start gap-3">
        <div className="flex flex-col items-center min-w-[44px]">
          <span className="text-xl font-bold text-blue-600">#{rank}</span>
          <span className="text-[11px] text-slate-400">{scorePct}%</span>
          <div className="w-10 h-1.5 rounded-full bg-slate-100 mt-1 overflow-hidden">
            <div className="h-full rounded-full bg-blue-500" style={{ width: `${scorePct}%` }} />
          </div>
        </div>

        <div className="flex-1 min-w-0">
          <div className="flex flex-wrap items-center gap-1.5 mb-1">
            <EligibilityBadge verdict={match.eligibility_verdict} />
            <span className="text-[11px] px-1.5 py-0.5 rounded border border-slate-200 text-slate-500">{match.phase}</span>
            <SiteBadges us={match.us_sites} india={match.india_sites} />
          </div>
          <h3 className="text-sm font-semibold text-slate-800 leading-snug">{match.title}</h3>
          <p className="text-[11px] text-slate-400 mt-0.5 flex flex-wrap items-center gap-1">
            {match.url ? (
              <a href={match.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 text-blue-600 hover:underline">
                {match.trial_id} <ExternalLink className="w-3 h-3" />
              </a>
            ) : match.trial_id}
            {match.intervention && <span>· {match.intervention}</span>}
          </p>
          <p className="text-xs text-slate-600 leading-relaxed mt-2">{match.match_rationale}</p>

          {counts && <div className="mt-2"><CriteriaCounts counts={counts} /></div>}
        </div>
      </div>

      {(match.to_confirm?.length ?? 0) > 0 && <div className="mt-3"><ToConfirm items={match.to_confirm} /></div>}

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <button
          onClick={() => setExpanded(!expanded)}
          className="flex items-center gap-1 text-xs text-blue-600 hover:text-blue-700 font-medium"
        >
          {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          {expanded ? "Hide" : "Show"} criterion-by-criterion check
        </button>
        <div className="flex flex-wrap items-center gap-4">
        {tracked ? (
          <TrackedLink status={tracked} />
        ) : onTrack && /^NCT\d{8}$/.test(match.trial_id) && (
          <button onClick={track} disabled={tracking}
            className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 hover:text-blue-700 disabled:opacity-50"
            title="Add to Candidates, to track this patient through referral and enrollment">
            {tracking ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ClipboardPlus className="w-3.5 h-3.5" />} Track as candidate
          </button>
        )}
        {showScreenLink && /^NCT\d{8}$/.test(match.trial_id) && (
          <Link
            href={`/screening?trial=${match.trial_id}`}
            className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-blue-600"
            title="Trial Screening: check every patient on record against this trial"
          >
            <Users className="w-3.5 h-3.5" /> Screen all patients for this trial
          </Link>
        )}
        </div>
      </div>
      {trackError && <p className="mt-2 text-xs text-red-600">{trackError}</p>}

      {expanded && (
        <div className="mt-3 space-y-3">
          {criteria ? (
            <>
              <CriteriaList title="Inclusion criteria" items={criteria.filter((c) => c.type === "inclusion")} />
              <CriteriaList title="Exclusion criteria" items={criteria.filter((c) => c.type === "exclusion")} />
            </>
          ) : (
            <LegacyCriteria match={match} />
          )}
        </div>
      )}
    </div>
  );
}
