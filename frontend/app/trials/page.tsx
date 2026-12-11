"use client";

import { useState } from "react";
import { api, ExtractionResult, MatchPipelineStats, Region, TrialMatch } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Loader2, FlaskConical } from "lucide-react";
import { PipelineSummary, RegionPicker, TrialMatchCard } from "@/components/TrialMatchCard";

// ── Main page ──────────────────────────────────────────────────────────────────

export default function TrialsPage() {
  const [docText, setDocText] = useState("");
  const [loading, setLoading] = useState(false);
  const [matches, setMatches] = useState<TrialMatch[] | null>(null);
  const [patientProfile, setPatientProfile] = useState<string | null>(null);
  const [totalEvaluated, setTotalEvaluated] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [region, setRegion] = useState<Region>("us_india");
  const [pipeline, setPipeline] = useState<MatchPipelineStats | undefined>(undefined);

  const run = async () => {
    if (!docText.trim()) return;
    setLoading(true);
    setError(null);
    setMatches(null);
    try {
      const extraction = await api.analyze(docText);
      if (extraction.error) {
        const msg = (extraction as { message?: string }).message || extraction.error;
        throw new Error(msg);
      }
      const result = await api.matchTrials(extraction as ExtractionResult, docText, region);
      if (result.error) throw new Error(result.error);
      setMatches(result.matches);
      setPipeline(result.pipeline);
      setPatientProfile(result.patient_profile);
      setTotalEvaluated(result.total_trials_evaluated);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Trial matching failed.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="p-6 max-w-5xl mx-auto">
      <h1 className="text-2xl font-bold text-slate-900 mb-1">Clinical Trial Matching</h1>
      <p className="text-slate-500 text-sm mb-6">
        Paste a clinical document to match it against recruiting trials on ClinicalTrials.gov. Every eligibility criterion is checked against the record, with the supporting quote.
      </p>

      {/* Input */}
      <Card className="mb-6">
        <CardContent className="pt-4 space-y-3">
          <textarea
            value={docText}
            onChange={(e) => setDocText(e.target.value)}
            placeholder="Paste a pathology report or clinical note…"
            className="w-full h-40 text-xs font-mono border border-slate-200 rounded-lg p-3 resize-none focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-700 bg-slate-50"
          />
          <div className="flex items-center gap-2">
            <span className="text-xs text-slate-500">Trial sites in</span>
            <RegionPicker value={region} onChange={setRegion} disabled={loading} />
          </div>
          <button
            onClick={run}
            disabled={loading || !docText.trim()}
            className="flex items-center gap-2 px-5 py-2.5 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white text-sm font-semibold rounded-lg transition-colors"
          >
            {loading ? (
              <><Loader2 className="w-4 h-4 animate-spin" /> Matching…</>
            ) : (
              <><FlaskConical className="w-4 h-4" /> Match Trials</>
            )}
          </button>
          {error && (
            <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded p-2">{error}</p>
          )}
        </CardContent>
      </Card>

      {/* Patient profile summary */}
      {patientProfile && (
        <Card className="mb-6 bg-blue-50 border-blue-200">
          <CardHeader className="pb-2 pt-4 px-4">
            <CardTitle className="text-xs font-semibold text-blue-700 uppercase tracking-wide">
              Extracted Patient Profile
            </CardTitle>
          </CardHeader>
          <CardContent className="px-4 pb-4">
            <pre className="text-xs text-blue-800 whitespace-pre-wrap font-sans leading-relaxed">
              {patientProfile}
            </pre>
          </CardContent>
        </Card>
      )}

      {/* Results */}
      {loading && (
        <div className="flex flex-col items-center justify-center py-16 gap-3 text-slate-500 text-sm">
          <Loader2 className="w-8 h-8 animate-spin text-blue-500" />
          <p>Extracting data, then checking each trial criterion by criterion (~1 min)…</p>
        </div>
      )}

      {matches && (
        <>
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-base font-semibold text-slate-800">
              Top {matches.length} Matches
            </h2>
            <span className="text-xs text-slate-400">
              From {totalEvaluated} trials evaluated
            </span>
          </div>
          <div className="mb-3"><PipelineSummary stats={pipeline} /></div>
          <div className="space-y-4">
            {matches.map((m, i) => (
              <TrialMatchCard key={m.trial_id} match={m} rank={i + 1} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
