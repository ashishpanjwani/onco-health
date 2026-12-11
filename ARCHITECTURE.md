# OncoAgent — Architecture

## Table of Contents

1. [System Overview](#system-overview)
2. [Repository Structure](#repository-structure)
3. [Backend](#backend)
   - [API Layer](#api-layer)
   - [AI Agents](#ai-agents)
   - [Database](#database)
   - [Evaluation System](#evaluation-system)
4. [Frontend](#frontend)
   - [Pages](#pages)
   - [API Client](#api-client)
5. [Data Flow](#data-flow)
6. [Infrastructure](#infrastructure)
7. [Key Technical Decisions](#key-technical-decisions)

---

## System Overview

OncoAgent is a patient-centric clinical intelligence platform. The central object is a **Patient record** — created once from a raw clinical document, and used as the source of truth for trial matching, visit prep, and evaluation.

```
┌─────────────────────────────────────────────────────────┐
│                        Frontend                         │
│              Next.js (Vercel)                           │
│                                                         │
│  /               Patients (EHR sync, add patient)       │
│  /patients/[id]  Patient record: Matching Trials,       │
│                  Visit Prep, Source Record              │
│  /screening      Trial Screening (trial → patients)     │
│  /analyze        Quick Analysis (any doc, no saving)    │
│  /evaluation     Accuracy evaluation dashboard          │
└────────────────────────┬────────────────────────────────┘
                         │ HTTP (REST)
                         ▼
┌─────────────────────────────────────────────────────────┐
│                        Backend                          │
│              FastAPI (Fly.io)                           │
│                                                         │
│  Extraction Agent  →  structured JSON from free text    │
│  Trials Fetcher    →  live data from ClinicalTrials.gov │
│  Trial Matcher     →  Claude reasoning over eligibility │
│  Visit Prep Agent  →  markdown consultation brief       │
│  Evaluator         →  accuracy scoring against ground   │
│                       truth cases                       │
└────────────────────────┬────────────────────────────────┘
                         │ SQLAlchemy (asyncpg)
                         ▼
┌─────────────────────────────────────────────────────────┐
│                      Database                           │
│         PostgreSQL on Supabase (PgBouncer)              │
│                                                         │
│  patients table — document, extraction, trial_matches,  │
│                   visit_prep, timestamps                │
└─────────────────────────────────────────────────────────┘
```

---

## Repository Structure

```
onco-health/
├── backend/
│   ├── main.py                    # FastAPI app, all route definitions
│   ├── database.py                # SQLAlchemy engine + session factory
│   ├── models.py                  # Patient ORM model
│   ├── agents/
│   │   ├── extraction_agent.py    # Document → structured JSON
│   │   ├── trials_fetcher.py      # ClinicalTrials.gov v2 API client
│   │   ├── trial_matcher.py       # Patient profile × trials → matches
│   │   └── visit_prep_agent.py    # Structured data → markdown brief
│   ├── evaluation/
│   │   └── evaluator.py           # Accuracy scoring engine
│   └── data/
│       ├── eval_cases.json        # 5 annotated ground-truth test cases
│       ├── clinical_trials.json   # Fallback trial data (static)
│       └── sample_docs/           # 9 realistic sample clinical notes
│           ├── nsclc_egfr_l858r.txt
│           ├── tnbc_stage3.txt
│           ├── crc_kras_msi.txt
│           ├── melanoma_braf.txt
│           ├── prostate_crpc.txt
│           ├── ovarian_brca1.txt
│           ├── cml_blast_crisis.txt
│           ├── pancreatic_kras_g12c.txt
│           └── gbm_idh_wildtype.txt
├── frontend/
│   ├── app/
│   │   ├── layout.tsx             # Root layout — sidebar + main area
│   │   ├── globals.css            # Global styles + Tailwind theme
│   │   ├── page.tsx               # / — patient list dashboard
│   │   ├── patients/[id]/
│   │   │   └── page.tsx           # /patients/:id — patient record
│   │   ├── screening/             # /screening — Trial Screening (page.tsx + ScreeningView.tsx)
│   │   ├── analyze/               # /analyze — Quick Analysis (page.tsx + QuickAnalysis.tsx)
│   │   ├── trials/page.tsx        # redirect → /analyze?view=trials
│   │   ├── visit-prep/page.tsx    # redirect → /analyze?view=visit-prep
│   │   └── evaluation/page.tsx    # /evaluation — eval dashboard
│   ├── components/
│   │   ├── Sidebar.tsx            # Navigation sidebar (Workspace / Tools)
│   │   ├── PageHeader.tsx         # Shared page title + description
│   │   ├── TrialMatchCard.tsx     # Trial card + shared trial pieces
│   │   ├── ExtractionView.tsx     # Extracted-data tabs
│   │   ├── VisitPrepView.tsx      # Visit-prep briefing
│   │   ├── SourceBadge.tsx        # EHR / PDF / Pasted badge
│   │   └── ui/                    # shadcn/ui component library
│   └── lib/
│       ├── api.ts                 # Typed API client + all TypeScript types
│       └── utils.ts               # Tailwind cn() helper
└── ARCHITECTURE.md
```

---

## Backend

### API Layer

**`backend/main.py`** — all routes are defined here. FastAPI handles async request handling; every route that touches the database or calls Claude is `async`.

#### Patient endpoints (persistent workflow)

| Method | Path | What it does |
|--------|------|--------------|
| `GET` | `/api/patients` | List all patients, ordered by `created_at` desc. Returns summary fields only (no extraction blob). |
| `POST` | `/api/patients` | Body `{document, extraction?}`. Runs extraction unless a valid `extraction` is supplied (Quick Analysis "Save as patient"), saves the Patient row, returns `id` + `label` + `extraction`. |
| `GET` | `/api/patients/:id` | Return full patient record including `extraction`, `trial_matches`, `visit_prep`. |
| `PATCH` | `/api/patients/:id/trials` | Body `{region}` (`us_india` default, `us`, `india`). Run trial fetching + per-criterion matching using the patient's document, save result to `trial_matches`. |
| `PATCH` | `/api/patients/:id/visit-prep` | Run visit prep generation, save result to `visit_prep` column. |
| `DELETE` | `/api/patients/:id` | Hard delete the patient row. |

#### Standalone tool endpoints (stateless)

| Method | Path | What it does |
|--------|------|--------------|
| `POST` | `/api/analyze` | Document → extraction JSON. No DB write. |
| `POST` | `/api/match-trials` | `{extraction, document?, region?}` → trial matches. No DB write (except the criteria cache). |
| `POST` | `/api/visit-prep` | Extraction JSON → visit prep markdown. No DB write. |

#### EHR import endpoints

| Method | Path | What it does |
|--------|------|--------------|
| `POST` | `/api/ehr/sync` | Import every FHIR bundle in `data/ehr_cohort/` as a patient. Upserts on `external_id` (`fhir:<Patient.id>`), so running it again updates rather than duplicates; clears saved trial matches when a chart changes. No Claude call. |
| `POST` | `/api/patients/import-fhir` | Body: one FHIR R4 Bundle (JSON). Trims it if large, maps it to a patient, saves it. No Claude call. |

#### Trial screening endpoints (coordinator view: one trial → all patients)

| Method | Path | What it does |
|--------|------|--------------|
| `GET` | `/api/screening/trials/:trial_id` | Trial details (summary, eligibility text, age/sex, sites) plus which patients a run would check, each with a one-line clinical summary, and which are not relevant and why. No AI call. |
| `GET` | `/api/screening/suggested-trials?region=` | Recruiting trials for the cancer types present in the patient list, grouped by cancer type (cached 1h). |
| `POST` | `/api/screening/run` | Body `{trial_id}` (NCT number). Fetches the trial, splits its criteria (cached), skips patients with a different cancer type or failing age/sex, checks every remaining patient criterion by criterion, ranks them and saves a `ScreeningRun`. |
| `GET` | `/api/screening/runs` | Latest run per trial. |
| `GET` | `/api/screening/runs/:trial_id` | Latest full run for a trial. |

#### Supporting endpoints

| Method | Path | What it does |
|--------|------|--------------|
| `GET` | `/api/samples` | List all sample document filenames and display labels. |
| `GET` | `/api/samples/:name` | Return the text of a specific sample document. |
| `GET` | `/api/trials` | Return static fallback trial data from `clinical_trials.json`. |
| `POST` | `/api/evaluate/run` | Run evaluator against `eval_cases.json`, return scored report. |
| `GET` | `/api/benchmark` | Trial-matching benchmark: dataset description (sources, sampling, label counts) and the latest run. |
| `POST` | `/api/benchmark/run` | Start a benchmark run in the background (409 if one is running). |
| `GET` | `/api/benchmark/runs/:id` | A run's status, progress and results. |

#### Shared helper: `_get_trials(extraction)`

Used by both `/api/match-trials` and `PATCH /api/patients/:id/trials`. Attempts to fetch up to 30 live trials from ClinicalTrials.gov; if fewer than 5 come back (network failure, no results), falls back to the static `clinical_trials.json`.

---

### AI Agents

All agents use `claude-haiku-5-5` through the shared helpers in `agents/llm.py`. Each agent is a single Python module with one function as its public interface.

---

#### 1. Extraction Agent — `agents/extraction_agent.py`

**Purpose:** Turn an unstructured clinical document into a structured JSON object.

**Input:** Raw text string (pathology report, clinic note, NGS panel — anything).

**Guard:** Before calling Claude, a keyword check (`_is_oncology_document()`) validates the text contains at least one oncology-related term from a curated set (~40 keywords covering cancer types, biomarkers, drugs, staging terms). Non-oncology documents are rejected immediately without an API call.

**Prompt design:**
- System prompt: positions Claude as a "clinical oncology data extraction specialist" with instructions to return only valid JSON, no markdown fences, no prose.
- Extraction prompt: specifies the exact JSON schema (see below) with field-level instructions and null-handling rules.
- Confidence scoring: Claude rates its certainty per field — explicit statement (0.9+), inferred (0.6–0.8), ambiguous (below 0.6).

**Output schema:**
```json
{
  "patient_info": { "age", "gender", "mrn" },
  "diagnosis": { "primary_cancer_type", "histologic_subtype", "laterality", "date_of_diagnosis" },
  "staging": { "t_stage", "n_stage", "m_stage", "overall_stage", "staging_system" },
  "biomarkers": [{ "name", "status", "variant", "value", "method" }],
  "treatment_history": [{ "agent", "line", "status", "start_date", "end_date", "best_response" }],
  "performance_status": { "scale", "score", "description" },
  "metastatic_sites": [],
  "key_comorbidities": [],
  "confidence_scores": {},
  "extraction_notes": ""
}
```

**Client:** Uses synchronous `anthropic.Anthropic` — this agent is called from within async routes via `await`, but the sync client is acceptable here because FastAPI runs it in a thread pool when wrapped correctly. (Note: visit_prep_agent also uses sync client — only trial_matcher was switched to async.)

---

#### 2. Trials Fetcher — `agents/trials_fetcher.py`

**Purpose:** Query ClinicalTrials.gov for recruiting trials relevant to a patient, in the US and/or India.

**Input:** Extraction dict (reads `diagnosis.primary_cancer_type`) and a `region`.

**How it works:**
1. Runs one ClinicalTrials.gov v2 query per country in parallel, using `query.cond` (cancer type) and `query.locn` (country), filtered to `RECRUITING`, `ACTIVE_NOT_RECRUITING`, `ENROLLING_BY_INVITATION`.
2. Regions and quotas (`REGION_QUOTAS`): `us_india` (default: 20 US + 15 India), `us` (30), `india` (30). The US gets the larger share as the primary market; it also has far more recruiting oncology trials (e.g. ~518 NSCLC trials with US sites vs ~25 with Indian sites).
3. Merges and de-duplicates (global trials often have sites in both), then normalizes each study: `trial_id`, `title`, `phase`, `cancer_type`, `intervention`, `eligibility_criteria`, `minimum_age`, `maximum_age`, `sex`, `us_sites`, `india_sites`, `total_sites`.

**Timeout:** 15 seconds. If fewer than 5 trials come back, `_get_trials()` in main.py falls back to the static `clinical_trials.json`.

---

#### 3. Trial Matcher — `agents/trial_matcher.py` (+ `criteria_parser.py`, `llm.py`)

**Purpose:** Check the patient against each trial **one eligibility criterion at a time**, with evidence, and rank trials with an explainable score.

**Pipeline:**

```
fetched trials
  ├─ A. Pre-filter (Python)              drop on age / sex mismatch; missing data never excludes
  ├─ B. Quick screen (Haiku, 1 call)     → 8 most relevant trials (skipped if ≤ 8)
  ├─ C. Split criteria (Haiku, cached)   eligibility text → [{id, type, category, text}], ≤ 25 per trial
  ├─ D. Check each criterion (Haiku, 1 call per trial, in parallel)
  │                                      → satisfied / violated / unknown + exact quote + to-confirm action
  ├─ E. Verify evidence (Python)         quote must appear in the patient's document, else dropped
  └─ F. Score + rank (Python)            verdict, score, top 5
```

**Models (`agents/llm.py`):** every call in the app uses `claude-haiku-5-5` ($0.10 / $0.50 per million input/output tokens, about 30x cheaper than the `claude-sonnet-4-6` used before). Thinking is turned off (these are structured extraction tasks); if the API ever rejects that setting, the call retries once without it. Screening and criteria splitting also use effort `low`. Replies are read from text blocks only, so a thinking block can never be mistaken for the answer. API errors, refusals and truncated output become `LLMError`; a failing trial is skipped rather than failing the whole run.

**Criteria cache (`trial_criteria` table):** criteria are split once per trial and stored with a hash of the eligibility text; a changed text is re-parsed. The table is created on startup if missing. Cache read/write failures never fail matching.

**Status is from the patient's point of view:** "satisfied" means the patient meets an inclusion criterion *or is clear of* an exclusion criterion; "violated" means they fail an inclusion or *have* an exclusion condition.

**Scoring (`score_trial`) — Claude judges criteria, Python decides the verdict:**
- Any violated criterion → **Likely Ineligible**; score × 0.3 so it ranks below viable trials.
- All key criteria (diagnosis, stage, biomarker, prior therapy, performance status) satisfied, including at least one disease-specific one (diagnosis, stage or biomarker) → **Likely Eligible**. Unknown labs/comorbidities don't block this; they go to the to-confirm list.
- Otherwise → **Potentially Eligible**.
- Score = (satisfied + 0.5 × unknown) / total criteria.

**Ranking (`rank`):** verdict first, then score in 0.05 bands; within a band, trials with US sites come first (US priority), then exact score. A better-fitting India-only trial still outranks a weaker US trial.

**Output:** each match keeps the original fields (`eligibility_verdict`, `match_score`, `match_rationale`, `criteria_met`, `criteria_unmet`) and adds `criteria` (per-criterion results with evidence), `counts`, `to_confirm`, `us_sites`, `india_sites`, `url`. The result also has `region` and `pipeline` stats: trials fetched / screened / evaluated, criteria checked, evidence verification rate, cache hits, seconds, and tokens per model.

**Measured on sample patients:** ~98–100% of evidence quotes verified verbatim; ~45s with cached criteria, ~65s cold.

**Tests:** `backend/tests/test_trial_matcher.py` covers scoring, evidence verification, pre-filtering and ranking (`python -m unittest discover tests`).

---

#### Trial Screening — `agents/screening.py`

The reverse direction of the Trial Matcher: one trial against every patient, the way a trial-site coordinator works.

1. **Fetch the trial** from ClinicalTrials.gov by NCT number.
2. **Split its criteria** with the same parser and `trial_criteria` cache as the matcher.
3. **Skip without an AI call** patients whose cancer type the trial doesn't cover (`trial_fits_cancer`, keyword patterns per cancer type; pan-tumor trials fit everyone) or who fail the structured age/sex limits. Each skipped patient gets a `skip_reason`.
4. **Check each remaining patient** with the matcher's `judge` + `build_match` (Haiku, concurrency 8), so verdicts, scores, evidence quotes and to-confirm lists mean exactly the same as in per-patient matching.
5. **Rank** by verdict, then score, and save the run with its stats (checked, skipped, verdict counts, evidence verification rate, seconds, tokens).

#### 4. Visit Prep Agent — `agents/visit_prep_agent.py`

**Purpose:** Generate a pre-visit consultation brief for the attending oncologist.

**Input:** Extraction dict.

**How it works:**
1. Calls `_build_patient_profile()` from `trial_matcher.py` (shared helper) to get the natural-language summary.
2. Appends the full raw extraction JSON for completeness.
3. Calls Claude with a structured markdown output format specifying exact section headers.

**System prompt:** Positions Claude as "a senior oncology nurse practitioner preparing pre-visit summaries" — concise, clinically precise, using clinical shorthand.

**Output sections:**
- Patient Overview
- Disease Status
- Molecular Profile (biomarker table)
- Treatment Summary
- Performance & Comorbidities
- Key Discussion Points (3–5 bullets)
- Suggested Pre-Visit Checklist (labs, imaging, consults)

**Client:** Uses synchronous `anthropic.Anthropic`. `max_tokens: 1500`.

**Output:** Returns `{ summary: <markdown string>, patient_profile: <natural language string> }`. The `summary` is stored in the `visit_prep` column of the Patient row and rendered with `react-markdown` + `remark-gfm` on the frontend.

---

### Database

**Engine:** PostgreSQL on Supabase, accessed via `asyncpg` driver through SQLAlchemy's async interface.

**Connection config (`database.py`):**
- `load_dotenv()` is called at the top of this file (not just in `main.py`) — critical because `database.py` is imported at module load time, before `main.py`'s `load_dotenv()` would have run.
- `pool_pre_ping=True` — before handing a connection from the pool to a query, SQLAlchemy sends a lightweight ping. If PgBouncer dropped the connection due to inactivity (common on Supabase free tier), the ping detects this and reconnects transparently, preventing `ConnectionDoesNotExistError`.
- `expire_on_commit=False` — async sessions don't lazy-load after commit, so this prevents `MissingGreenlet` errors when accessing attributes post-commit.

**DATABASE_URL format (Supabase pooler):**
```
postgresql+asyncpg://postgres.[project-ref]:[password]@aws-1-[region].pooler.supabase.com:5432/postgres
```
The pooler hostname (`pooler.supabase.com`) is used instead of the direct connection hostname (`db.[ref].supabase.co`) because the free tier project can pause, making the direct hostname unresolvable.

**Patient table schema:**

```sql
CREATE TABLE patients (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  label       TEXT NOT NULL,           -- auto-generated: "NSCLC — Stage IIIA"
  document    TEXT NOT NULL,           -- original pasted text
  extraction  JSONB NOT NULL,          -- full extraction output
  trial_matches JSONB,                 -- null until "Run Trial Matching" is clicked
  visit_prep  TEXT,                    -- null until "Generate Visit Prep" is clicked
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
```

Columns added later (created on startup with `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`, so existing rows are untouched):

```sql
  source        TEXT NOT NULL DEFAULT 'document',  -- 'document' (pasted) | 'fhir' (EHR import) | 'pdf'
  external_id   TEXT UNIQUE,                       -- 'fhir:<Patient.id>' for imported patients
  display_name  TEXT                               -- patient name from the EHR record
```

**Other tables** (created on startup if missing): `trial_criteria` (each trial's parsed criteria, keyed by NCT id plus a hash of the eligibility text) and `screening_runs` (trial, ranked results and stats for each coordinator screening run).

`extraction`, `trial_matches` are stored as `JSONB` — PostgreSQL's binary JSON type, which supports indexing and querying within the JSON structure if needed in future.

**ORM model (`models.py`):** SQLAlchemy 2.0 declarative style with `Mapped` type annotations. `updated_at` uses an `onupdate` lambda to auto-set on every PATCH.

---

### Synthetic EHR cohort — `backend/ehr/`, `backend/scripts/build_cohort.py`

Real trial screening starts from the hospital's records, not a pasted report. The demo stands in for that with **25 synthetic patients** (9 lung, 8 breast, 8 colorectal) stored as FHIR R4 bundles in `backend/data/ehr_cohort/`.

**Where they come from.** [Synthea](https://github.com/synthetichealth/synthea) generates realistic US patients: demographics, comorbidities, cancer diagnoses with dates, chemotherapy and surgery, and lab panels. `build_cohort.py` then:

1. Picks living patients diagnosed since 2023 with a single primary cancer.
2. **Trims** each bundle (`ehr/trim.py`) from 3–30 MB to the clinically relevant part: the patient, active conditions, oncology observations, the latest value of each lab and vital sign, cancer procedures and medications.
3. **Fills oncology gaps Synthea doesn't model**, drawn at realistic prevalence: histology, biomarkers (EGFR/ALK/ROS1/KRAS/BRAF/PD-L1 for lung; MSI/KRAS/NRAS/BRAF/HER2 for colorectal; Ki-67/BRCA/PIK3CA/PD-L1 for breast), ECOG, colorectal stage. A few actionable profiles are forced so a small cohort still contains them (EGFR, ALK and KRAS G12C lung; MSI-High and BRAF V600E colorectal; BRCA1 breast). Synthea stages every living lung patient at stage I, so driver-positive patients and ~40% of the rest get a dated **distant recurrence** (restaging to stage IV); the original diagnosis stays in the history.
4. **Writes the narrative**: consistent TNM, any missing standard labs, a pathology report and an oncology progress note. `--writer template` (the committed cohort) uses deterministic clinical templates; `--writer claude` asks Claude for varied prose instead.
5. Tags every added resource `synthetic-enrichment`.

**Importing** (`ehr/importer.py`) is deterministic, with no AI call: FHIR resources map straight to the extraction schema, and a readable chart (problem list, oncology findings, treatment history, medications, labs, notes) becomes the patient's `document`. Trial matching quotes its evidence from that chart.

To rebuild: generate Synthea output (`out_lung`, `out_breast`, `out_colon` folders), then `python -m scripts.build_cohort --synthea-dir <dir> --writer template`.

---

### Trial-matching benchmark — `evaluation/trial_benchmark.py`, `scripts/build_benchmark.py`

**Data** (`data/benchmark/trec_ct_oncology.json`, built by `python -m scripts.build_benchmark`, no AI calls): the oncology topics of **TREC Clinical Trials 2021 + 2022** (15 cancer patient descriptions written by clinicians) and the official expert judgments (2 = eligible, 1 = excluded, 0 = not relevant), downloaded from trec-cds.org and trec.nist.gov. Per patient, a fixed seeded sample of 4 eligible, 3 excluded and 3 not relevant trials: 150 pairs. Trial text is fetched from ClinicalTrials.gov in batches (`filter.ids`), so it is the current record, which may have been edited since the judgments.

**Run** (`run_benchmark`): the live pipeline's criteria splitter (`get_criteria`, cached) and per-criterion judge (`judge` + `build_match`), with the patient description as the record. Pairs run with concurrency 8 and report progress.

**Metrics:**
- Ranking per patient over its sampled trials: **NDCG@5** (graded gains 2/1/0) and **P@5** (share of the top 5 judged eligible; at most 0.8 with 4 eligible per patient). OncoAgent's order is verdict then score. Compared with a **BM25 keyword baseline** over title, conditions, intervention and eligibility text, and with the expected value of a **random order**.
- Verdicts: expert-eligible trials kept (not Likely Ineligible), excluded / not relevant trials ruled out (Likely Ineligible), and the full 3×3 expert-vs-verdict table.
- Evidence verified rate, cost in dollars (Haiku 5.5 list price), time.

Keyword search alone scores *below* random on this set (NDCG@5 0.49 vs 0.55): every sampled trial was judged because it looks relevant, and excluded trials share the disease words. Separating them needs criterion-level reasoning.

**Running in the background:** `POST /api/benchmark/run` creates a `benchmark_runs` row and starts an asyncio task; progress is written at most every 2 seconds. The page polls every 3 seconds. A `running` row older than 30 minutes is reported as interrupted (e.g. a redeploy mid-run).

**Tests:** `tests/test_trial_benchmark.py` (metrics, BM25, and a full run with a stubbed judge).

---

### Evaluation System

**Purpose:** Measure and track the accuracy of the extraction agent against annotated ground-truth cases.

**Test cases (`data/eval_cases.json`):** 5 manually annotated cases:
- `eval-001` — NSCLC EGFR+ Stage IIA
- `eval-002` — Triple-Negative Breast Cancer Stage IIIA
- `eval-003` — Colorectal Cancer Stage IV KRAS G12V 2nd Line
- `eval-004` — Melanoma Stage IIIB BRAF V600E Adjuvant
- `eval-005` — NSCLC ALK+ Stage IV Post-Crizotinib

Each case contains a `document` (clinical note text) and a `ground_truth` dict with expected values for all scored fields.

**Scoring (`evaluation/evaluator.py`):**

*Categorical fields* (exact + partial match):
- Score `1.0` if normalized strings match exactly.
- Score `0.5` if one string contains the other (partial credit for "Stage IIIA" vs "IIIA").
- Score `0.0` otherwise.
- Fields scored: Cancer Type, Histologic Subtype, T/N/M Stage, Overall Stage, ECOG Score.

*Biomarker scoring:*
- Build a name→biomarker map from predicted results.
- For each expected biomarker, look up by normalized name.
- Score `1.0` per biomarker if name matched AND status matched exactly, else `0.0`.
- Tracks: matched (with status correctness), missed (not extracted), extra (extracted but not expected).

*Free-text fields (LLM-as-judge):*
- Claude is called with the expected and predicted values and asked to score 0.0–1.0.
- Rubric: 1.0 = semantically identical or clinically equivalent, 0.7 = minor wording difference, 0.5 = partially correct, 0.0 = wrong.
- `max_tokens: 10` — returns only a number.

*Completeness:*
- Fraction of expected non-null fields that the agent actually extracted (not null).

*Aggregate metrics:*
- `average_overall_score` — mean of per-case overall scores.
- `precision` — approximated as `average_overall_score`.
- `recall` — average completeness across cases.
- `f1_score` — harmonic mean of precision and recall.
- `biomarker_accuracy` — mean biomarker score across cases.
- `per_field_accuracy` — per-field mean score across all cases.

---

## Frontend

### Pages

The navigation names the two trial directions by the question each one answers, and uses the same words everywhere:

| Question | Where | Name in the UI |
|---|---|---|
| Which trials could **this patient** join? | Patient page tab (and Quick Analysis tab) | **Matching Trials** |
| Which of **my patients** could join this trial? | Sidebar page | **Trial Screening** |

Each links to the other: every trial card has "Screen all patients for this trial" (`/screening?trial=NCT…`), and every screening candidate links to the patient record. Both use the same card pieces (`components/TrialMatchCard.tsx`: verdict badge, met / not met / unknown counts, to-confirm checklist, criterion list, site badges).

**Sidebar** (`components/Sidebar.tsx`): *Workspace*: Patients, Trial Screening. *Tools*: Quick Analysis, Evaluation. Each item has a one-line description. Every page starts with the shared `PageHeader` (title + one line on what the page is for).

**`/` — Patients (`app/page.tsx`)**
- Patient list with source badge (EHR / Pasted), and status badges for *Matching trials* and *Visit prep*.
- **Sync from EHR** imports the synthetic FHIR cohort; **Add Patient** takes a FHIR file upload or a pasted document (saved). Points to Quick Analysis for trying a document without saving.

**`/patients/[id]` — Patient record (`app/patients/[id]/page.tsx`)**
- Left: extracted summary (diagnosis, staging, biomarkers, treatment history, performance status).
- Tabs: **Matching Trials** (find / find again, region picker), **Visit Prep** (write / write again), **Source Record** (the text every evidence quote comes from). Each tab opens with one line saying what it is for.

**`/screening` — Trial Screening (`app/screening/`)**
- Server `page.tsx` reads `?trial=` and passes it to the client `ScreeningView.tsx`, which opens that trial's latest run.
- **1. Choose a trial**: a suggested trial (grouped by the cancer types on record, US/India filter), a recent screening, or any NCT number via *Look up*.
- **2. See it before screening** (`GET /api/screening/trials/:id`, free): the trial (conditions, treatment, age/sex, sites; summary and eligibility text on demand) and the patients it applies to, each with a one-line summary (age, sex, key biomarkers, ECOG) and a link to their record; the rest are listed as not relevant with the reason.
- **3. Screen N patients** runs the criterion-by-criterion check → ranked candidates with verdict, counts, rationale, to-confirm list and expandable criteria. A trial with a saved run opens straight to its results.
- Selecting a trial updates the URL (`?trial=`), so returning from a patient record comes back to the same trial.

**`/analyze` — Quick Analysis (`app/analyze/`)**
- Try any document without saving: paste (or load a sample) → **Analyze document** → tabs **Extracted Data**, **Matching Trials**, **Visit Prep**, the same outputs a saved patient gets.
- **Save as patient** sends the document *and* the extraction already done to `POST /api/patients`, so saving doesn't pay for a second extraction.
- The former standalone pages redirect here: `/trials` → `/analyze?view=trials`, `/visit-prep` → `/analyze?view=visit-prep`.

**`/evaluation` — Evaluation (`app/evaluation/`)**
Two tabs:
- **Trial matching** (`TrialBenchmark.tsx`): what the benchmark is and where it comes from, Run / Run again with live progress, then NDCG@5 and P@5 bars (OncoAgent vs keyword vs random), kept / ruled-out / evidence / cost stats, the expert-vs-verdict table, and each patient with their trials in OncoAgent's order next to the expert label.
- **Document extraction** (`ExtractionEvaluation.tsx`): `POST /api/evaluate/run` → F1, precision, recall, biomarker accuracy, per-field chart, per-case table.

**Shared components:** `PageHeader`, `SourceBadge`, `ExtractionView` (the extracted-data tabs), `VisitPrepView` (briefing with copy button), `TrialMatchCard` and its parts.

---

### API Client

**`frontend/lib/api.ts`** — single typed API client used across all pages.

Four underlying fetch helpers:
- `get<T>(path)` — basic GET with error throwing.
- `post<T>(path, body)` — POST with 90-second timeout (necessary for trial matching + visit prep which can take 20–40s). Timeout throws a user-readable error.
- `patch<T>(path, body)` — PATCH with 90-second timeout.
- `del(path)` — DELETE, no response body.

All TypeScript types for API responses are defined here: `ExtractionResult`, `TrialMatch`, `TrialMatchResult`, `VisitPrepResult`, `PatientSummary`, `PatientRecord`, `EvaluationReport`, `CaseResult`.

---

## Data Flow

### Creating a patient

```
User pastes document
        │
        ▼
POST /api/patients { document }
        │
        ▼
extraction_agent.py
  └─ keyword guard (_is_oncology_document)
  └─ Claude: document → structured JSON
        │
        ▼
Build label: "NSCLC — Stage IIIA"
        │
        ▼
INSERT into patients (label, document, extraction)
        │
        ▼
Return { id, label, extraction }
        │
        ▼
router.push(/patients/:id)
```

### Running trial matching

```
User clicks "Run Trial Matching"
        │
        ▼
PATCH /api/patients/:id/trials
        │
        ▼
fetch patient extraction from DB
        │
        ▼
trials_fetcher.py
  └─ GET clinicaltrials.gov/api/v2/studies?query.cond=<cancer_type>
  └─ normalize 30 studies → list of trial dicts
  └─ fallback to static JSON if < 5 results
        │
        ▼
trial_matcher.py
  └─ _build_patient_profile(extraction) → natural language string
  └─ slim trial payload (keep only eligibility + key fields)
  └─ AsyncAnthropic: profile × trials → ranked JSON array
  └─ parse + validate JSON
        │
        ▼
UPDATE patients SET trial_matches = <result>
        │
        ▼
Return TrialMatchResult
        │
        ▼
Frontend updates local state, tab shows results
```

---

## Infrastructure

| Component | Service | Notes |
|-----------|---------|-------|
| Backend | Fly.io | Always-on machine (not scaled to zero). Single machine in `iad` region. |
| Frontend | Vercel | Auto-deploys on push to `main`. `NEXT_PUBLIC_API_URL` env var points to Fly.io URL. |
| Database | Supabase | Free tier PostgreSQL. Connection via PgBouncer pooler to handle idle connection drops. |
| AI | Anthropic API | `claude-haiku-5-5` for all agents. API key in Render environment variables + local `.env`. |
| Trial data | ClinicalTrials.gov | v2 API, no auth required. Called at query time (not cached). |

**Environment variables:**
```
ANTHROPIC_API_KEY=...
DATABASE_URL=postgresql+asyncpg://postgres.[ref]:[password]@aws-1-[region].pooler.supabase.com:5432/postgres
ALLOWED_ORIGINS=https://your-frontend.vercel.app,http://localhost:3000
```

---

## Key Technical Decisions

**Why `AsyncAnthropic` for the trial matcher only?**
Trial matching is the slowest operation (~20–40s for 30 trials). Using the synchronous `anthropic.Anthropic` client inside an async FastAPI route blocks the entire event loop for that duration — no other requests can be served on that machine. Switching to `AsyncAnthropic` + `await` lets FastAPI continue handling requests concurrently. The extraction agent and visit prep agent still use the sync client; this is a known gap.

**Why store `extraction` and `trial_matches` as JSONB?**
The extraction schema evolves (new fields, confidence scores, etc.). Using JSONB avoids migrations every time the Claude output schema changes. PostgreSQL JSONB also supports indexing and JSON path queries, which opens the door to filtering patients by biomarker or stage without an ORM migration.

**Why a fallback to static trial data?**
ClinicalTrials.gov is an external dependency with no SLA. If it's slow, rate-limiting, or returns sparse results for a rare cancer type, the app would silently fail. The static `clinical_trials.json` ensures trial matching always has something to work with.

**Why `pool_pre_ping=True`?**
Supabase free tier uses PgBouncer in transaction pooling mode. PgBouncer aggressively closes idle server-side connections. SQLAlchemy's connection pool holds onto connections that PgBouncer has already invalidated. `pool_pre_ping` adds a `SELECT 1` check before each checkout — if the connection is dead, SQLAlchemy discards it and opens a fresh one, transparent to the application.

**Why `load_dotenv()` in `database.py` and not just `main.py`?**
Python executes module-level code at import time. `database.py` reads `DATABASE_URL` from `os.environ` at the module level (when the engine is created). If only `main.py` calls `load_dotenv()`, by the time `database.py` is imported, the env hasn't been populated yet — `DATABASE_URL` reads as an empty string and the engine is created with no connection string, causing a 500 on every DB call.

**Why a 90-second frontend timeout?**
Trial matching involves a live HTTP call to ClinicalTrials.gov, then a Claude API call with up to 3000 tokens of output. End-to-end this can take 30–45 seconds in normal conditions, longer under load. The default browser fetch has no timeout. 90 seconds gives enough headroom while still surfacing genuine hangs to the user.
