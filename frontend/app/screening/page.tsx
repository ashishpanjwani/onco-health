"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  Loader2, ScanSearch, ChevronDown, ChevronUp, ExternalLink, ClipboardCheck, CheckCircle2, XCircle, HelpCircle, Database,
} from "lucide-react";
import {
  api, Region, ScreeningResult, ScreeningRun, SuggestedTrial, SuggestedTrialGroup,
} from "@/lib/api";
import { CriteriaList, EligibilityBadge, RegionPicker } from "@/components/TrialMatchCard";

const CANCER_LABELS = { lung: "Lung", breast: "Breast", colorectal: "Colorectal" } as const;

function SourceBadge({ source }: { source: ScreeningResult["source"] }) {
  if (source === "fhir") return <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-50 text-blue-700">EHR</span>;
  if (source === "pdf") return <span className="text-[10px] px-1.5 py-0.5 rounded bg-purple-50 text-purple-700">PDF</span>;
  return <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-500">Pasted</span>;
}

function SiteBadges({ t }: { t: Pick<SuggestedTrial, "us_sites" | "india_sites"> }) {
  return (
    <>
      {!!t.us_sites && <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">US · {t.us_sites}</span>}
      {!!t.india_sites && <span className="text-[10px] px-1.5 py-0.5 rounded bg-orange-50 text-orange-700">India · {t.india_sites}</span>}
    </>
  );
}

// ── Candidate row ──────────────────────────────────────────────────────────────

function CandidateRow({ r }: { r: ScreeningResult }) {
  const [open, setOpen] = useState(false);
  const name = r.display_name || r.label;
  const pct = Math.round((r.match_score ?? 0) * 100);
  return (
    <div className="rounded-xl border border-slate-200 bg-white">
      <button onClick={() => setOpen(!open)} className="w-full flex items-center gap-3 px-4 py-3 text-left">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold text-slate-800 truncate">{name}</span>
            <SourceBadge source={r.source} />
          </div>
          {r.display_name && <p className="text-[11px] text-slate-400">{r.label}</p>}
        </div>
        {r.counts && (
          <div className="hidden sm:flex items-center gap-2.5 text-[11px] font-medium">
            <span className="inline-flex items-center gap-0.5 text-green-700"><CheckCircle2 className="w-3 h-3" />{r.counts.satisfied}</span>
            <span className="inline-flex items-center gap-0.5 text-red-600"><XCircle className="w-3 h-3" />{r.counts.violated}</span>
            <span className="inline-flex items-center gap-0.5 text-amber-600"><HelpCircle className="w-3 h-3" />{r.counts.unknown}</span>
          </div>
        )}
        <span className="text-[11px] text-slate-400 w-9 text-right">{pct}%</span>
        {r.eligibility_verdict && <EligibilityBadge verdict={r.eligibility_verdict} />}
        {open ? <ChevronUp className="w-4 h-4 text-slate-400" /> : <ChevronDown className="w-4 h-4 text-slate-400" />}
      </button>
      {open && (
        <div className="px-4 pb-4 space-y-3 border-t border-slate-100 pt-3">
          {r.match_rationale && <p className="text-xs text-slate-600">{r.match_rationale}</p>}
          {(r.to_confirm?.length ?? 0) > 0 && (
            <div className="rounded-lg bg-amber-50 border border-amber-100 p-3">
              <p className="text-xs font-semibold text-amber-800 mb-1 flex items-center gap-1">
                <ClipboardCheck className="w-3.5 h-3.5" /> To confirm eligibility
              </p>
              <ul className="space-y-0.5">{r.to_confirm!.map((t, i) => <li key={i} className="text-xs text-amber-900">☐ {t}</li>)}</ul>
            </div>
          )}
          {r.criteria && (
            <>
              <CriteriaList title="Inclusion criteria" items={r.criteria.filter((c) => c.type === "inclusion")} />
              <CriteriaList title="Exclusion criteria" items={r.criteria.filter((c) => c.type === "exclusion")} />
            </>
          )}
          <Link href={`/patients/${r.patient_id}`} className="inline-block text-xs text-blue-600 hover:underline">
            Open patient record →
          </Link>
        </div>
      )}
    </div>
  );
}

// ── Page ───────────────────────────────────────────────────────────────────────

export default function ScreeningPage() {
  const [region, setRegion] = useState<Region>("us_india");
  const [groups, setGroups] = useState<SuggestedTrialGroup[] | null>(null);
  const [loadingTrials, setLoadingTrials] = useState(true);
  const [pastRuns, setPastRuns] = useState<ScreeningRun[]>([]);
  const [trialId, setTrialId] = useState("");
  const [run, setRun] = useState<ScreeningRun | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showSkipped, setShowSkipped] = useState(false);

  useEffect(() => {
    setLoadingTrials(true);
    api.suggestedTrials(region).then(setGroups).catch(() => setGroups([])).finally(() => setLoadingTrials(false));
  }, [region]);

  useEffect(() => {
    api.listScreeningRuns().then(setPastRuns).catch(() => {});
  }, []);

  const openTrial = async (id: string) => {
    setTrialId(id);
    setError(null);
    setRun(null);
    try {
      setRun(await api.getScreeningRun(id));
    } catch {
      // no saved run yet: the user can start one
    }
  };

  const screen = async () => {
    const id = trialId.trim().toUpperCase();
    if (!id) return;
    setRunning(true);
    setError(null);
    try {
      const result = await api.runScreening(id);
      setRun(result);
      api.listScreeningRuns().then(setPastRuns).catch(() => {});
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message.replace(/^API error \d+: /, "") : "Screening failed.");
    } finally {
      setRunning(false);
    }
  };

  const results = run?.results ?? [];
  const checked = results.filter((r) => r.eligibility_verdict);
  const skipped = results.filter((r) => r.skip_reason || r.error);
  const ranRecently = pastRuns.find((r) => r.trial_id === run?.trial_id);

  return (
    <div className="p-6 max-w-6xl mx-auto">
      <h1 className="text-2xl font-bold text-slate-900 mb-1">Trial Screening</h1>
      <p className="text-slate-500 text-sm mb-6">
        For trial coordinators: pick an open trial and check every patient on record against its eligibility
        criteria, one criterion at a time.
      </p>

      <div className="grid grid-cols-1 lg:grid-cols-[360px_1fr] gap-6">
        {/* Left: trial picker */}
        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
            <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide">Screen a trial</p>
            <div className="flex gap-2">
              <input
                value={trialId}
                onChange={(e) => setTrialId(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && screen()}
                placeholder="NCT number, e.g. NCT04035486"
                className="flex-1 min-w-0 text-sm border border-slate-200 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-300 font-mono"
              />
              <button
                onClick={screen}
                disabled={running || !trialId.trim()}
                className="inline-flex items-center gap-1.5 px-3 py-2 bg-blue-600 text-white text-sm font-semibold rounded-lg hover:bg-blue-700 disabled:opacity-50"
              >
                {running ? <Loader2 className="w-4 h-4 animate-spin" /> : <ScanSearch className="w-4 h-4" />}
                Screen
              </button>
            </div>
            {error && <p className="text-xs text-red-600">{error}</p>}
          </div>

          {pastRuns.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-2">Recent screenings</p>
              <ul className="space-y-1">
                {pastRuns.slice(0, 6).map((r) => (
                  <li key={r.id}>
                    <button onClick={() => openTrial(r.trial_id)} className="w-full text-left text-xs hover:bg-slate-50 rounded px-1.5 py-1">
                      <span className="font-mono text-blue-600">{r.trial_id}</span>
                      <span className="text-slate-500"> · {r.stats.verdicts["Likely Eligible"]} likely, {r.stats.verdicts["Potentially Eligible"]} potential</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center justify-between mb-3 gap-2">
              <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide">Open trials for your patients</p>
            </div>
            <div className="mb-3"><RegionPicker value={region} onChange={setRegion} /></div>
            {loadingTrials ? (
              <div className="flex justify-center py-6"><Loader2 className="w-5 h-5 animate-spin text-slate-400" /></div>
            ) : !groups?.length ? (
              <p className="text-xs text-slate-500">
                No patients with lung, breast or colorectal cancer yet. Sync from the EHR on the Patients page first.
              </p>
            ) : (
              <div className="space-y-4 max-h-[560px] overflow-y-auto pr-1">
                {groups.map((g) => (
                  <div key={g.cancer}>
                    <p className="text-xs font-semibold text-slate-700 mb-1">
                      {CANCER_LABELS[g.cancer]} cancer <span className="font-normal text-slate-400">· {g.patients} patients</span>
                    </p>
                    <ul className="space-y-1">
                      {g.trials.map((t) => (
                        <li key={t.trial_id}>
                          <button
                            onClick={() => openTrial(t.trial_id)}
                            className={`w-full text-left rounded-lg px-2 py-1.5 transition-colors ${
                              trialId === t.trial_id ? "bg-blue-50 ring-1 ring-blue-200" : "hover:bg-slate-50"
                            }`}
                          >
                            <p className="text-xs text-slate-700 line-clamp-2">{t.title}</p>
                            <div className="flex flex-wrap items-center gap-1 mt-0.5">
                              <span className="font-mono text-[10px] text-slate-400">{t.trial_id}</span>
                              <span className="text-[10px] text-slate-400">· {t.phase}</span>
                              <SiteBadges t={t} />
                            </div>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Right: results */}
        <div>
          {running && (
            <div className="flex flex-col items-center justify-center py-24 gap-3 text-slate-500 text-sm">
              <Loader2 className="w-8 h-8 animate-spin text-blue-500" />
              <p>Checking every eligible patient criterion by criterion (1–2 min)…</p>
            </div>
          )}

          {!running && !run && (
            <div className="flex flex-col items-center justify-center py-24 gap-3 text-center">
              <Database className="w-8 h-8 text-slate-300" />
              <p className="text-sm text-slate-500 max-w-sm">
                {trialId
                  ? <>No screening for <span className="font-mono">{trialId}</span> yet. Click <span className="font-semibold">Screen</span> to check all patients.</>
                  : "Pick a trial on the left, or enter an NCT number, to find eligible patients."}
              </p>
            </div>
          )}

          {!running && run && (
            <div className="space-y-4">
              <div className="rounded-xl border border-slate-200 bg-white p-4">
                <div className="flex flex-wrap items-center gap-1.5 mb-1">
                  <a href={`https://clinicaltrials.gov/study/${run.trial_id}`} target="_blank" rel="noreferrer"
                     className="inline-flex items-center gap-0.5 font-mono text-xs text-blue-600 hover:underline">
                    {run.trial_id} <ExternalLink className="w-3 h-3" />
                  </a>
                  <span className="text-[11px] text-slate-400">· {run.trial.phase} · {run.trial.status}</span>
                  <SiteBadges t={run.trial} />
                </div>
                <h2 className="text-sm font-semibold text-slate-800">{run.trial.title}</h2>
                <div className="flex flex-wrap gap-4 mt-3 text-xs">
                  <span className="text-green-700 font-semibold">{run.stats.verdicts["Likely Eligible"]} likely eligible</span>
                  <span className="text-yellow-700 font-semibold">{run.stats.verdicts["Potentially Eligible"]} potentially eligible</span>
                  <span className="text-red-700">{run.stats.verdicts["Likely Ineligible"]} likely ineligible</span>
                  <span className="text-slate-400">{run.stats.skipped} not relevant</span>
                </div>
                <p className="text-[11px] text-slate-400 mt-2">
                  {run.stats.checked} patients × {run.stats.criteria_per_patient} criteria checked
                  {run.stats.evidence_verified_rate !== null && ` · ${Math.round(run.stats.evidence_verified_rate * 100)}% of evidence quotes verified`}
                  {` · ${run.stats.seconds}s · screened ${new Date(run.created_at).toLocaleString()}`}
                </p>
                {ranRecently && (
                  <button onClick={screen} className="mt-2 text-xs text-blue-600 hover:underline">Re-screen with latest records</button>
                )}
              </div>

              <div className="space-y-2">
                {checked.map((r) => <CandidateRow key={r.patient_id} r={r} />)}
                {checked.length === 0 && <p className="text-sm text-slate-500">No patients on record fit this trial&apos;s cancer type.</p>}
              </div>

              {skipped.length > 0 && (
                <div>
                  <button onClick={() => setShowSkipped(!showSkipped)} className="text-xs text-slate-500 hover:text-slate-700">
                    {showSkipped ? "Hide" : "Show"} {skipped.length} patients not screened
                  </button>
                  {showSkipped && (
                    <ul className="mt-2 space-y-1">
                      {skipped.map((r) => (
                        <li key={r.patient_id} className="text-xs text-slate-500">
                          {r.display_name || r.label} — {r.skip_reason || r.error}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
