"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, FileSearch, FlaskConical, ClipboardList, Save, Info } from "lucide-react";
import { api, ExtractionResult, MatchPipelineStats, Region, Sample, TrialMatch } from "@/lib/api";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PageHeader } from "@/components/PageHeader";
import { ExtractionView } from "@/components/ExtractionView";
import { VisitPrepView } from "@/components/VisitPrepView";
import { PipelineSummary, RegionPicker, TrialMatchCard } from "@/components/TrialMatchCard";
import { keys, patientsChanged, useCached } from "@/lib/cache";

export type QuickView = "data" | "trials" | "visit-prep";

const errorText = (e: unknown, fallback: string) =>
  e instanceof Error ? e.message.replace(/^API error \d+: /, "") : fallback;

/**
 * Quick Analysis: try OncoAgent on one document without saving anything.
 * One paste, then the same three outputs a saved patient gets: extracted data, matching trials, visit prep.
 */
export function QuickAnalysis({ initialView }: { initialView: QuickView }) {
  const router = useRouter();
  const [document, setDocument] = useState("");
  const { data: samples = [] } = useCached<Sample[]>(keys.samples, api.getSamples, 60 * 60_000);
  const [loadingSample, setLoadingSample] = useState<string | null>(null);
  const [view, setView] = useState<QuickView>(initialView);

  const [extraction, setExtraction] = useState<ExtractionResult | null>(null);
  const [extracting, setExtracting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [region, setRegion] = useState<Region>("us_india");
  const [matches, setMatches] = useState<TrialMatch[] | null>(null);
  const [pipeline, setPipeline] = useState<MatchPipelineStats | undefined>();
  const [matching, setMatching] = useState(false);
  const [matchError, setMatchError] = useState<string | null>(null);

  const [summary, setSummary] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [prepError, setPrepError] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  // A new document invalidates every result derived from the old one.
  const resetResults = () => {
    setExtraction(null); setMatches(null); setPipeline(undefined); setSummary(null);
    setError(null); setMatchError(null); setPrepError(null); setSaveError(null);
  };

  const loadSample = async (id: string) => {
    setLoadingSample(id);
    try {
      const { text } = await api.getSample(id);
      setDocument(text);
      resetResults();
    } catch {
      setError("Failed to load sample.");
    } finally {
      setLoadingSample(null);
    }
  };

  const extract = async () => {
    if (!document.trim()) return;
    resetResults();
    setExtracting(true);
    try {
      const data = await api.analyze(document);
      if (data.error) setError((data as { message?: string }).message || data.error);
      else setExtraction(data);
    } catch (e: unknown) {
      setError(errorText(e, "Extraction failed."));
    } finally {
      setExtracting(false);
    }
  };

  const findTrials = async () => {
    if (!extraction) return;
    setMatching(true);
    setMatchError(null);
    try {
      const result = await api.matchTrials(extraction, document, region);
      if (result.error) throw new Error(result.error);
      setMatches(result.matches);
      setPipeline(result.pipeline);
    } catch (e: unknown) {
      setMatchError(errorText(e, "Trial matching failed."));
    } finally {
      setMatching(false);
    }
  };

  const writePrep = async () => {
    if (!extraction) return;
    setPreparing(true);
    setPrepError(null);
    try {
      setSummary((await api.visitPrep(extraction)).summary);
    } catch (e: unknown) {
      setPrepError(errorText(e, "Visit prep failed."));
    } finally {
      setPreparing(false);
    }
  };

  const save = async () => {
    if (!extraction) return;
    setSaving(true);
    setSaveError(null);
    try {
      const result = await api.createPatient(document, extraction);
      if (result.error) throw new Error(result.message || result.error);
      patientsChanged();
      router.push(`/patients/${result.id}`);
    } catch (e: unknown) {
      setSaveError(errorText(e, "Saving failed."));
      setSaving(false);
    }
  };

  return (
    <div className="p-6 max-w-7xl mx-auto">
      <PageHeader
        title="Quick Analysis"
        description="Try OncoAgent on any clinical document without saving it: extract the oncology data, find matching trials and write a visit-prep briefing. Save it as a patient if you want to keep it."
      />

      <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] gap-6">
        {/* ── Left: the document ── */}
        <Card className="h-fit">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm font-semibold text-slate-700">1. Clinical document</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            {samples.length > 0 && (
              <div>
                <p className="text-[11px] text-slate-400 mb-1.5">Or load a sample:</p>
                <div className="flex flex-wrap gap-1.5">
                  {samples.map((s) => (
                    <button
                      key={s.id}
                      onClick={() => loadSample(s.id)}
                      disabled={loadingSample === s.id}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-lg transition-colors disabled:opacity-50"
                    >
                      {loadingSample === s.id && <Loader2 className="w-3 h-3 animate-spin" />}
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <textarea
              value={document}
              onChange={(e) => { setDocument(e.target.value); if (extraction) resetResults(); }}
              placeholder="Paste a pathology report, clinical note, or genomic panel result…"
              className="w-full h-80 text-xs font-mono border border-slate-200 rounded-lg p-3 resize-none focus:outline-none focus:ring-2 focus:ring-blue-300 text-slate-700 bg-slate-50"
            />
            <button
              onClick={extract}
              disabled={extracting || !document.trim()}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white text-sm font-semibold rounded-xl transition-colors"
            >
              {extracting ? <><Loader2 className="w-4 h-4 animate-spin" /> Extracting…</> : <><FileSearch className="w-4 h-4" /> Analyze document</>}
            </button>
            {error && <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-lg p-2">{error}</p>}
          </CardContent>
        </Card>

        {/* ── Right: results ── */}
        <div className="min-w-0">
          {!extraction ? (
            <div className="h-full min-h-[320px] flex flex-col items-center justify-center gap-2 text-center text-slate-400 text-sm border-2 border-dashed border-slate-200 rounded-xl p-12">
              {extracting ? (
                <><Loader2 className="w-7 h-7 animate-spin text-blue-500" /><p>Reading the document…</p></>
              ) : (
                <>
                  <p className="font-medium text-slate-500">2. Results appear here</p>
                  <p className="text-xs max-w-sm">
                    Analyze a document first. You can then look at the extracted data, find matching trials and write a visit-prep briefing.
                  </p>
                </>
              )}
            </div>
          ) : (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-100 bg-blue-50/60 px-4 py-2.5">
                <p className="text-xs text-blue-800 flex items-center gap-1.5">
                  <Info className="w-3.5 h-3.5 shrink-0" /> Not saved. Save it as a patient to keep these results and include it in Trial Screening.
                </p>
                <button
                  onClick={save}
                  disabled={saving}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-blue-200 text-blue-700 text-xs font-semibold rounded-lg hover:bg-blue-50 disabled:opacity-50"
                >
                  {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />} Save as patient
                </button>
              </div>
              {saveError && <p className="text-xs text-red-600">{saveError}</p>}

              <Tabs value={view} onValueChange={(v) => setView(v as QuickView)}>
                <TabsList className="mb-3">
                  <TabsTrigger value="data" className="flex items-center gap-1.5"><FileSearch className="w-3.5 h-3.5" /> Extracted Data</TabsTrigger>
                  <TabsTrigger value="trials" className="flex items-center gap-1.5"><FlaskConical className="w-3.5 h-3.5" /> Matching Trials</TabsTrigger>
                  <TabsTrigger value="visit-prep" className="flex items-center gap-1.5"><ClipboardList className="w-3.5 h-3.5" /> Visit Prep</TabsTrigger>
                </TabsList>

                <TabsContent value="data">
                  <ExtractionView result={extraction} />
                </TabsContent>

                <TabsContent value="trials">
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <RegionPicker value={region} onChange={setRegion} disabled={matching} />
                      <button
                        onClick={findTrials}
                        disabled={matching}
                        className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 text-white text-sm font-semibold rounded-xl hover:bg-blue-700 disabled:opacity-50"
                      >
                        {matching ? <Loader2 className="w-4 h-4 animate-spin" /> : <FlaskConical className="w-4 h-4" />}
                        {matching ? "Checking each criterion (~1 min)…" : matches ? "Find again" : "Find matching trials"}
                      </button>
                    </div>
                    {matchError && <p className="text-xs text-red-600">{matchError}</p>}
                    {!matches && !matching && (
                      <p className="text-sm text-slate-500 py-8 text-center">
                        Recruiting trials from ClinicalTrials.gov, each checked criterion by criterion against this document.
                      </p>
                    )}
                    {matches && (
                      <>
                        <PipelineSummary stats={pipeline} />
                        {matches.map((m, i) => <TrialMatchCard key={m.trial_id} match={m} rank={i + 1} />)}
                      </>
                    )}
                  </div>
                </TabsContent>

                <TabsContent value="visit-prep">
                  <div className="space-y-3">
                    <div className="flex justify-end">
                      <button
                        onClick={writePrep}
                        disabled={preparing}
                        className="inline-flex items-center gap-2 px-4 py-2 bg-blue-600 text-white text-sm font-semibold rounded-xl hover:bg-blue-700 disabled:opacity-50"
                      >
                        {preparing ? <Loader2 className="w-4 h-4 animate-spin" /> : <ClipboardList className="w-4 h-4" />}
                        {preparing ? "Writing briefing…" : summary ? "Write again" : "Write visit prep"}
                      </button>
                    </div>
                    {prepError && <p className="text-xs text-red-600">{prepError}</p>}
                    {!summary && !preparing && (
                      <p className="text-sm text-slate-500 py-8 text-center">A one-page pre-visit briefing for the treating oncologist.</p>
                    )}
                    {summary && <VisitPrepView summary={summary} />}
                  </div>
                </TabsContent>
              </Tabs>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
