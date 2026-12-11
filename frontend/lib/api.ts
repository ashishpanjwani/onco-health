const BASE_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

const TIMEOUT_MS = 150_000; // trial matching runs several Claude calls (~40-90s)

async function post<T>(path: string, body: unknown): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${BASE_URL}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`API error ${res.status}: ${await res.text()}`);
    return res.json();
  } catch (e: unknown) {
    if (e instanceof Error && e.name === "AbortError") {
      throw new Error("Request timed out. Please try again.");
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${BASE_URL}${path}`);
  if (!res.ok) throw new Error(`API error ${res.status}: ${await res.text()}`);
  return res.json();
}

async function del(path: string): Promise<void> {
  const res = await fetch(`${BASE_URL}${path}`, { method: "DELETE" });
  if (!res.ok) throw new Error(`API error ${res.status}: ${await res.text()}`);
}

async function patch<T>(path: string, body: unknown = {}): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${BASE_URL}${path}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`API error ${res.status}: ${await res.text()}`);
    return res.json();
  } catch (e: unknown) {
    if (e instanceof Error && e.name === "AbortError") {
      throw new Error("Request timed out. Please try again.");
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

export const api = {
  // Standalone tools
  analyze: (document: string) =>
    post<ExtractionResult>("/api/analyze", { document }),

  matchTrials: (extraction: ExtractionResult, document?: string, region: Region = "us_india") =>
    post<TrialMatchResult>("/api/match-trials", { extraction, document, region }),

  visitPrep: (extraction: ExtractionResult) =>
    post<VisitPrepResult>("/api/visit-prep", { extraction }),

  getSamples: () => get<Sample[]>("/api/samples"),
  getSample: (name: string) => get<{ text: string }>(`/api/samples/${name}`),
  runEvaluation: () => post<EvaluationReport>("/api/evaluate/run", {}),
  benchmarkInfo: () => get<BenchmarkInfo>("/api/benchmark"),
  startBenchmark: () => post<BenchmarkRun>("/api/benchmark/run", {}),

  // EHR import
  syncEhr: () => post<{ records: number; created: number; already_present: number; errors: string[] }>("/api/ehr/sync", {}),
  importFhir: (bundle: unknown) =>
    post<{ id: string; label: string; extraction: ExtractionResult }>("/api/patients/import-fhir", bundle),

  // Coordinator screening
  suggestedTrials: (region: Region = "us_india") =>
    get<SuggestedTrialGroup[]>(`/api/screening/suggested-trials?region=${region}`),
  previewTrial: (trial_id: string) => get<TrialPreview>(`/api/screening/trials/${trial_id}`),
  runScreening: (trial_id: string) => post<ScreeningRun>("/api/screening/run", { trial_id }),
  listScreeningRuns: () => get<ScreeningRun[]>("/api/screening/runs"),
  getScreeningRun: (trial_id: string) => get<ScreeningRun>(`/api/screening/runs/${trial_id}`),

  // Patients
  listPatients: () => get<PatientSummary[]>("/api/patients"),
  createPatient: (document: string, extraction?: ExtractionResult) =>
    post<{ id: string; label: string; extraction: ExtractionResult } & { error?: string; message?: string }>(
      "/api/patients",
      { document, extraction }
    ),
  getPatient: (id: string) => get<PatientRecord>(`/api/patients/${id}`),
  runTrialsForPatient: (id: string, region: Region = "us_india") =>
    patch<TrialMatchResult>(`/api/patients/${id}/trials`, { region }),
  runVisitPrepForPatient: (id: string) =>
    patch<VisitPrepResult>(`/api/patients/${id}/visit-prep`),
  deletePatient: (id: string) => del(`/api/patients/${id}`),
};

// ── Types ──────────────────────────────────────────────────────────────────────

export interface Sample {
  id: string;
  label: string;
}

export interface Biomarker {
  name: string;
  status: string;
  variant?: string;
  value?: string;
  method?: string;
}

export interface TreatmentEntry {
  agent: string;
  line: string;
  status: string;
  start_date?: string;
  end_date?: string;
  best_response?: string;
}

export interface ExtractionResult {
  patient_info?: { age?: number; gender?: string; mrn?: string };
  diagnosis?: {
    primary_cancer_type?: string;
    histologic_subtype?: string;
    laterality?: string;
    date_of_diagnosis?: string;
  };
  staging?: {
    t_stage?: string;
    n_stage?: string;
    m_stage?: string;
    overall_stage?: string;
    staging_system?: string;
  };
  biomarkers?: Biomarker[];
  treatment_history?: TreatmentEntry[];
  performance_status?: { scale?: string; score?: number; description?: string };
  metastatic_sites?: string[];
  key_comorbidities?: string[];
  confidence_scores?: Record<string, number>;
  extraction_notes?: string;
  error?: string;
}

export type Region = "us_india" | "us" | "india";

export const REGION_LABELS: Record<Region, string> = {
  us_india: "US + India",
  us: "US only",
  india: "India only",
};

export type CriterionStatus = "satisfied" | "violated" | "unknown";

export interface CriterionResult {
  id: string;
  type: "inclusion" | "exclusion";
  category: string;
  text: string;
  status: CriterionStatus;
  evidence: string | null;
  evidence_verified: boolean;
  reason: string;
  to_confirm: string | null;
}

export interface TrialMatch {
  trial_id: string;
  title: string;
  phase: string;
  intervention: string;
  eligibility_verdict: "Likely Eligible" | "Potentially Eligible" | "Likely Ineligible";
  match_score: number;
  criteria_met: string[];
  criteria_unmet: string[];
  match_rationale: string;
  // Present on results from the per-criterion matcher; absent on older saved results.
  status?: string;
  url?: string | null;
  us_sites?: number | null;
  india_sites?: number | null;
  total_sites?: number | null;
  counts?: Record<CriterionStatus, number>;
  criteria?: CriterionResult[];
  to_confirm?: string[];
}

export interface MatchPipelineStats {
  fetched: number;
  after_prefilter: number;
  screened: number;
  criteria_cache_hits: number;
  evaluated: number;
  criteria_checked: number;
  evidence_verified_rate: number | null;
  seconds: number;
  usage: Record<string, { calls: number; input_tokens: number; output_tokens: number; seconds: number }>;
}

export interface TrialMatchResult {
  patient_profile: string;
  total_trials_evaluated: number;
  matches: TrialMatch[];
  region?: Region | null;
  pipeline?: MatchPipelineStats;
  error?: string;
}

export interface VisitPrepResult {
  summary: string;
  patient_profile: string;
}

export type PatientSource = "document" | "fhir" | "pdf";

export interface PatientSummary {
  id: string;
  label: string;
  display_name?: string | null;
  source?: PatientSource;
  created_at: string;
  has_trial_matches: boolean;
  has_visit_prep: boolean;
}

export interface PatientRecord extends PatientSummary {
  document?: string;
  extraction: ExtractionResult;
  trial_matches: TrialMatchResult | null;
  visit_prep: string | null;
}

export interface CaseResult {
  case_id: string;
  label: string;
  overall_score: number;
  completeness: number;
  field_scores: Record<string, number>;
  details: Array<{
    field: string;
    expected: string | number | null;
    predicted: string | number | null;
    score: number;
    method: string;
  }>;
  confidence_scores?: Record<string, number>;
  extraction_notes?: string;
  error?: string;
}

export interface EvaluationReport {
  aggregate: {
    total_cases: number;
    average_overall_score: number;
    average_completeness: number;
    precision: number;
    recall: number;
    f1_score: number;
    biomarker_accuracy: number;
    per_field_accuracy: Record<string, number>;
  };
  cases: CaseResult[];
}

export interface SuggestedTrial {
  trial_id: string;
  title: string;
  phase: string;
  status: string;
  us_sites: number | null;
  india_sites: number | null;
  total_sites: number | null;
}

export interface SuggestedTrialGroup {
  cancer: "lung" | "breast" | "colorectal";
  patients: number;
  trials: SuggestedTrial[];
}

/** A patient as Trial Screening lists them: name, source and a one-line clinical summary. */
export interface ScreeningPatient {
  patient_id: string;
  label: string;
  display_name: string | null;
  source: PatientSource | null;
  brief?: string;
}

export interface TrialDetails extends SuggestedTrial {
  cancer_type: string;
  intervention: string;
  eligibility_criteria: string;
  brief_summary: string;
  minimum_age: string | null;
  maximum_age: string | null;
  sex: string | null;
  url: string;
}

/** A trial and who a screening run would check. Free: no AI call. */
export interface TrialPreview {
  trial: TrialDetails;
  to_check: ScreeningPatient[];
  not_relevant: (ScreeningPatient & { skip_reason: string })[];
  last_run_at: string | null;
}

export interface ScreeningResult extends ScreeningPatient {
  eligibility_verdict?: TrialMatch["eligibility_verdict"];
  match_score?: number;
  counts?: Record<CriterionStatus, number>;
  criteria?: CriterionResult[];
  to_confirm?: string[];
  match_rationale?: string;
  skip_reason?: string;
  error?: string;
}

export interface ScreeningRun {
  id: string;
  trial_id: string;
  trial: SuggestedTrial & { cancer_type: string; intervention: string; url?: string };
  stats: {
    patients_total: number;
    checked: number;
    failed: number;
    skipped: number;
    verdicts: Record<TrialMatch["eligibility_verdict"], number>;
    criteria_per_patient: number;
    evidence_verified_rate: number | null;
    seconds: number;
    usage: MatchPipelineStats["usage"];
    errors: string[];
  };
  created_at: string;
  results?: ScreeningResult[];
}

// ── Trial-matching benchmark (TREC Clinical Trials) ─────────────────────────────

export type BenchmarkSystem = "oncoagent" | "keyword" | "random";
export type ExpertLabel = "eligible" | "excluded" | "not_relevant";

export interface BenchmarkPair {
  topic_id: string;
  trial_id: string;
  label: 0 | 1 | 2;
  title: string;
  verdict?: TrialMatch["eligibility_verdict"];
  score?: number;
  counts?: Record<CriterionStatus, number>;
  rationale?: string;
  error?: string;
}

export interface BenchmarkResults {
  summary: {
    topics: number;
    pairs: number;
    checked: number;
    failed: number;
    ndcg_at_5: Record<BenchmarkSystem, number | null>;
    precision_at_5: Record<BenchmarkSystem, number | null>;
    eligible_kept: number | null;
    ineligible_ruled_out: number | null;
    evidence_verified_rate: number | null;
    seconds: number;
    cost_usd: number;
    model: string;
    errors: string[];
  };
  confusion?: Record<ExpertLabel, Record<TrialMatch["eligibility_verdict"], number>>;
  per_topic?: {
    topic_id: string;
    text: string;
    pairs: number;
    ndcg: Record<BenchmarkSystem, number>;
    precision: Record<BenchmarkSystem, number>;
  }[];
  pairs?: BenchmarkPair[];
}

export interface BenchmarkRun {
  id: string;
  status: "running" | "done" | "failed";
  progress: { phase?: string; done?: number; total?: number };
  error: string | null;
  created_at: string;
  finished_at: string | null;
  results?: BenchmarkResults;
}

export interface BenchmarkInfo {
  dataset: {
    name: string;
    description: string;
    note: string;
    sources: Record<string, { topics: string; judgments: string }>;
    sampling: { per_topic: Record<ExpertLabel, number>; seed: number };
    topics: number;
    pairs: number;
    labels: Record<ExpertLabel, number>;
  };
  latest: BenchmarkRun | null;
}
