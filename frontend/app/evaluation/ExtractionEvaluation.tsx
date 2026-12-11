"use client";

import { useState } from "react";
import { api, EvaluationReport, CaseResult } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Loader2, BarChart3, ChevronDown, ChevronUp, CheckCircle2, XCircle } from "lucide-react";

// ── Helpers ────────────────────────────────────────────────────────────────────

function pct(v: number) {
  return `${Math.round(v * 100)}%`;
}

function ScoreBadge({ score }: { score: number }) {
  const color =
    score >= 0.9 ? "bg-green-100 text-green-800" :
    score >= 0.7 ? "bg-yellow-100 text-yellow-800" :
    "bg-red-100 text-red-800";
  return (
    <span className={`inline-block px-2 py-0.5 rounded text-xs font-semibold ${color}`}>
      {pct(score)}
    </span>
  );
}

function MetricCard({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <Card>
      <CardContent className="pt-4 pb-4">
        <p className="text-xs text-slate-500 font-medium mb-1">{label}</p>
        <p className="text-3xl font-bold text-slate-900">{value}</p>
        {sub && <p className="text-xs text-slate-400 mt-0.5">{sub}</p>}
      </CardContent>
    </Card>
  );
}

// ── Case detail row ────────────────────────────────────────────────────────────

function CaseRow({ result }: { result: CaseResult }) {
  const [expanded, setExpanded] = useState(false);

  if (result.error) {
    return (
      <TableRow className="bg-red-50">
        <TableCell className="font-mono text-xs">{result.case_id}</TableCell>
        <TableCell className="text-sm">{result.label}</TableCell>
        <TableCell colSpan={4} className="text-xs text-red-600">{result.error}</TableCell>
      </TableRow>
    );
  }

  return (
    <>
      <TableRow
        className="cursor-pointer hover:bg-slate-50"
        onClick={() => setExpanded(!expanded)}
      >
        <TableCell className="font-mono text-xs text-slate-500">{result.case_id}</TableCell>
        <TableCell className="text-sm font-medium">{result.label}</TableCell>
        <TableCell><ScoreBadge score={result.overall_score} /></TableCell>
        <TableCell><ScoreBadge score={result.completeness} /></TableCell>
        <TableCell>
          <ScoreBadge score={result.field_scores["Biomarkers"] ?? 0} />
        </TableCell>
        <TableCell>
          <button className="text-slate-400 hover:text-slate-600">
            {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
        </TableCell>
      </TableRow>

      {expanded && (
        <TableRow>
          <TableCell colSpan={6} className="bg-slate-50 p-0">
            <div className="p-4 space-y-3">
              {/* Per-field breakdown */}
              <p className="text-xs font-semibold text-slate-600 uppercase tracking-wide">
                Field-Level Scores
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {result.details.map((d) => (
                  <div key={d.field} className="bg-white rounded border border-slate-100 p-2.5">
                    <div className="flex items-center justify-between mb-1">
                      <span className="text-xs font-medium text-slate-600">{d.field}</span>
                      {d.score === 1 ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-green-500" />
                      ) : d.score === 0 ? (
                        <XCircle className="w-3.5 h-3.5 text-red-400" />
                      ) : (
                        <span className="text-xs text-yellow-600 font-semibold">~{pct(d.score)}</span>
                      )}
                    </div>
                    <p className="text-xs text-slate-400 truncate">
                      Expected: <span className="text-slate-600">{String(d.expected ?? "—")}</span>
                    </p>
                    <p className="text-xs text-slate-400 truncate">
                      Got: <span className="text-slate-600">{String(d.predicted ?? "—")}</span>
                    </p>
                  </div>
                ))}
              </div>

              {/* Extraction notes */}
              {result.extraction_notes && (
                <p className="text-xs text-slate-500 italic border-t pt-2">
                  Agent note: {result.extraction_notes}
                </p>
              )}
            </div>
          </TableCell>
        </TableRow>
      )}
    </>
  );
}

// ── Main page ──────────────────────────────────────────────────────────────────

/** Document extraction accuracy: 5 hand-checked documents, scored field by field. */
export function ExtractionEvaluation() {
  const [loading, setLoading] = useState(false);
  const [report, setReport] = useState<EvaluationReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  const runEval = async () => {
    setLoading(true);
    setError(null);
    setReport(null);
    try {
      const result = await api.runEvaluation();
      setReport(result);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Evaluation failed.");
    } finally {
      setLoading(false);
    }
  };

  const agg = report?.aggregate;

  return (
    <div>
      <p className="text-sm text-slate-500 mb-4">
        How accurately OncoAgent reads a pasted clinical document (used by Quick Analysis and Add Patient; EHR imports
        don&apos;t need it). Extraction runs on 5 hand-checked documents and is scored field by field.
      </p>

      {/* Run button */}
      <div className="mb-6">
        <button
          onClick={runEval}
          disabled={loading}
          className="flex items-center gap-2 px-5 py-2.5 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white text-sm font-semibold rounded-lg transition-colors"
        >
          {loading ? (
            <><Loader2 className="w-4 h-4 animate-spin" /> Running evaluation…</>
          ) : (
            <><BarChart3 className="w-4 h-4" /> Run extraction evaluation</>
          )}
        </button>
        {loading && (
          <p className="text-xs text-slate-400 mt-2">
            Running evaluation across all 5 test cases — this takes ~30 seconds…
          </p>
        )}
        {error && (
          <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded p-2 mt-2">{error}</p>
        )}
      </div>

      {/* Aggregate metrics */}
      {agg && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 mb-6">
            <MetricCard label="F1 Score" value={pct(agg.f1_score)} sub="Overall" />
            <MetricCard label="Precision" value={pct(agg.precision)} sub="Accuracy" />
            <MetricCard label="Recall" value={pct(agg.recall)} sub="Completeness" />
            <MetricCard label="Biomarker Acc." value={pct(agg.biomarker_accuracy)} sub="Name + Status" />
            <MetricCard label="Avg Score" value={pct(agg.average_overall_score)} sub="Per case" />
            <MetricCard label="Cases Run" value={String(agg.total_cases)} sub="Test cases" />
          </div>

          {/* Per-field accuracy bar chart */}
          <Card className="mb-6">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-semibold text-slate-700">Per-Field Accuracy</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {Object.entries(agg.per_field_accuracy).map(([field, score]) => (
                <div key={field}>
                  <div className="flex justify-between mb-1">
                    <span className="text-xs text-slate-600">{field}</span>
                    <ScoreBadge score={score} />
                  </div>
                  <Progress value={score * 100} className="h-2" />
                </div>
              ))}
            </CardContent>
          </Card>

          {/* Per-case table */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-semibold text-slate-700">
                Test Case Results
                <span className="ml-2 text-xs text-slate-400 font-normal">
                  Click a row to see field-level breakdown
                </span>
              </CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs w-28">Case ID</TableHead>
                    <TableHead className="text-xs">Label</TableHead>
                    <TableHead className="text-xs w-24">Overall</TableHead>
                    <TableHead className="text-xs w-28">Completeness</TableHead>
                    <TableHead className="text-xs w-28">Biomarkers</TableHead>
                    <TableHead className="w-8" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {report.cases.map((c) => (
                    <CaseRow key={c.case_id} result={c} />
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
