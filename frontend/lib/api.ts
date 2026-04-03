const BASE_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

const TIMEOUT_MS = 90_000;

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

  matchTrials: (extraction: ExtractionResult) =>
    post<TrialMatchResult>("/api/match-trials", { extraction }),

  visitPrep: (extraction: ExtractionResult) =>
    post<VisitPrepResult>("/api/visit-prep", { extraction }),

  getSamples: () => get<Sample[]>("/api/samples"),
  getSample: (name: string) => get<{ text: string }>(`/api/samples/${name}`),
  runEvaluation: () => post<EvaluationReport>("/api/evaluate/run", {}),

  // Patients
  listPatients: () => get<PatientSummary[]>("/api/patients"),
  createPatient: (document: string) =>
    post<{ id: string; label: string; extraction: ExtractionResult } & { error?: string; message?: string }>(
      "/api/patients",
      { document }
    ),
  getPatient: (id: string) => get<PatientRecord>(`/api/patients/${id}`),
  runTrialsForPatient: (id: string) =>
    patch<TrialMatchResult>(`/api/patients/${id}/trials`),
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
}

export interface TrialMatchResult {
  patient_profile: string;
  total_trials_evaluated: number;
  matches: TrialMatch[];
}

export interface VisitPrepResult {
  summary: string;
  patient_profile: string;
}

export interface PatientSummary {
  id: string;
  label: string;
  created_at: string;
  has_trial_matches: boolean;
  has_visit_prep: boolean;
}

export interface PatientRecord extends PatientSummary {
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
