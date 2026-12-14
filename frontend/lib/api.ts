import { serverFetch } from "./serverStatus";

const BASE_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

const TIMEOUT_MS = 150_000; // trial matching runs several Claude calls (~40-90s)

async function post<T>(path: string, body: unknown): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await serverFetch(`${BASE_URL}${path}`, {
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
  const res = await serverFetch(`${BASE_URL}${path}`, undefined, true);
  if (!res.ok) throw new Error(`API error ${res.status}: ${await res.text()}`);
  return res.json();
}

async function del(path: string): Promise<void> {
  const res = await serverFetch(`${BASE_URL}${path}`, { method: "DELETE" });
  if (!res.ok) throw new Error(`API error ${res.status}: ${await res.text()}`);
}

async function patch<T>(path: string, body: unknown = {}): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await serverFetch(`${BASE_URL}${path}`, {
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

  // EHR import
  syncEhr: () => post<{ records: number; created: number; already_present: number; errors: string[] }>("/api/ehr/sync", {}),
  importFhir: (bundle: unknown) =>
    post<{ id: string; label: string; extraction: ExtractionResult }>("/api/patients/import-fhir", bundle),

  // Coordinator screening
  suggestedTrials: (region: Region = "us_india") =>
    get<SuggestedTrialGroup[]>(`/api/screening/suggested-trials?region=${region}`),
  previewTrial: (trial_id: string) => get<TrialPreview>(`/api/screening/trials/${trial_id}`),
  runScreening: (trial_id: string) =>
    post<ScreeningRun & { unchanged: boolean; flagged: number }>("/api/screening/run", { trial_id }),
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

  // Candidate pipeline
  listCandidates: () => get<CandidateList>("/api/candidates"),
  addCandidate: (patient_id: string, trial_id: string) => post<Candidate>("/api/candidates", { patient_id, trial_id }),
  updateCandidate: (id: string, status: CandidateStatus, note?: string) =>
    patch<Candidate>(`/api/candidates/${id}`, { status, note }),

  // Monitoring and alerts
  monitorInfo: () => get<MonitorInfo>("/api/monitor"),
  watchTrial: (trial_id: string) => post<{ trial_id: string; watched: boolean }>("/api/monitor/watch", { trial_id }),
  unwatchTrial: (trial_id: string) => del(`/api/monitor/watch/${trial_id}`),
  listAlerts: () => get<AlertList>("/api/alerts"),
  markAlertsRead: () => post<{ ok: boolean }>("/api/alerts/read", {}),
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
  candidates?: { id: string; trial_id: string; status: CandidateStatus }[];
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
  watched: boolean;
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
    newly_checked?: number;
    reused?: number;
    trigger?: "screening" | "monitor";
  };
  created_at: string;
  results?: ScreeningResult[];
  /** Pipeline status of each patient flagged for this trial, by patient id. */
  candidates?: Record<string, { id: string; status: CandidateStatus }>;
}

// ── Candidate pipeline ─────────────────────────────────────────────────────────

export type CandidateStatus =
  | "new" | "reviewing" | "referred" | "consented" | "enrolled" | "screen_failed" | "not_pursued";

export interface Candidate {
  id: string;
  trial_id: string;
  trial: SuggestedTrial & { cancer_type?: string; intervention?: string; url?: string };
  status: CandidateStatus;
  verdict: TrialMatch["eligibility_verdict"] | null;
  match_score: number | null;
  origin: "screening" | "monitor" | "patient_match";
  history: { status: CandidateStatus; note: string | null; at: string }[];
  created_at: string;
  updated_at: string;
  patient: ScreeningPatient;
}

export interface CandidateList {
  items: Candidate[];
  counts: Record<CandidateStatus, number>;
}

// ── Monitoring and alerts ──────────────────────────────────────────────────────

export interface WatchedTrial {
  trial: SuggestedTrial & { url?: string };
  active: boolean;
  created_at: string;
  last_checked_at: string | null;
  last_error: string | null;
  candidates: number;
  new_candidates: number;
}

export interface MonitorInfo {
  watched: WatchedTrial[];
  status: { running: boolean; last_started: string | null; last_finished: string | null };
}

export interface Alert {
  id: string;
  kind: "new_candidates" | "new_trial" | "criteria_changed" | "trial_closed" | "monitor_failed";
  trial_id: string | null;
  title: string;
  detail: string | null;
  created_at: string;
  read: boolean;
}

export interface AlertList {
  unread: number;
  items: Alert[];
}
