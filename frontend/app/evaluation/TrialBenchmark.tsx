"use client";

import { useEffect, useState } from "react";
import { ChevronDown, ChevronUp, ExternalLink, FlaskConical, Loader2 } from "lucide-react";
import {
  api, BenchmarkInfo, BenchmarkPair, BenchmarkResults, BenchmarkSystem, ExpertLabel, TrialMatch,
} from "@/lib/api";
import { EligibilityBadge } from "@/components/TrialMatchCard";
import { keys, load, useCached } from "@/lib/cache";

const pct = (v: number | null | undefined) => (v == null ? "–" : `${Math.round(v * 100)}%`);
const num = (v: number | null | undefined) => (v == null ? "–" : v.toFixed(2));

const SYSTEMS: { key: BenchmarkSystem; label: string; color: string }[] = [
  { key: "oncoagent", label: "OncoAgent", color: "bg-blue-600" },
  { key: "keyword", label: "Keyword search", color: "bg-slate-400" },
  { key: "random", label: "Random order", color: "bg-slate-200" },
];
const LABELS: Record<ExpertLabel, string> = { eligible: "Eligible", excluded: "Excluded", not_relevant: "Not relevant" };
const LABEL_BY_GRADE: Record<number, ExpertLabel> = { 2: "eligible", 1: "excluded", 0: "not_relevant" };
const VERDICTS: TrialMatch["eligibility_verdict"][] = ["Likely Eligible", "Potentially Eligible", "Likely Ineligible"];

function ExpertBadge({ grade }: { grade: number }) {
  const style = { 2: "bg-green-50 text-green-700", 1: "bg-amber-50 text-amber-700", 0: "bg-slate-100 text-slate-500" }[grade];
  return <span className={`text-[11px] px-1.5 py-0.5 rounded font-medium ${style}`}>Expert: {LABELS[LABEL_BY_GRADE[grade]]}</span>;
}

// ── Headline comparisons ───────────────────────────────────────────────────────

function Comparison({ title, explain, values }: { title: string; explain: string; values: Record<BenchmarkSystem, number | null> }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <p className="text-sm font-semibold text-slate-800">{title}</p>
      <p className="text-[11px] text-slate-500 mb-3">{explain}</p>
      <div className="space-y-2">
        {SYSTEMS.map((s) => (
          <div key={s.key} className="flex items-center gap-3">
            <span className={`text-xs w-28 shrink-0 ${s.key === "oncoagent" ? "font-semibold text-slate-800" : "text-slate-500"}`}>{s.label}</span>
            <div className="flex-1 h-2.5 rounded-full bg-slate-100 overflow-hidden">
              <div className={`h-full rounded-full ${s.color}`} style={{ width: `${Math.round((values[s.key] ?? 0) * 100)}%` }} />
            </div>
            <span className="text-xs font-mono w-10 text-right text-slate-700">{num(values[s.key])}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <p className="text-[11px] text-slate-500 font-medium">{label}</p>
      <p className="text-2xl font-bold text-slate-900 mt-0.5">{value}</p>
      <p className="text-[11px] text-slate-400 mt-0.5">{sub}</p>
    </div>
  );
}

// ── Per-patient breakdown ──────────────────────────────────────────────────────

function PatientRow({ t, pairs }: { t: NonNullable<BenchmarkResults["per_topic"]>[number]; pairs: BenchmarkPair[] }) {
  const [open, setOpen] = useState(false);
  const ranked = [...pairs].sort((a, b) =>
    (a.verdict ? VERDICTS.indexOf(a.verdict) : 9) - (b.verdict ? VERDICTS.indexOf(b.verdict) : 9) || (b.score ?? 0) - (a.score ?? 0));
  return (
    <div className="rounded-xl border border-slate-200 bg-white">
      <button onClick={() => setOpen(!open)} className="w-full flex items-start gap-3 px-4 py-3 text-left">
        <span className="font-mono text-[11px] text-slate-400 w-14 shrink-0 mt-0.5">{t.topic_id}</span>
        <p className="flex-1 min-w-0 text-xs text-slate-600 line-clamp-2">{t.text}</p>
        <span className="text-[11px] text-slate-500 shrink-0 w-44 text-right">
          NDCG@5 <span className="font-semibold text-blue-700">{num(t.ndcg.oncoagent)}</span> vs keyword {num(t.ndcg.keyword)}
        </span>
        {open ? <ChevronUp className="w-4 h-4 text-slate-400 shrink-0" /> : <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />}
      </button>
      {open && (
        <div className="border-t border-slate-100 px-4 py-3 space-y-3">
          <p className="text-xs text-slate-600 leading-relaxed">{t.text}</p>
          <p className="text-[10px] font-semibold text-slate-500 uppercase tracking-wide">Trials in OncoAgent&apos;s order</p>
          <ol className="space-y-2">
            {ranked.map((p, i) => (
              <li key={p.trial_id} className="flex gap-3">
                <span className="text-xs font-semibold text-slate-400 w-4 shrink-0">{i + 1}</span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <a href={`https://clinicaltrials.gov/study/${p.trial_id}`} target="_blank" rel="noreferrer"
                       className="inline-flex items-center gap-0.5 font-mono text-[11px] text-blue-600 hover:underline">
                      {p.trial_id} <ExternalLink className="w-3 h-3" />
                    </a>
                    <ExpertBadge grade={p.label} />
                    {p.verdict ? <EligibilityBadge verdict={p.verdict} /> : <span className="text-[11px] text-red-600">Failed: {p.error}</span>}
                  </div>
                  <p className="text-xs text-slate-700 mt-0.5 line-clamp-1">{p.title}</p>
                  {p.rationale && <p className="text-[11px] text-slate-500 mt-0.5">{p.rationale}</p>}
                </div>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}

// ── Main ───────────────────────────────────────────────────────────────────────

export function TrialBenchmark() {
  const { data: info, loading, error } = useCached<BenchmarkInfo>(keys.benchmark, api.benchmarkInfo);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

  const latest = info?.latest ?? null;
  const running = latest?.status === "running";

  // While a run is in progress, refresh every 3 seconds.
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => load(keys.benchmark, api.benchmarkInfo).catch(() => {}), 3000);
    return () => clearInterval(timer);
  }, [running]);

  const start = async () => {
    setStarting(true);
    setStartError(null);
    try {
      await api.startBenchmark();
      await load(keys.benchmark, api.benchmarkInfo);
    } catch (e: unknown) {
      setStartError(e instanceof Error ? e.message.replace(/^API error \d+: /, "") : "Could not start the benchmark.");
    } finally {
      setStarting(false);
    }
  };

  if (loading) return <div className="flex justify-center py-16 text-slate-400"><Loader2 className="w-6 h-6 animate-spin" /></div>;
  if (error || !info) return <p className="text-sm text-red-600">Couldn&apos;t load the benchmark: {error}</p>;

  const d = info.dataset;
  const done = latest?.status === "done" ? latest.results : undefined;
  const s = done?.summary;
  const progress = latest?.progress;

  return (
    <div className="space-y-5">
      {/* What it measures */}
      <div className="rounded-xl border border-slate-200 bg-white p-4">
        <p className="text-sm text-slate-700">
          Does OncoAgent find the trials a patient is actually eligible for? It is tested against{" "}
          <span className="font-semibold">expert judgments</span> from the {d.name.replace(", oncology topics", "")} benchmark
          (NIST): <span className="font-semibold">{d.topics} cancer patients</span> written by clinicians, and{" "}
          <span className="font-semibold">{d.pairs} trials</span> that medical experts judged for them:{" "}
          {d.labels.eligible} eligible, {d.labels.excluded} excluded (right disease, fails the criteria), {d.labels.not_relevant} not relevant.
        </p>
        <p className="text-[11px] text-slate-400 mt-2">
          Neither the patients nor the judgments were written or changed by us. Each patient gets a fixed, seeded sample of{" "}
          {d.sampling.per_topic.eligible} eligible, {d.sampling.per_topic.excluded} excluded and {d.sampling.per_topic.not_relevant} not
          relevant trials. {d.note} Sources:{" "}
          {Object.entries(d.sources).map(([year, src], i) => (
            <span key={year}>{i > 0 && ", "}
              <a href={src.topics} target="_blank" rel="noreferrer" className="text-blue-600 hover:underline">{year} topics</a>,{" "}
              <a href={src.judgments} target="_blank" rel="noreferrer" className="text-blue-600 hover:underline">{year} judgments</a>
            </span>
          ))}.
        </p>
        <div className="flex flex-wrap items-center gap-3 mt-3">
          <button
            onClick={start}
            disabled={starting || running}
            className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 text-white text-sm font-semibold rounded-xl hover:bg-blue-700 disabled:opacity-50"
          >
            {starting || running ? <Loader2 className="w-4 h-4 animate-spin" /> : <FlaskConical className="w-4 h-4" />}
            {running ? "Running…" : latest ? "Run again" : "Run benchmark"}
          </button>
          <span className="text-[11px] text-slate-400">{d.pairs} criterion-by-criterion checks · about $0.50 on Claude Haiku 5.5 · 3–5 min</span>
        </div>
        {startError && <p className="text-xs text-red-600 mt-2">{startError}</p>}
      </div>

      {/* Progress / failure */}
      {running && progress && (
        <div className="rounded-xl border border-blue-100 bg-blue-50/60 p-4">
          <div className="flex justify-between text-xs text-blue-800 mb-1.5">
            <span>{progress.phase}…</span>
            {!!progress.total && <span>{progress.done} / {progress.total}</span>}
          </div>
          <div className="h-2 rounded-full bg-blue-100 overflow-hidden">
            <div className="h-full bg-blue-600 transition-all" style={{ width: `${progress.total ? Math.round(((progress.done ?? 0) / progress.total) * 100) : 3}%` }} />
          </div>
          <p className="text-[11px] text-blue-700/70 mt-1.5">You can leave this page; the run continues on the server.</p>
        </div>
      )}
      {latest?.status === "failed" && <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg p-3">Last run failed: {latest.error}</p>}
      {!latest && <p className="text-sm text-slate-500 text-center py-8">No results yet. Run the benchmark to measure OncoAgent against the expert judgments.</p>}

      {/* Results */}
      {s && done && (
        <>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <Comparison
              title="Ranking quality (NDCG@5)"
              explain="Are the trials experts judged eligible at the top of each patient's list? 1.00 = perfect order. Averaged over patients."
              values={s.ndcg_at_5}
            />
            <Comparison
              title="Eligible trials in the top 5 (P@5)"
              explain="Share of each patient's top 5 that experts judged eligible (at most 0.80 here: 4 eligible trials per patient)."
              values={s.precision_at_5}
            />
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Stat label="Eligible trials kept" value={pct(s.eligible_kept)} sub="expert-eligible trials OncoAgent did not rule out" />
            <Stat label="Ineligible trials ruled out" value={pct(s.ineligible_ruled_out)} sub="excluded / not relevant marked Likely Ineligible" />
            <Stat label="Evidence quotes verified" value={pct(s.evidence_verified_rate)} sub="found word for word in the patient text" />
            <Stat label="Cost and time" value={`$${s.cost_usd.toFixed(2)}`} sub={`${Math.round(s.seconds)}s · ${s.checked} of ${s.pairs} checked · ${s.model}`} />
          </div>

          {done.confusion && (
            <div className="rounded-xl border border-slate-200 bg-white p-4 overflow-x-auto">
              <p className="text-sm font-semibold text-slate-800 mb-0.5">Expert judgment vs OncoAgent&apos;s verdict</p>
              <p className="text-[11px] text-slate-500 mb-3">Each cell counts patient–trial pairs. The diagonal from top-left is where they agree.</p>
              <table className="text-xs w-full">
                <thead>
                  <tr className="text-slate-500">
                    <th className="text-left font-medium py-1.5">Experts said</th>
                    {VERDICTS.map((v) => <th key={v} className="font-medium py-1.5 px-2"><EligibilityBadge verdict={v} /></th>)}
                  </tr>
                </thead>
                <tbody>
                  {(Object.keys(LABELS) as ExpertLabel[]).map((label) => (
                    <tr key={label} className="border-t border-slate-100">
                      <td className="py-2 text-slate-700 font-medium">{LABELS[label]}</td>
                      {VERDICTS.map((v) => (
                        <td key={v} className="py-2 px-2 text-center font-mono text-slate-700">{done.confusion![label][v]}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {done.per_topic && done.pairs && (
            <div className="space-y-2">
              <p className="text-sm font-semibold text-slate-800">By patient</p>
              {done.per_topic.map((t) => (
                <PatientRow key={t.topic_id} t={t} pairs={done.pairs!.filter((p) => p.topic_id === t.topic_id)} />
              ))}
            </div>
          )}

          {s.failed > 0 && (
            <p className="text-[11px] text-amber-700">
              {s.failed} of {s.pairs} checks failed and are left out of the scores{s.errors.length ? `: ${s.errors[0]}` : ""}.
            </p>
          )}
          <p className="text-[11px] text-slate-400">
            Run finished {latest?.finished_at ? new Date(latest.finished_at).toLocaleString() : ""}.
          </p>
        </>
      )}
    </div>
  );
}
