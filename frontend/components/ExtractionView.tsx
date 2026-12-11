"use client";

import { ExtractionResult } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Progress } from "@/components/ui/progress";
import { FlaskConical, Dna, Activity, Pill, ShieldCheck } from "lucide-react";

// ── Confidence badge ───────────────────────────────────────────────────────────

function ConfidenceBadge({ score }: { score: number }) {
  const pct = Math.round(score * 100);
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

// ── Extraction view: the structured data pulled from one document ───────────────

export function ExtractionView({ result }: { result: ExtractionResult }) {
  const confidenceScores = result.confidence_scores ?? {};
  return (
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
  );
}
