"use client";

import { useState } from "react";
import { api, ExtractionResult, TrialMatch } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Loader2, ChevronDown, ChevronUp, FlaskConical, CheckCircle2, XCircle, AlertCircle } from "lucide-react";

// ── Eligibility badge ──────────────────────────────────────────────────────────

function EligibilityBadge({ verdict }: { verdict: TrialMatch["eligibility_verdict"] }) {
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
    <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold border ${styles[verdict]}`}>
      {icons[verdict]} {verdict}
    </span>
  );
}

// ── Trial card ─────────────────────────────────────────────────────────────────

function TrialCard({ match, rank }: { match: TrialMatch; rank: number }) {
  const [expanded, setExpanded] = useState(false);
  const scorePct = Math.round(match.match_score * 100);

  return (
    <Card className="border border-slate-200 hover:border-blue-200 transition-colors">
      <CardContent className="p-4">
        <div className="flex items-start justify-between gap-3">
          {/* Rank + score */}
          <div className="flex flex-col items-center min-w-[48px]">
            <span className="text-2xl font-bold text-blue-600">#{rank}</span>
            <span className="text-xs text-slate-400">{scorePct}%</span>
            <div className="w-10 h-1.5 rounded-full bg-slate-100 mt-1 overflow-hidden">
              <div
                className="h-full rounded-full bg-blue-500"
                style={{ width: `${scorePct}%` }}
              />
            </div>
          </div>

          {/* Main content */}
          <div className="flex-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2 mb-1">
              <Badge variant="outline" className="text-xs">{match.phase}</Badge>
              <EligibilityBadge verdict={match.eligibility_verdict} />
            </div>
            <h3 className="text-sm font-semibold text-slate-800 leading-snug mb-1">
              {match.title}
            </h3>
            <p className="text-xs text-slate-500 mb-2">
              <span className="font-medium">Intervention:</span> {match.intervention}
            </p>
            <p className="text-xs text-slate-600 leading-relaxed">{match.match_rationale}</p>
          </div>
        </div>

        {/* Expand/collapse criteria */}
        <button
          onClick={() => setExpanded(!expanded)}
          className="mt-3 flex items-center gap-1 text-xs text-blue-600 hover:text-blue-700 font-medium"
        >
          {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          {expanded ? "Hide" : "Show"} eligibility criteria
        </button>

        {expanded && (
          <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="bg-green-50 rounded-lg p-3 border border-green-100">
              <p className="text-xs font-semibold text-green-800 mb-2 flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" /> Criteria Met
              </p>
              {match.criteria_met.length === 0 ? (
                <p className="text-xs text-green-600">None confirmed</p>
              ) : (
                <ul className="space-y-1">
                  {match.criteria_met.map((c, i) => (
                    <li key={i} className="text-xs text-green-700 flex items-start gap-1.5">
                      <span className="mt-0.5 shrink-0">•</span>{c}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="bg-red-50 rounded-lg p-3 border border-red-100">
              <p className="text-xs font-semibold text-red-800 mb-2 flex items-center gap-1">
                <XCircle className="w-3.5 h-3.5" /> Criteria Not Met / To Verify
              </p>
              {match.criteria_unmet.length === 0 ? (
                <p className="text-xs text-red-600">No blockers identified</p>
              ) : (
                <ul className="space-y-1">
                  {match.criteria_unmet.map((c, i) => (
                    <li key={i} className="text-xs text-red-700 flex items-start gap-1.5">
                      <span className="mt-0.5 shrink-0">•</span>{c}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ── Main page ──────────────────────────────────────────────────────────────────

export default function TrialsPage() {
  const [docText, setDocText] = useState("");
  const [loading, setLoading] = useState(false);
  const [matches, setMatches] = useState<TrialMatch[] | null>(null);
  const [patientProfile, setPatientProfile] = useState<string | null>(null);
  const [totalEvaluated, setTotalEvaluated] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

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
      const result = await api.matchTrials(extraction as ExtractionResult);
      setMatches(result.matches);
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
        Paste a clinical document to extract patient data and match against recruiting trials from ClinicalTrials.gov{totalEvaluated ? ` — ${totalEvaluated} trials evaluated` : ""}.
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
          <p>Extracting data then matching against recruiting trials…</p>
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
          <div className="space-y-4">
            {matches.map((m, i) => (
              <TrialCard key={m.trial_id} match={m} rank={i + 1} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
