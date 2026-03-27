"use client";

import { useState, useEffect } from "react";
import { api, ExtractionResult, Sample } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Progress } from "@/components/ui/progress";
import { Loader2, FlaskConical, Dna, Activity, Pill, ShieldCheck } from "lucide-react";

// ── Confidence badge ───────────────────────────────────────────────────────────

function ConfidenceBadge({ score }: { score: number }) {
  const pct = Math.round(score * 100);
  const variant =
    score >= 0.9 ? "default" : score >= 0.7 ? "secondary" : "destructive";
  const color =
    score >= 0.9
      ? "bg-green-100 text-green-800"
      : score >= 0.7
      ? "bg-yellow-100 text-yellow-800"
      : "bg-red-100 text-red-800";
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-medium ${color}`}>
      {pct}% confidence
    </span>
  );
}

// ── Field row ──────────────────────────────────────────────────────────────────

function Field({ label, value }: { label: string; value?: string | number | null }) {
  if (!value && value !== 0) return null;
  return (
    <div className="flex justify-between py-2 border-b border-slate-100 last:border-0">
      <span className="text-sm text-slate-500 font-medium">{label}</span>
      <span className="text-sm text-slate-800 font-semibold">{String(value)}</span>
    </div>
  );
}

// ── Main page ──────────────────────────────────────────────────────────────────

export default function AnalyzePage() {
  const [document, setDocument] = useState("");
  const [samples, setSamples] = useState<Sample[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingSample, setLoadingSample] = useState<string | null>(null);
  const [result, setResult] = useState<ExtractionResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.getSamples().then(setSamples).catch(() => {});
  }, []);

  const loadSample = async (id: string) => {
    setLoadingSample(id);
    try {
      const { text } = await api.getSample(id);
      setDocument(text);
      setResult(null);
      setError(null);
    } catch {
      setError("Failed to load sample.");
    } finally {
      setLoadingSample(null);
    }
  };

  const analyze = async () => {
    if (!document.trim()) return;
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const data = await api.analyze(document);
      if (data.error) setError((data as { message?: string }).message || data.error);
      else setResult(data);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Analysis failed.");
    } finally {
      setLoading(false);
    }
  };

  const confidenceScores = result?.confidence_scores ?? {};

  return (
    <div className="p-6 max-w-7xl mx-auto">
      <h1 className="text-2xl font-bold text-slate-900 mb-1">Document Analysis</h1>
      <p className="text-slate-500 text-sm mb-6">
        Paste a pathology report or clinical note to extract structured oncology data.
      </p>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        {/* ── Left: Input ── */}
        <div className="space-y-4">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm font-semibold text-slate-700">Load Sample Document</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="flex flex-wrap gap-2">
                {samples.map((s) => (
                  <button
                    key={s.id}
                    onClick={() => loadSample(s.id)}
                    disabled={loadingSample === s.id}
                    className="px-3 py-1.5 text-xs rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-medium transition-colors disabled:opacity-50"
                  >
                    {loadingSample === s.id ? "Loading…" : s.label}
                  </button>
                ))}
              </div>
            </CardContent>
          </Card>

          <Card className="flex flex-col">
            <CardHeader className="pb-2">
              <CardTitle className="text-sm font-semibold text-slate-700">Clinical Document</CardTitle>
            </CardHeader>
            <CardContent className="flex-1 flex flex-col gap-3">
              <textarea
                value={document}
                onChange={(e) => setDocument(e.target.value)}
                placeholder="Paste a pathology report, clinical note, or genomic panel result here…"
                className="w-full h-80 text-xs font-mono border border-slate-200 rounded-lg p-3 resize-none focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-700 bg-slate-50"
              />
              <button
                onClick={analyze}
                disabled={loading || !document.trim()}
                className="w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white text-sm font-semibold rounded-lg transition-colors"
              >
                {loading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    Extracting…
                  </>
                ) : (
                  "Extract Oncology Data"
                )}
              </button>
              {error && (
                <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded p-2">
                  {error}
                </p>
              )}
            </CardContent>
          </Card>
        </div>

        {/* ── Right: Results ── */}
        <div>
          {!result && !loading && (
            <div className="h-full flex items-center justify-center text-slate-400 text-sm border-2 border-dashed border-slate-200 rounded-xl p-12">
              Extraction results will appear here
            </div>
          )}

          {loading && (
            <div className="h-full flex flex-col items-center justify-center gap-3 text-slate-500 text-sm">
              <Loader2 className="w-8 h-8 animate-spin text-blue-500" />
              <p>Analyzing document…</p>
            </div>
          )}

          {result && (
            <Tabs defaultValue="diagnosis" className="space-y-4">
              <TabsList className="grid grid-cols-5 w-full">
                <TabsTrigger value="diagnosis" className="text-xs">Diagnosis</TabsTrigger>
                <TabsTrigger value="staging" className="text-xs">Staging</TabsTrigger>
                <TabsTrigger value="biomarkers" className="text-xs">Biomarkers</TabsTrigger>
                <TabsTrigger value="treatment" className="text-xs">Treatment</TabsTrigger>
                <TabsTrigger value="confidence" className="text-xs">Confidence</TabsTrigger>
              </TabsList>

              {/* Diagnosis */}
              <TabsContent value="diagnosis">
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm flex items-center gap-2">
                      <FlaskConical className="w-4 h-4 text-blue-500" /> Diagnosis
                      {confidenceScores.diagnosis && <ConfidenceBadge score={confidenceScores.diagnosis} />}
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    <Field label="Cancer Type" value={result.diagnosis?.primary_cancer_type} />
                    <Field label="Histologic Subtype" value={result.diagnosis?.histologic_subtype} />
                    <Field label="Laterality / Location" value={result.diagnosis?.laterality} />
                    <Field label="Date of Diagnosis" value={result.diagnosis?.date_of_diagnosis} />
                    <Field label="Patient Age" value={result.patient_info?.age} />
                    <Field label="Gender" value={result.patient_info?.gender} />
                    {result.metastatic_sites && result.metastatic_sites.length > 0 && (
                      <div className="py-2">
                        <p className="text-sm text-slate-500 font-medium mb-1.5">Metastatic Sites</p>
                        <div className="flex flex-wrap gap-1.5">
                          {result.metastatic_sites.map((s, i) => (
                            <Badge key={i} variant="secondary">{s}</Badge>
                          ))}
                        </div>
                      </div>
                    )}
                    {result.extraction_notes && (
                      <p className="mt-3 text-xs text-slate-500 italic border-t pt-3">
                        {result.extraction_notes}
                      </p>
                    )}
                  </CardContent>
                </Card>
              </TabsContent>

              {/* Staging */}
              <TabsContent value="staging">
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm flex items-center gap-2">
                      <Activity className="w-4 h-4 text-blue-500" /> TNM Staging
                      {confidenceScores.staging && <ConfidenceBadge score={confidenceScores.staging} />}
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    {result.staging?.overall_stage && (
                      <div className="mb-4 flex items-center gap-3">
                        <span className="text-3xl font-bold text-blue-700">
                          Stage {result.staging.overall_stage}
                        </span>
                        <span className="text-sm text-slate-500">{result.staging.staging_system}</span>
                      </div>
                    )}
                    <Field label="T Stage (Tumor)" value={result.staging?.t_stage} />
                    <Field label="N Stage (Nodes)" value={result.staging?.n_stage} />
                    <Field label="M Stage (Metastasis)" value={result.staging?.m_stage} />
                    <div className="mt-3 pt-3 border-t">
                      <Field label="ECOG Performance Status" value={
                        result.performance_status?.score !== undefined
                          ? `${result.performance_status.scale ?? "ECOG"} ${result.performance_status.score}`
                          : null
                      } />
                    </div>
                  </CardContent>
                </Card>
              </TabsContent>

              {/* Biomarkers */}
              <TabsContent value="biomarkers">
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm flex items-center gap-2">
                      <Dna className="w-4 h-4 text-blue-500" /> Molecular Profile
                      {confidenceScores.biomarkers && <ConfidenceBadge score={confidenceScores.biomarkers} />}
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    {(!result.biomarkers || result.biomarkers.length === 0) ? (
                      <p className="text-sm text-slate-400">No biomarkers extracted</p>
                    ) : (
                      <div className="space-y-2">
                        {result.biomarkers.map((bm, i) => (
                          <div key={i} className="flex items-start justify-between py-2 border-b border-slate-100 last:border-0">
                            <div>
                              <span className="font-semibold text-sm text-slate-800">{bm.name}</span>
                              {bm.variant && <span className="ml-2 text-xs text-slate-500">({bm.variant})</span>}
                              {bm.value && <span className="ml-2 text-xs text-slate-500">[{bm.value}]</span>}
                              {bm.method && <p className="text-xs text-slate-400 mt-0.5">Method: {bm.method}</p>}
                            </div>
                            <Badge className={
                              bm.status.toLowerCase().includes("mutated") || bm.status.toLowerCase().includes("positive") || bm.status.toLowerCase().includes("rearranged") || bm.status.toLowerCase().includes("amplified")
                                ? "bg-orange-100 text-orange-800 hover:bg-orange-100"
                                : bm.status.toLowerCase().includes("wild") || bm.status.toLowerCase().includes("negative")
                                ? "bg-green-100 text-green-800 hover:bg-green-100"
                                : "bg-slate-100 text-slate-700 hover:bg-slate-100"
                            }>
                              {bm.status}
                            </Badge>
                          </div>
                        ))}
                      </div>
                    )}
                  </CardContent>
                </Card>
              </TabsContent>

              {/* Treatment */}
              <TabsContent value="treatment">
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm flex items-center gap-2">
                      <Pill className="w-4 h-4 text-blue-500" /> Treatment History
                      {confidenceScores.treatment_history && <ConfidenceBadge score={confidenceScores.treatment_history} />}
                    </CardTitle>
                  </CardHeader>
                  <CardContent>
                    {(!result.treatment_history || result.treatment_history.length === 0) ? (
                      <p className="text-sm text-slate-400">No prior treatment history</p>
                    ) : (
                      <div className="space-y-3">
                        {result.treatment_history.map((tx, i) => (
                          <div key={i} className="p-3 bg-slate-50 rounded-lg border border-slate-100">
                            <div className="flex items-center justify-between mb-1">
                              <span className="font-semibold text-sm text-slate-800">{tx.agent}</span>
                              <Badge variant="outline" className="text-xs">{tx.line}</Badge>
                            </div>
                            <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
                              <span>Status: <strong>{tx.status}</strong></span>
                              {tx.best_response && <span>Best response: <strong>{tx.best_response}</strong></span>}
                              {tx.start_date && <span>Start: {tx.start_date}</span>}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </CardContent>
                </Card>
              </TabsContent>

              {/* Confidence */}
              <TabsContent value="confidence">
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4 text-blue-500" /> Extraction Confidence
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    {Object.entries(confidenceScores).map(([field, score]) => (
                      <div key={field}>
                        <div className="flex justify-between mb-1">
                          <span className="text-sm capitalize text-slate-600">{field.replace("_", " ")}</span>
                          <ConfidenceBadge score={score} />
                        </div>
                        <Progress value={score * 100} className="h-2" />
                      </div>
                    ))}
                    {Object.keys(confidenceScores).length === 0 && (
                      <p className="text-sm text-slate-400">No confidence scores available</p>
                    )}
                  </CardContent>
                </Card>
              </TabsContent>
            </Tabs>
          )}
        </div>
      </div>
    </div>
  );
}
