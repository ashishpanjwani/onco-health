"use client";

import { useState, useEffect } from "react";
import { useParams, useRouter } from "next/navigation";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { api, PatientRecord, TrialMatch } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Loader2, ArrowLeft, Trash2, FlaskConical, ClipboardList, CheckCircle, XCircle, MinusCircle } from "lucide-react";

// ── Eligibility badge ──────────────────────────────────────────────────────────

function EligibilityBadge({ verdict }: { verdict: TrialMatch["eligibility_verdict"] }) {
  const styles = {
    "Likely Eligible": "bg-green-100 text-green-700",
    "Potentially Eligible": "bg-yellow-100 text-yellow-700",
    "Likely Ineligible": "bg-red-100 text-red-700",
  };
  const icons = {
    "Likely Eligible": <CheckCircle className="w-3.5 h-3.5" />,
    "Potentially Eligible": <MinusCircle className="w-3.5 h-3.5" />,
    "Likely Ineligible": <XCircle className="w-3.5 h-3.5" />,
  };
  return (
    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium ${styles[verdict]}`}>
      {icons[verdict]} {verdict}
    </span>
  );
}

// ── Field row ──────────────────────────────────────────────────────────────────

function Field({ label, value }: { label: string; value?: string | number | null }) {
  if (!value && value !== 0) return null;
  return (
    <div className="flex justify-between py-2 border-b border-slate-100 last:border-0">
      <span className="text-xs text-slate-500 font-medium">{label}</span>
      <span className="text-xs text-slate-800 font-semibold text-right max-w-[60%]">{String(value)}</span>
    </div>
  );
}

// ── Main page ──────────────────────────────────────────────────────────────────

export default function PatientPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [patient, setPatient] = useState<PatientRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [runningTrials, setRunningTrials] = useState(false);
  const [runningPrep, setRunningPrep] = useState(false);
  const [trialsError, setTrialsError] = useState<string | null>(null);
  const [prepError, setPrepError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    api.getPatient(id)
      .then(setPatient)
      .catch(() => setError("Patient not found."))
      .finally(() => setLoading(false));
  }, [id]);

  const runTrials = async () => {
    setRunningTrials(true);
    setTrialsError(null);
    try {
      const result = await api.runTrialsForPatient(id);
      setPatient((prev) => prev ? { ...prev, trial_matches: result, has_trial_matches: true } : prev);
    } catch (e: unknown) {
      setTrialsError(e instanceof Error ? e.message : "Trial matching failed.");
    } finally {
      setRunningTrials(false);
    }
  };

  const runPrep = async () => {
    setRunningPrep(true);
    setPrepError(null);
    try {
      const result = await api.runVisitPrepForPatient(id);
      setPatient((prev) => prev ? { ...prev, visit_prep: result.summary, has_visit_prep: true } : prev);
    } catch (e: unknown) {
      setPrepError(e instanceof Error ? e.message : "Visit prep generation failed.");
    } finally {
      setRunningPrep(false);
    }
  };

  const deletePatient = async () => {
    setDeleting(true);
    try {
      await api.deletePatient(id);
      router.push("/");
    } catch {
      setDeleting(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center h-full py-32 text-slate-400">
        <Loader2 className="w-6 h-6 animate-spin" />
      </div>
    );
  }

  if (error || !patient) {
    return (
      <div className="p-6">
        <p className="text-red-600 text-sm">{error ?? "Patient not found."}</p>
        <button onClick={() => router.push("/")} className="mt-3 text-sm text-blue-600 hover:underline">
          ← Back to Patients
        </button>
      </div>
    );
  }

  const { extraction } = patient;
  const dx = extraction.diagnosis;
  const staging = extraction.staging;
  const ps = extraction.performance_status;

  return (
    <div className="p-6 max-w-6xl mx-auto">
      {/* Header */}
      <div className="flex items-start justify-between mb-6">
        <div>
          <button
            onClick={() => router.push("/")}
            className="inline-flex items-center gap-1 text-xs text-slate-400 hover:text-slate-600 mb-2 transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Patients
          </button>
          <h1 className="text-xl font-bold text-slate-900">{patient.label}</h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Added {new Date(patient.created_at).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}
          </p>
        </div>
        <button
          onClick={deletePatient}
          disabled={deleting}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-400 hover:text-red-500 hover:bg-red-50 rounded-lg transition-colors"
        >
          {deleting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
          Delete
        </button>
      </div>

      <div className="flex gap-6">
        {/* Left — extraction summary */}
        <div className="w-96 shrink-0 space-y-3">
          <Card>
            <CardHeader className="pb-2 pt-4 px-4">
              <CardTitle className="text-xs font-semibold text-slate-500 uppercase tracking-wide">Diagnosis</CardTitle>
            </CardHeader>
            <CardContent className="px-4 pb-4">
              <Field label="Cancer Type" value={dx?.primary_cancer_type} />
              <Field label="Subtype" value={dx?.histologic_subtype} />
              <Field label="Laterality" value={dx?.laterality} />
              <Field label="Date" value={dx?.date_of_diagnosis} />
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2 pt-4 px-4">
              <CardTitle className="text-xs font-semibold text-slate-500 uppercase tracking-wide">Staging</CardTitle>
            </CardHeader>
            <CardContent className="px-4 pb-4">
              <Field label="Stage" value={staging?.overall_stage} />
              <Field label="T" value={staging?.t_stage} />
              <Field label="N" value={staging?.n_stage} />
              <Field label="M" value={staging?.m_stage} />
              <Field label="System" value={staging?.staging_system} />
            </CardContent>
          </Card>

          {extraction.biomarkers && extraction.biomarkers.length > 0 && (
            <Card>
              <CardHeader className="pb-2 pt-4 px-4">
                <CardTitle className="text-xs font-semibold text-slate-500 uppercase tracking-wide">Biomarkers</CardTitle>
              </CardHeader>
              <CardContent className="px-4 pb-4 space-y-1.5">
                {extraction.biomarkers.map((bm, i) => (
                  <div key={i} className="flex justify-between gap-3 py-1 border-b border-slate-100 last:border-0">
                    <span className="text-xs text-slate-500 shrink-0">{bm.name}</span>
                    <span className="text-xs font-semibold text-slate-800 text-right">
                      {bm.status}{bm.variant ? ` (${bm.variant})` : ""}
                    </span>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          {extraction.treatment_history && extraction.treatment_history.length > 0 && (
            <Card>
              <CardHeader className="pb-2 pt-4 px-4">
                <CardTitle className="text-xs font-semibold text-slate-500 uppercase tracking-wide">Treatment History</CardTitle>
              </CardHeader>
              <CardContent className="px-4 pb-4 space-y-1.5">
                {extraction.treatment_history.map((tx, i) => (
                  <div key={i} className="py-1 border-b border-slate-100 last:border-0">
                    <p className="text-xs font-semibold text-slate-800">{tx.agent}</p>
                    <p className="text-xs text-slate-400">{tx.line} · {tx.status}</p>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          {ps?.score !== undefined && (
            <Card>
              <CardHeader className="pb-2 pt-4 px-4">
                <CardTitle className="text-xs font-semibold text-slate-500 uppercase tracking-wide">Performance Status</CardTitle>
              </CardHeader>
              <CardContent className="px-4 pb-4">
                <Field label={ps.scale ?? "ECOG"} value={ps.score} />
              </CardContent>
            </Card>
          )}
        </div>

        {/* Right — tabs */}
        <div className="flex-1 min-w-0">
          <Tabs defaultValue="trials">
            <TabsList className="mb-4">
              <TabsTrigger value="trials" className="flex items-center gap-1.5">
                <FlaskConical className="w-3.5 h-3.5" /> Trial Matching
                {patient.has_trial_matches && <span className="w-1.5 h-1.5 rounded-full bg-green-500 ml-1" />}
              </TabsTrigger>
              <TabsTrigger value="visit-prep" className="flex items-center gap-1.5">
                <ClipboardList className="w-3.5 h-3.5" /> Visit Prep
                {patient.has_visit_prep && <span className="w-1.5 h-1.5 rounded-full bg-green-500 ml-1" />}
              </TabsTrigger>
            </TabsList>

            {/* Trial Matching tab */}
            <TabsContent value="trials">
              {(patient.trial_matches?.matches?.length ?? 0) > 0 ? (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <p className="text-xs text-slate-400">
                      {patient.trial_matches?.total_trials_evaluated} trials evaluated · top 5 shown
                    </p>
                    <button
                      onClick={runTrials}
                      disabled={runningTrials}
                      className="text-xs text-blue-600 hover:underline"
                    >
                      {runningTrials ? "Re-running…" : "Re-run"}
                    </button>
                  </div>
                  {patient.trial_matches!.matches.map((m) => (
                    <Card key={m.trial_id}>
                      <CardContent className="pt-4 pb-4">
                        <div className="flex items-start justify-between gap-3 mb-2">
                          <div className="min-w-0">
                            <p className="text-xs font-bold text-slate-800 leading-snug">{m.title}</p>
                            <p className="text-[11px] text-slate-400 mt-0.5">{m.trial_id} · {m.phase} · {m.intervention}</p>
                          </div>
                          <div className="shrink-0 flex flex-col items-end gap-1">
                            <EligibilityBadge verdict={m.eligibility_verdict} />
                            <span className="text-[11px] text-slate-400">Score: {(m.match_score * 100).toFixed(0)}%</span>
                          </div>
                        </div>
                        <p className="text-xs text-slate-600 mb-2">{m.match_rationale}</p>
                        {m.criteria_met.length > 0 && (
                          <div className="mb-1">
                            <p className="text-[10px] font-semibold text-green-600 uppercase tracking-wide mb-1">Met</p>
                            <ul className="space-y-0.5">
                              {m.criteria_met.map((c, j) => (
                                <li key={j} className="text-[11px] text-slate-600 flex gap-1.5">
                                  <span className="text-green-500 mt-0.5">✓</span>{c}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                        {m.criteria_unmet.length > 0 && (
                          <div>
                            <p className="text-[10px] font-semibold text-red-500 uppercase tracking-wide mb-1">Unmet</p>
                            <ul className="space-y-0.5">
                              {m.criteria_unmet.map((c, j) => (
                                <li key={j} className="text-[11px] text-slate-600 flex gap-1.5">
                                  <span className="text-red-400 mt-0.5">✗</span>{c}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </CardContent>
                    </Card>
                  ))}
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center py-16 gap-3">
                  <FlaskConical className="w-8 h-8 text-slate-300" />
                  <p className="text-sm text-slate-500">No trial matches yet</p>
                  {trialsError && <p className="text-sm text-red-600">{trialsError}</p>}
                  <button
                    onClick={runTrials}
                    disabled={runningTrials}
                    className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 text-white text-sm font-semibold rounded-xl hover:bg-blue-700 disabled:opacity-50 transition-colors"
                  >
                    {runningTrials ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                    {runningTrials ? "Matching against trials…" : "Run Trial Matching"}
                  </button>
                </div>
              )}
            </TabsContent>

            {/* Visit Prep tab */}
            <TabsContent value="visit-prep">
              {patient.visit_prep ? (
                <div>
                  <div className="flex justify-end mb-2">
                    <button
                      onClick={runPrep}
                      disabled={runningPrep}
                      className="text-xs text-blue-600 hover:underline"
                    >
                      {runningPrep ? "Regenerating…" : "Regenerate"}
                    </button>
                  </div>
                  <Card>
                    <CardContent className="pt-4 prose prose-sm max-w-none">
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>{patient.visit_prep}</ReactMarkdown>
                    </CardContent>
                  </Card>
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center py-16 gap-3">
                  <ClipboardList className="w-8 h-8 text-slate-300" />
                  <p className="text-sm text-slate-500">No visit prep generated yet</p>
                  {prepError && <p className="text-sm text-red-600">{prepError}</p>}
                  <button
                    onClick={runPrep}
                    disabled={runningPrep}
                    className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 text-white text-sm font-semibold rounded-xl hover:bg-blue-700 disabled:opacity-50 transition-colors"
                  >
                    {runningPrep ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                    {runningPrep ? "Generating summary…" : "Generate Visit Prep"}
                  </button>
                </div>
              )}
            </TabsContent>
          </Tabs>
        </div>
      </div>
    </div>
  );
}
