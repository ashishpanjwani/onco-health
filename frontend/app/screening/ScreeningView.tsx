"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Loader2, ScanSearch, ChevronDown, ChevronUp, ExternalLink, Search, Users, FileText, Eye, EyeOff, Bell } from "lucide-react";
import {
  AlertList, api, CandidateStatus, MonitorInfo, Region, ScreeningPatient, ScreeningResult, ScreeningRun,
  SuggestedTrialGroup, TrialPreview,
} from "@/lib/api";
import { TrackedLink } from "@/components/CandidateStage";
import {
  CriteriaCounts, CriteriaList, EligibilityBadge, RegionPicker, SiteBadges, ToConfirm,
} from "@/components/TrialMatchCard";
import { PageHeader } from "@/components/PageHeader";
import { SourceBadge } from "@/components/SourceBadge";
import { candidatesChanged, invalidate, isCached, keys, load, setCached, useCached } from "@/lib/cache";

const CANCER_LABELS = { lung: "Lung", breast: "Breast", colorectal: "Colorectal" } as const;
const REGIONS: Region[] = ["us_india", "us", "india"];
const OPEN_STATUSES = ["Recruiting", "Not Yet Recruiting", "Enrolling By Invitation"];

// Remembered across navigation (module memory), so leaving and coming back restores the same view.
let lastRegion: Region = "us_india";
let lastTrial: string | null = null;

const errorText = (e: unknown, fallback: string) =>
  e instanceof Error ? e.message.replace(/^API error \d+: /, "") : fallback;

// ── A patient, as every list on this page shows them ───────────────────────────

function PatientLine({ p, right }: { p: ScreeningPatient; right?: React.ReactNode }) {
  return (
    <div className="flex items-center gap-3 min-w-0">
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <span className="text-sm font-semibold text-slate-800 truncate">{p.display_name || p.label}</span>
          <SourceBadge source={p.source} />
        </div>
        <p className="text-[11px] text-slate-500 truncate">
          {p.display_name && <>{p.label}{p.brief ? " · " : ""}</>}
          {p.brief?.replace(/ · Stage [^·]+/, "")}
        </p>
      </div>
      {right}
    </div>
  );
}

const recordLink = (id: string) => (
  <Link href={`/patients/${id}`} className="text-[11px] text-blue-600 hover:underline shrink-0">View record</Link>
);

// ── Candidate row (after screening) ────────────────────────────────────────────

function CandidateRow({ r, tracked }: { r: ScreeningResult; tracked?: CandidateStatus }) {
  const [open, setOpen] = useState(false);
  const pct = Math.round((r.match_score ?? 0) * 100);
  return (
    <div className="rounded-xl border border-slate-200 bg-white">
      <button onClick={() => setOpen(!open)} className="w-full flex items-center gap-3 px-4 py-3 text-left">
        <div className="flex-1 min-w-0"><PatientLine p={r} /></div>
        {tracked && <span onClick={(e) => e.stopPropagation()}><TrackedLink status={tracked} /></span>}
        {r.counts && <div className="hidden md:block"><CriteriaCounts counts={r.counts} compact /></div>}
        <span className="text-[11px] text-slate-400 w-9 text-right">{pct}%</span>
        {r.eligibility_verdict && <EligibilityBadge verdict={r.eligibility_verdict} />}
        {open ? <ChevronUp className="w-4 h-4 text-slate-400" /> : <ChevronDown className="w-4 h-4 text-slate-400" />}
      </button>
      {open && (
        <div className="px-4 pb-4 space-y-3 border-t border-slate-100 pt-3">
          {r.counts && <CriteriaCounts counts={r.counts} />}
          {r.match_rationale && <p className="text-xs text-slate-600">{r.match_rationale}</p>}
          <ToConfirm items={r.to_confirm} />
          {r.criteria && (
            <>
              <CriteriaList title="Inclusion criteria" items={r.criteria.filter((c) => c.type === "inclusion")} />
              <CriteriaList title="Exclusion criteria" items={r.criteria.filter((c) => c.type === "exclusion")} />
            </>
          )}
          <Link href={`/patients/${r.patient_id}`} className="inline-block text-xs text-blue-600 hover:underline">
            Open patient record (all their matching trials) →
          </Link>
        </div>
      )}
    </div>
  );
}

// ── Trial details ──────────────────────────────────────────────────────────────

function TrialHeader({ preview, onToggleWatch, watchBusy }: {
  preview: TrialPreview; onToggleWatch: () => void; watchBusy: boolean;
}) {
  const t = preview.trial;
  const [about, setAbout] = useState(false);
  const age = [t.minimum_age, t.maximum_age].every((x) => !x) ? null
    : t.maximum_age ? `${t.minimum_age ?? "any age"} to ${t.maximum_age}` : `${t.minimum_age} and older`;
  const sex = t.sex && t.sex !== "ALL" ? t.sex.toLowerCase() : null;
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <div className="flex flex-wrap items-center gap-1.5 mb-1">
        <a href={t.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 font-mono text-xs text-blue-600 hover:underline">
          {t.trial_id} <ExternalLink className="w-3 h-3" />
        </a>
        <span className="text-[11px] text-slate-400">· {t.phase} · {t.status}</span>
        <SiteBadges us={t.us_sites} india={t.india_sites} />
        {!OPEN_STATUSES.includes(t.status) && !preview.watched ? (
          <span className="ml-auto text-[11px] text-slate-400" title="Only recruiting trials can be watched">Not recruiting</span>
        ) : (
        <button
          onClick={onToggleWatch}
          disabled={watchBusy}
          title={preview.watched
            ? "Stop screening new and updated patients against this trial automatically"
            : "Screen new and updated patients against this trial automatically, and check the trial daily for changes"}
          className={`ml-auto inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold border disabled:opacity-50 ${
            preview.watched ? "bg-blue-50 border-blue-200 text-blue-700 hover:bg-blue-100" : "bg-white border-slate-200 text-slate-600 hover:bg-slate-50"
          }`}
        >
          {watchBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : preview.watched ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
          {preview.watched ? "Watching" : "Watch this trial"}
        </button>
        )}
      </div>
      <h2 className="text-sm font-semibold text-slate-800 leading-snug">{t.title}</h2>
      {preview.watched && (
        <p className="text-[11px] text-blue-700 mt-1">
          New and updated patients are screened against this trial automatically, and the trial is checked daily for changes.
        </p>
      )}
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
        {t.cancer_type && <><dt className="text-slate-400">Conditions</dt><dd className="text-slate-700">{t.cancer_type}</dd></>}
        {t.intervention && <><dt className="text-slate-400">Treatment</dt><dd className="text-slate-700">{t.intervention}</dd></>}
        {(age || sex) && <><dt className="text-slate-400">Who</dt><dd className="text-slate-700">{[age, sex].filter(Boolean).join(", ")}</dd></>}
      </dl>
      <button onClick={() => setAbout(!about)} className="mt-3 flex items-center gap-1 text-xs text-blue-600 hover:text-blue-700 font-medium">
        {about ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        {about ? "Hide" : "Show"} trial summary and eligibility criteria
      </button>
      {about && (
        <div className="mt-2 space-y-3">
          {t.brief_summary && <p className="text-xs text-slate-600 whitespace-pre-line leading-relaxed">{t.brief_summary}</p>}
          {t.eligibility_criteria && (
            <div>
              <p className="text-[10px] font-semibold text-slate-500 uppercase tracking-wide mb-1">Eligibility criteria (ClinicalTrials.gov)</p>
              <pre className="text-[11px] text-slate-600 whitespace-pre-wrap font-sans leading-relaxed max-h-80 overflow-y-auto bg-slate-50 rounded-lg p-3">
                {t.eligibility_criteria}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function NotRelevant({ items }: { items: { display_name: string | null; label: string; skip_reason?: string; error?: string }[] }) {
  const [open, setOpen] = useState(false);
  if (!items.length) return null;
  return (
    <div>
      <button onClick={() => setOpen(!open)} className="text-xs text-slate-500 hover:text-slate-700">
        {open ? "Hide" : "Show"} {items.length} patient{items.length === 1 ? "" : "s"} not screened for this trial
      </button>
      {open && (
        <ul className="mt-2 space-y-1">
          {items.map((r, i) => (
            <li key={i} className="text-xs text-slate-500">{r.display_name || r.label}: {r.skip_reason || r.error}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ── Monitoring: watched trials and updates ─────────────────────────────────────

const ago = (iso: string | null) => {
  if (!iso) return "not yet";
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const h = Math.round(mins / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
};

function Monitoring({ monitor, alerts, onSelect, onMarkRead }: {
  monitor?: MonitorInfo; alerts?: AlertList; onSelect: (id: string) => void; onMarkRead: () => void;
}) {
  const watched = monitor?.watched.filter((w) => w.active) ?? [];
  const items = alerts?.items.slice(0, 8) ?? [];
  if (!watched.length && !items.length) return null;
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-4">
      {watched.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-1 flex items-center gap-1.5">
            <Eye className="w-3.5 h-3.5" /> Watched trials
          </p>
          <ul className="space-y-1">
            {watched.map((w) => (
              <li key={w.trial.trial_id}>
                <button onClick={() => onSelect(w.trial.trial_id)} className="w-full text-left rounded px-1.5 py-1 hover:bg-slate-50">
                  <p className="text-xs text-slate-700 line-clamp-1">{w.trial.title}</p>
                  <p className="text-[10px] text-slate-400">
                    <span className="font-mono">{w.trial.trial_id}</span> · checked {ago(w.last_checked_at)}
                    {w.candidates > 0 && <> · {w.candidates} candidate{w.candidates === 1 ? "" : "s"}{w.new_candidates ? ` (${w.new_candidates} new)` : ""}</>}
                  </p>
                  {w.last_error && <p className="text-[10px] text-red-600 line-clamp-1" title={w.last_error}>Last check failed: {w.last_error}</p>}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {items.length > 0 && (
        <div>
          <div className="flex items-center justify-between mb-1">
            <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide flex items-center gap-1.5">
              <Bell className="w-3.5 h-3.5" /> Updates
              {!!alerts?.unread && <span className="text-[10px] px-1.5 rounded-full bg-blue-600 text-white normal-case">{alerts.unread} new</span>}
            </p>
            {!!alerts?.unread && <button onClick={onMarkRead} className="text-[11px] text-blue-600 hover:underline">Mark all read</button>}
          </div>
          <ul className="space-y-1">
            {items.map((a) => (
              <li key={a.id}>
                <button
                  onClick={() => a.trial_id && onSelect(a.trial_id)}
                  className={`w-full text-left rounded px-1.5 py-1 hover:bg-slate-50 ${a.read ? "" : "bg-blue-50/60"}`}
                >
                  <p className={`text-xs ${a.read ? "text-slate-600" : "text-slate-800 font-medium"}`}>{a.title}</p>
                  {a.detail && <p className="text-[11px] text-slate-500 line-clamp-2">{a.detail}</p>}
                  <p className="text-[10px] text-slate-400">{ago(a.created_at)}</p>
                </button>
              </li>
            ))}
          </ul>
          {items.some((a) => a.kind === "new_candidates") && (
            <Link href="/candidates" className="inline-block mt-1 text-[11px] text-blue-600 hover:underline">Review new candidates →</Link>
          )}
        </div>
      )}
    </div>
  );
}

// ── Page ───────────────────────────────────────────────────────────────────────

/** Trial Screening: one trial against every patient on record (the trial coordinator's direction). */
export function ScreeningView({ initialTrial }: { initialTrial?: string }) {
  const [region, setRegionState] = useState<Region>(lastRegion);
  const setRegion = (r: Region) => { lastRegion = r; setRegionState(r); };
  const [lookup, setLookup] = useState("");
  const [selected, setSelected] = useState<string | null>(initialTrial ?? lastTrial);
  const [running, setRunning] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [watchBusy, setWatchBusy] = useState(false);
  const monitor = useCached<MonitorInfo>(keys.monitor, api.monitorInfo, 60_000).data;
  const alerts = useCached<AlertList>(keys.alerts, api.listAlerts, 60_000).data;

  const suggested = useCached<SuggestedTrialGroup[]>(keys.suggested(region), () => api.suggestedTrials(region), 10 * 60_000);
  const groups = suggested.data;
  const loadingTrials = suggested.loading;
  const { data: pastRuns = [] } = useCached<ScreeningRun[]>(keys.screeningRuns, api.listScreeningRuns);

  // Once one region's list is in, fetch the other two in the background so switching is instant.
  useEffect(() => {
    if (!groups) return;
    for (const r of REGIONS) {
      if (r !== region && !isCached(keys.suggested(r))) load(keys.suggested(r), () => api.suggestedTrials(r)).catch(() => {});
    }
  }, [groups, region]);

  // The chosen trial: its details and who it applies to (free), plus its last screening run if any.
  const previewQ = useCached<TrialPreview>(selected ? keys.preview(selected) : null, () => api.previewTrial(selected!));
  const runQ = useCached<ScreeningRun | null>(
    selected ? keys.run(selected) : null,
    () => api.getScreeningRun(selected!).catch(() => null), // no saved run yet
  );
  const preview = previewQ.data;
  const run = runQ.data ?? null;
  const loadingTrial = previewQ.loading || runQ.loading;
  const error = actionError ?? previewQ.error ?? null;

  // Keep the URL in step, so Back from a patient record (or a reload) returns to this trial.
  useEffect(() => {
    lastTrial = selected;
    if (selected) window.history.replaceState(null, "", `/screening?trial=${selected}`);
  }, [selected]);

  const selectTrial = (raw: string) => {
    const id = raw.trim().toUpperCase();
    if (!/^NCT\d{8}$/.test(id)) {
      setActionError("Enter a ClinicalTrials.gov ID: NCT followed by 8 digits, e.g. NCT04035486.");
      return;
    }
    setActionError(null);
    setNotice(null);
    setSelected(id);
  };

  const toggleWatch = async () => {
    if (!selected || !preview) return;
    setWatchBusy(true);
    setActionError(null);
    try {
      if (preview.watched) {
        await api.unwatchTrial(selected);
        setNotice(null);
      } else {
        await api.watchTrial(selected);
        setNotice(`Watching ${selected}. Its patients are being screened in the background; new candidates appear in Candidates.`);
        // The first automatic screening runs on the server; pick up its results when it's likely done.
        const id = selected;
        for (const ms of [20_000, 60_000, 120_000]) {
          setTimeout(() => { invalidate(keys.run(id)); invalidate(keys.monitor); invalidate(keys.alerts); candidatesChanged(); }, ms);
        }
      }
      setCached<TrialPreview | undefined>(keys.preview(selected), (p) => p && { ...p, watched: !p.watched });
      invalidate(keys.monitor);
    } catch (e: unknown) {
      setActionError(errorText(e, "Could not change monitoring."));
    } finally {
      setWatchBusy(false);
    }
  };

  const markRead = async () => {
    await api.markAlertsRead().catch(() => {});
    invalidate(keys.alerts);
  };

  const screen = async () => {
    if (!selected) return;
    setRunning(true);
    setActionError(null);
    setNotice(null);
    try {
      const result = await api.runScreening(selected);
      setCached(keys.run(selected), result);
      setNotice(
        result.unchanged ? "No new or changed patients since the last screening, so nothing needed checking again."
          : result.flagged ? `${result.flagged} patient${result.flagged === 1 ? "" : "s"} added to Candidates as New.`
          : null
      );
      invalidate(keys.screeningRuns);
      candidatesChanged();
    } catch (e: unknown) {
      setActionError(errorText(e, "Screening failed."));
    } finally {
      setRunning(false);
    }
  };

  const results = run?.results ?? [];
  const checked = results.filter((r) => r.eligibility_verdict);
  const skipped = results.filter((r) => r.skip_reason || r.error);
  const nToCheck = preview?.to_check.length ?? 0;

  return (
    <div className="p-6 max-w-6xl mx-auto">
      <PageHeader
        title="Trial Screening"
        description={<>Find which of your patients may qualify for a trial. Pick a trial to see who it applies to, then screen them: each patient is checked against every eligibility criterion. To go the other way, open a patient and use <span className="font-medium text-slate-600">Matching Trials</span>.</>}
      />

      <div className="grid grid-cols-1 lg:grid-cols-[340px_1fr] gap-6">
        {/* ── Left: choose a trial ── */}
        <div className="space-y-4">
          <Monitoring monitor={monitor} alerts={alerts} onSelect={selectTrial} onMarkRead={markRead} />
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-1">1. Choose a trial</p>
            <p className="text-[11px] text-slate-400 mb-3">Recruiting trials for the cancer types among your patients.</p>
            <div className="mb-3"><RegionPicker value={region} onChange={setRegion} /></div>
            {loadingTrials ? (
              <div className="flex justify-center py-6"><Loader2 className="w-5 h-5 animate-spin text-slate-400" /></div>
            ) : !groups?.length ? (
              <p className="text-xs text-slate-500">
                No patients with lung, breast or colorectal cancer yet. Use Sync from EHR on the Patients page first.
              </p>
            ) : (
              <div className="space-y-4 max-h-[520px] overflow-y-auto pr-1">
                {groups.map((g) => (
                  <div key={g.cancer}>
                    <p className="text-xs font-semibold text-slate-700 mb-1">
                      {CANCER_LABELS[g.cancer]} cancer trials
                      <span className="font-normal text-slate-400"> · {g.patients} of your patients have {CANCER_LABELS[g.cancer].toLowerCase()} cancer</span>
                    </p>
                    <ul className="space-y-1">
                      {g.trials.map((t) => (
                        <li key={t.trial_id}>
                          <button
                            onClick={() => selectTrial(t.trial_id)}
                            className={`w-full text-left rounded-lg px-2 py-1.5 transition-colors ${
                              selected === t.trial_id ? "bg-blue-50 ring-1 ring-blue-200" : "hover:bg-slate-50"
                            }`}
                          >
                            <p className="text-xs text-slate-700 line-clamp-2">{t.title}</p>
                            <div className="flex flex-wrap items-center gap-1 mt-0.5">
                              <span className="font-mono text-[10px] text-slate-400">{t.trial_id}</span>
                              <span className="text-[10px] text-slate-400">· {t.phase}</span>
                              <SiteBadges us={t.us_sites} india={t.india_sites} />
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

          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
            <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide">Or look up any trial</p>
            <div className="flex gap-2">
              <input
                value={lookup}
                onChange={(e) => setLookup(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && selectTrial(lookup)}
                placeholder="NCT number, e.g. NCT04035486"
                className="flex-1 min-w-0 text-sm border border-slate-200 rounded-lg px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-300 font-mono"
              />
              <button
                onClick={() => selectTrial(lookup)}
                disabled={!lookup.trim()}
                className="inline-flex items-center gap-1.5 px-3 py-2 bg-white border border-slate-200 text-slate-700 text-sm font-semibold rounded-lg hover:bg-slate-50 disabled:opacity-50"
              >
                <Search className="w-4 h-4" /> Look up
              </button>
            </div>
          </div>

          {pastRuns.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide mb-2">Recent screenings</p>
              <ul className="space-y-1">
                {pastRuns.slice(0, 6).map((r) => (
                  <li key={r.id}>
                    <button onClick={() => selectTrial(r.trial_id)} className="w-full text-left text-xs hover:bg-slate-50 rounded px-1.5 py-1">
                      <span className="font-mono text-blue-600">{r.trial_id}</span>
                      <span className="text-slate-500"> · {r.stats.verdicts["Likely Eligible"]} likely, {r.stats.verdicts["Potentially Eligible"]} potentially eligible</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        {/* ── Right: the chosen trial and its patients ── */}
        <div className="min-w-0 space-y-4">
          {error && <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg p-3">{error}</p>}
          {notice && !error && <p className="text-sm text-blue-800 bg-blue-50 border border-blue-200 rounded-lg p-3">{notice}</p>}

          {!selected && !error && (
            <div className="flex flex-col items-center justify-center py-24 gap-3 text-center border-2 border-dashed border-slate-200 rounded-xl">
              <ScanSearch className="w-8 h-8 text-slate-300" />
              <p className="text-sm text-slate-500 max-w-sm">
                Choose a trial on the left. You&apos;ll see the trial and which of your patients it applies to before anything is screened.
              </p>
            </div>
          )}

          {loadingTrial && (
            <div className="flex items-center justify-center py-24 text-slate-400"><Loader2 className="w-6 h-6 animate-spin" /></div>
          )}

          {preview && !loadingTrial && (
            <>
              <TrialHeader preview={preview} onToggleWatch={toggleWatch} watchBusy={watchBusy} />

              {running ? (
                <div className="flex flex-col items-center justify-center py-16 gap-3 text-slate-500 text-sm">
                  <Loader2 className="w-8 h-8 animate-spin text-blue-500" />
                  <p>Checking {nToCheck} patient{nToCheck === 1 ? "" : "s"} against every criterion (1–2 min)…</p>
                </div>
              ) : run ? (
                /* ── Results ── */
                <div className="space-y-3">
                  <div className="rounded-xl border border-slate-200 bg-white p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide">Screening results</p>
                      <button onClick={screen} className="text-xs text-blue-600 hover:underline"
                        title="Patients whose record hasn't changed keep their result; only new or updated patients are checked">
                        Check new and updated patients
                      </button>
                    </div>
                    <div className="flex flex-wrap gap-4 mt-2 text-xs">
                      <span className="text-green-700 font-semibold">{run.stats.verdicts["Likely Eligible"]} likely eligible</span>
                      <span className="text-yellow-700 font-semibold">{run.stats.verdicts["Potentially Eligible"]} potentially eligible</span>
                      <span className="text-red-700">{run.stats.verdicts["Likely Ineligible"]} likely ineligible</span>
                      <span className="text-slate-400">{run.stats.skipped} not screened</span>
                    </div>
                    <p className="text-[11px] text-slate-400 mt-2">
                      {run.stats.checked} patients × {run.stats.criteria_per_patient} criteria checked
                      {run.stats.evidence_verified_rate !== null && ` · ${Math.round(run.stats.evidence_verified_rate * 100)}% of evidence quotes verified`}
                      {run.stats.reused ? ` · ${run.stats.newly_checked ?? 0} checked this time, ${run.stats.reused} unchanged` : ""}
                      {` · ${run.stats.trigger === "monitor" ? "screened automatically" : "screened"} ${new Date(run.created_at).toLocaleString()}`}
                    </p>
                  </div>
                  <div className="space-y-2">
                    {checked.map((r) => <CandidateRow key={r.patient_id} r={r} tracked={run.candidates?.[r.patient_id]?.status} />)}
                    {checked.length === 0 && <p className="text-sm text-slate-500">None of your patients fit this trial&apos;s cancer type.</p>}
                  </div>
                  <NotRelevant items={skipped} />
                </div>
              ) : (
                /* ── Before screening: who it applies to ── */
                <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="text-xs font-semibold text-slate-500 uppercase tracking-wide flex items-center gap-1.5">
                        <Users className="w-3.5 h-3.5" /> 2. Patients this trial applies to
                      </p>
                      <p className="text-[11px] text-slate-400 mt-0.5">
                        Matched on cancer type, age and sex. Screening checks each of them against every eligibility criterion;
                        likely and potentially eligible patients are added to Candidates.
                      </p>
                    </div>
                    <button
                      onClick={screen}
                      disabled={nToCheck === 0}
                      className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 text-white text-sm font-semibold rounded-xl hover:bg-blue-700 disabled:opacity-50 shrink-0"
                    >
                      <ScanSearch className="w-4 h-4" /> Screen {nToCheck} patient{nToCheck === 1 ? "" : "s"}
                    </button>
                  </div>
                  {nToCheck === 0 ? (
                    <p className="text-sm text-slate-500">None of your patients fit this trial&apos;s cancer type, age or sex.</p>
                  ) : (
                    <ul className="divide-y divide-slate-100">
                      {preview.to_check.map((p) => (
                        <li key={p.patient_id} className="py-2"><PatientLine p={p} right={recordLink(p.patient_id)} /></li>
                      ))}
                    </ul>
                  )}
                  <NotRelevant items={preview.not_relevant} />
                </div>
              )}
            </>
          )}

          {preview && !loadingTrial && !run && !running && (
            <p className="text-[11px] text-slate-400 flex items-center gap-1">
              <FileText className="w-3 h-3" /> Evidence for every criterion is quoted from each patient&apos;s Source Record.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
