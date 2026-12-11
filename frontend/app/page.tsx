"use client";

import { useState, useEffect } from "react";
import { useRouter } from "next/navigation";
import { api, PatientSummary, Sample } from "@/lib/api";
import { Card, CardContent } from "@/components/ui/card";
import { Loader2, Plus, FlaskConical, ClipboardList, Trash2, FileSearch, BarChart3, ChevronRight, Database, Upload, ScanSearch } from "lucide-react";

function SourceBadge({ source }: { source?: PatientSummary["source"] }) {
  if (source === "fhir") return <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 font-medium">EHR</span>;
  if (source === "pdf") return <span className="text-[10px] px-1.5 py-0.5 rounded bg-purple-50 text-purple-700 font-medium">PDF</span>;
  return <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 font-medium">Pasted</span>;
}

function StatusBadge({ active, label }: { active: boolean; label: string }) {
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded text-[11px] font-medium ${
      active ? "bg-green-100 text-green-700" : "bg-slate-100 text-slate-400"
    }`}>
      {label}
    </span>
  );
}

export default function PatientsPage() {
  const router = useRouter();
  const [patients, setPatients] = useState<PatientSummary[]>([]);
  const [loadingPatients, setLoadingPatients] = useState(true);
  const [showNew, setShowNew] = useState(false);
  const [docText, setDocText] = useState("");
  const [samples, setSamples] = useState<Sample[]>([]);
  const [loadingSample, setLoadingSample] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [showAllSamples, setShowAllSamples] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);

  const refreshPatients = () =>
    api.listPatients()
      .then(setPatients)
      .catch(() => {})
      .finally(() => setLoadingPatients(false));

  useEffect(() => {
    refreshPatients();
    api.getSamples().then(setSamples).catch(() => {});
  }, []);

  const syncEhr = async () => {
    setSyncing(true);
    setSyncMessage(null);
    try {
      const r = await api.syncEhr();
      setSyncMessage(
        r.created > 0
          ? `Imported ${r.created} new patient${r.created === 1 ? "" : "s"} from the EHR (${r.records} records checked).`
          : `Up to date: all ${r.records} EHR records are already imported.`
      );
      await refreshPatients();
    } catch (e: unknown) {
      setSyncMessage(e instanceof Error ? e.message : "EHR sync failed.");
    } finally {
      setSyncing(false);
    }
  };

  const importFhirFile = async (file: File) => {
    setCreating(true);
    setCreateError(null);
    try {
      const bundle = JSON.parse(await file.text());
      const result = await api.importFhir(bundle);
      router.push(`/patients/${result.id}`);
    } catch (e: unknown) {
      setCreateError(
        e instanceof SyntaxError ? "That file isn't valid JSON." : e instanceof Error ? e.message.replace(/^API error \d+: /, "") : "Import failed."
      );
    } finally {
      setCreating(false);
    }
  };

  const loadSample = async (id: string) => {
    setLoadingSample(id);
    try {
      const { text } = await api.getSample(id);
      setDocText(text);
      setCreateError(null);
    } catch {
      setCreateError("Failed to load sample.");
    } finally {
      setLoadingSample(null);
    }
  };

  const createPatient = async () => {
    if (!docText.trim()) return;
    setCreating(true);
    setCreateError(null);
    try {
      const result = await api.createPatient(docText);
      if (result.error) {
        const msg = (result as { message?: string }).message || result.error;
        setCreateError(msg);
        return;
      }
      router.push(`/patients/${result.id}`);
    } catch (e: unknown) {
      setCreateError(e instanceof Error ? e.message : "Failed to create patient.");
    } finally {
      setCreating(false);
    }
  };

  const deletePatient = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setDeletingId(id);
    try {
      await api.deletePatient(id);
      setPatients((prev) => prev.filter((p) => p.id !== id));
    } catch {
      // ignore
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="p-6 max-w-4xl mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Patients</h1>
          <p className="text-slate-500 text-sm mt-0.5">
            {patients.length > 0
              ? `${patients.length} patient${patients.length !== 1 ? "s" : ""} on record`
              : "No patients yet"}
          </p>
        </div>
        <div className="flex items-center gap-2">
        <button
          onClick={syncEhr}
          disabled={syncing}
          title="Simulates the scheduled sync from the hospital's EHR (synthetic Synthea patients via FHIR)"
          className="inline-flex items-center gap-2 px-4 py-2 bg-white border border-slate-200 text-slate-700 text-sm font-semibold rounded-xl hover:bg-slate-50 disabled:opacity-50 transition-colors"
        >
          {syncing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Database className="w-4 h-4" />}
          Sync from EHR
        </button>
        <button
          onClick={() => { setShowNew((v) => !v); setCreateError(null); setDocText(""); }}
          className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 text-white text-sm font-semibold rounded-xl hover:bg-blue-700 transition-colors shadow-md shadow-blue-200"
        >
          <Plus className="w-4 h-4" />
          New Patient
        </button>
        </div>
      </div>

      {syncMessage && (
        <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-blue-100 bg-blue-50 px-4 py-2.5 text-sm text-blue-800">
          <span>{syncMessage}</span>
          {patients.some((p) => p.source === "fhir") && (
            <a href="/screening" className="inline-flex items-center gap-1 text-xs font-semibold text-blue-700 hover:underline shrink-0">
              <ScanSearch className="w-3.5 h-3.5" /> Screen them for trials
            </a>
          )}
        </div>
      )}

      {/* New patient panel */}
      {showNew && (
        <Card className="mb-6 border-blue-200 shadow-sm">
          <CardContent className="pt-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-semibold text-slate-700">Add a patient from a FHIR record, or paste a clinical document</p>
              <label className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg cursor-pointer transition-colors">
                <Upload className="w-3.5 h-3.5" /> Upload FHIR record (.json)
                <input
                  type="file"
                  accept=".json,application/json,application/fhir+json"
                  className="hidden"
                  onChange={(e) => { const f = e.target.files?.[0]; if (f) importFhirFile(f); e.target.value = ""; }}
                />
              </label>
            </div>

            {/* Sample loaders */}
            {samples.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {(showAllSamples ? samples : samples.slice(0, 4)).map((s) => (
                  <button
                    key={s.id}
                    onClick={() => loadSample(s.id)}
                    disabled={loadingSample === s.id}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-lg transition-colors"
                  >
                    {loadingSample === s.id ? <Loader2 className="w-3 h-3 animate-spin" /> : <FileSearch className="w-3 h-3" />}
                    {s.label}
                  </button>
                ))}
                {samples.length > 4 && (
                  <button
                    onClick={() => setShowAllSamples((v) => !v)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-blue-600 hover:text-blue-800 transition-colors"
                  >
                    {showAllSamples ? "Show less" : `+${samples.length - 4} more`}
                  </button>
                )}
              </div>
            )}

            <textarea
              value={docText}
              onChange={(e) => setDocText(e.target.value)}
              placeholder="Paste a pathology report or clinical note…"
              rows={8}
              className="w-full text-sm border border-slate-200 rounded-xl p-3 resize-none focus:outline-none focus:ring-2 focus:ring-blue-300 font-mono"
            />

            {createError && (
              <p className="text-sm text-red-600">{createError}</p>
            )}

            <div className="flex gap-2">
              <button
                onClick={createPatient}
                disabled={creating || !docText.trim()}
                className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 text-white text-sm font-semibold rounded-xl hover:bg-blue-700 disabled:opacity-50 transition-colors"
              >
                {creating ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                {creating ? "Analyzing & Saving…" : "Analyze & Save Patient"}
              </button>
              <button
                onClick={() => setShowNew(false)}
                className="px-4 py-2 text-sm font-medium text-slate-500 hover:text-slate-700 transition-colors"
              >
                Cancel
              </button>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Patient list */}
      {loadingPatients ? (
        <div className="flex items-center justify-center py-16 text-slate-400">
          <Loader2 className="w-6 h-6 animate-spin" />
        </div>
      ) : patients.length === 0 && !showNew ? (
        <div className="text-center py-20 text-slate-400">
          <p className="text-base font-medium">No patients yet</p>
          <p className="text-sm mt-1">Click <span className="font-semibold">Sync from EHR</span> to load the hospital patient list, or <span className="font-semibold">New Patient</span> to add one</p>
        </div>
      ) : (
        <div className="space-y-2">
          {patients.map((p) => (
            <div
              key={p.id}
              onClick={() => router.push(`/patients/${p.id}`)}
              className="flex items-center justify-between px-4 py-3.5 bg-white border border-slate-200 rounded-xl hover:border-blue-300 hover:shadow-sm cursor-pointer transition-all group"
            >
              <div className="flex items-center gap-4 min-w-0">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <p className="text-sm font-semibold text-slate-800 truncate">{p.display_name || p.label}</p>
                    <SourceBadge source={p.source} />
                  </div>
                  <p className="text-xs text-slate-400 mt-0.5">
                    {p.display_name && <>{p.label} · </>}
                    {new Date(p.created_at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
                  </p>
                </div>
                <div className="flex gap-1.5 shrink-0">
                  <StatusBadge active={p.has_trial_matches} label="Trials" />
                  <StatusBadge active={p.has_visit_prep} label="Visit Prep" />
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  onClick={(e) => deletePatient(p.id, e)}
                  disabled={deletingId === p.id}
                  className="p-1.5 text-slate-300 hover:text-red-500 transition-colors opacity-0 group-hover:opacity-100"
                >
                  {deletingId === p.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                </button>
                <ChevronRight className="w-4 h-4 text-slate-300 group-hover:text-blue-400 transition-colors" />
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Tools footer */}
      <div className="mt-12 border-t border-slate-100 pt-6">
        <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest mb-3">Standalone Tools</p>
        <div className="flex gap-3">
          {[
            { href: "/analyze", icon: FileSearch, label: "Document Analysis" },
            { href: "/trials", icon: FlaskConical, label: "Trial Matching" },
            { href: "/visit-prep", icon: ClipboardList, label: "Visit Prep" },
            { href: "/evaluation", icon: BarChart3, label: "Evaluation" },
          ].map(({ href, icon: Icon, label }) => (
            <a
              key={href}
              href={href}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-500 bg-slate-50 hover:bg-slate-100 rounded-lg transition-colors"
            >
              <Icon className="w-3.5 h-3.5" />
              {label}
            </a>
          ))}
        </div>
      </div>
    </div>
  );
}
