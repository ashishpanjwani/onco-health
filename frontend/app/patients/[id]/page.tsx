"use client";

import { useState } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { api, PatientRecord, PatientSummary, Region } from "@/lib/api";
import { candidatesChanged, invalidate, keys, patientsChanged, setCached, useCached } from "@/lib/cache";
import { PipelineSummary, RegionPicker, TrialMatchCard } from "@/components/TrialMatchCard";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Loader2, ArrowLeft, Trash2, FlaskConical, ClipboardList, FileText } from "lucide-react";
import { SourceBadge } from "@/components/SourceBadge";
import { VisitPrepView } from "@/components/VisitPrepView";

function TabIntro({ children }: { children: React.ReactNode }) {
  return <p className="text-xs text-slate-500 mb-3">{children}</p>;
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
  const { data: patient, loading, error } = useCached<PatientRecord>(keys.patient(id), () => api.getPatient(id));
  const setPatient = (update: (prev: PatientRecord | undefined) => PatientRecord | undefined) =>
    setCached<PatientRecord | undefined>(keys.patient(id), update);
  const [runningTrials, setRunningTrials] = useState(false);
  const [runningPrep, setRunningPrep] = useState(false);
  const [trialsError, setTrialsError] = useState<string | null>(null);
  const [prepError, setPrepError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [region, setRegion] = useState<Region>("us_india");


  const runTrials = async () => {
    setRunningTrials(true);
    setTrialsError(null);
    try {
      const result = await api.runTrialsForPatient(id, region);
      setPatient((prev) => prev ? { ...prev, trial_matches: result, has_trial_matches: true } : prev);
      invalidate(keys.patients); // list badges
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
      invalidate(keys.patients);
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
      setCached<PatientSummary[]>(keys.patients, (prev = []) => prev.filter((p) => p.id !== id));
      patientsChanged();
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
        <p className="text-red-600 text-sm">{error?.includes("404") || error?.toLowerCase().includes("not found") ? "Patient not found." : `Couldn't load this patient: ${error ?? "unknown error"}`}</p>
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
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold text-slate-900">{patient.display_name || patient.label}</h1>
            <SourceBadge source={patient.source} />
          </div>
          <p className="text-sm text-slate-500 mt-1">
            {patient.display_name && <>{patient.label} · </>}
            {patient.source === "fhir" ? "Imported from EHR (FHIR)" : patient.source === "pdf" ? "From uploaded PDF" : "From pasted document"} ·{" "}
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
                <FlaskConical className="w-3.5 h-3.5" /> Matching Trials
                {patient.has_trial_matches && <span className="w-1.5 h-1.5 rounded-full bg-green-500 ml-1" />}
              </TabsTrigger>
              <TabsTrigger value="visit-prep" className="flex items-center gap-1.5">
                <ClipboardList className="w-3.5 h-3.5" /> Visit Prep
                {patient.has_visit_prep && <span className="w-1.5 h-1.5 rounded-full bg-green-500 ml-1" />}
              </TabsTrigger>
              <TabsTrigger value="record" className="flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5" /> Source Record
              </TabsTrigger>
            </TabsList>

            {/* Matching Trials tab: trials for this patient (Trial Screening is the reverse) */}
            <TabsContent value="trials">
              <TabIntro>
                Recruiting trials this patient may qualify for, each checked criterion by criterion against their record.
                To find every patient for one trial, use <Link href="/screening" className="text-blue-600 hover:underline">Trial Screening</Link>.
              </TabIntro>
              {(patient.trial_matches?.matches?.length ?? 0) > 0 ? (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <RegionPicker value={region} onChange={setRegion} disabled={runningTrials} />
                    <button
                      onClick={runTrials}
                      disabled={runningTrials}
                      className="inline-flex items-center gap-1 text-xs text-blue-600 hover:underline"
                    >
                      {runningTrials && <Loader2 className="w-3 h-3 animate-spin" />}
                      {runningTrials ? "Checking each criterion (~1 min)…" : "Find again"}
                    </button>
                  </div>
                  {trialsError && <p className="text-xs text-red-600">{trialsError}</p>}
                  {patient.trial_matches?.pipeline ? (
                    <PipelineSummary stats={patient.trial_matches.pipeline} />
                  ) : (
                    <p className="text-[11px] text-slate-400">
                      {patient.trial_matches?.total_trials_evaluated} trials evaluated · older result: use Find again for the criterion-by-criterion check
                    </p>
                  )}
                  {patient.trial_matches!.matches.map((m, i) => (
                    <TrialMatchCard
                      key={m.trial_id}
                      match={m}
                      rank={i + 1}
                      tracked={patient.candidates?.find((c) => c.trial_id === m.trial_id)?.status}
                      onTrack={async () => {
                        const c = await api.addCandidate(id, m.trial_id);
                        setPatient((prev) => prev && {
                          ...prev,
                          candidates: [...(prev.candidates ?? []), { id: c.id, trial_id: c.trial_id, status: c.status }],
                        });
                        candidatesChanged();
                      }}
                    />
                  ))}
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center py-16 gap-3">
                  <FlaskConical className="w-8 h-8 text-slate-300" />
                  <p className="text-sm text-slate-500">No matching trials yet</p>
                  {trialsError && <p className="text-sm text-red-600">{trialsError}</p>}
                  <RegionPicker value={region} onChange={setRegion} disabled={runningTrials} />
                  <button
                    onClick={runTrials}
                    disabled={runningTrials}
                    className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 text-white text-sm font-semibold rounded-xl hover:bg-blue-700 disabled:opacity-50 transition-colors"
                  >
                    {runningTrials ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                    {runningTrials ? "Checking each criterion (~1 min)…" : "Find matching trials"}
                  </button>
                </div>
              )}
            </TabsContent>

            {/* Visit Prep tab */}
            <TabsContent value="visit-prep">
              <TabIntro>A one-page briefing for the treating oncologist before this patient&apos;s next visit.</TabIntro>
              {patient.visit_prep ? (
                <div>
                  <div className="flex justify-end mb-2">
                    <button
                      onClick={runPrep}
                      disabled={runningPrep}
                      className="inline-flex items-center gap-1 text-xs text-blue-600 hover:underline"
                    >
                      {runningPrep && <Loader2 className="w-3 h-3 animate-spin" />}
                      {runningPrep ? "Writing briefing…" : "Write again"}
                    </button>
                  </div>
                  {prepError && <p className="text-xs text-red-600 mb-2">{prepError}</p>}
                  <VisitPrepView summary={patient.visit_prep} />
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center py-16 gap-3">
                  <ClipboardList className="w-8 h-8 text-slate-300" />
                  <p className="text-sm text-slate-500">No visit prep yet</p>
                  {prepError && <p className="text-sm text-red-600">{prepError}</p>}
                  <button
                    onClick={runPrep}
                    disabled={runningPrep}
                    className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 text-white text-sm font-semibold rounded-xl hover:bg-blue-700 disabled:opacity-50 transition-colors"
                  >
                    {runningPrep ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                    {runningPrep ? "Writing briefing…" : "Write visit prep"}
                  </button>
                </div>
              )}
            </TabsContent>

            {/* Source record tab: what trial matching quotes evidence from */}
            <TabsContent value="record">
              <TabIntro>
                {patient.source === "fhir"
                  ? "Chart summary generated from the patient's EHR record (FHIR). Every evidence quote in Matching Trials and Trial Screening comes from this text."
                  : "The original document. Every evidence quote in Matching Trials and Trial Screening comes from this text."}
              </TabIntro>
              <Card>
                <CardContent className="pt-4">
                  <pre className="text-xs text-slate-700 whitespace-pre-wrap font-mono leading-relaxed max-h-[70vh] overflow-y-auto">
                    {patient.document}
                  </pre>
                </CardContent>
              </Card>
            </TabsContent>
          </Tabs>
        </div>
      </div>
    </div>
  );
}
