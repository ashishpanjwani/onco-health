# OncoAgent

AI-assisted clinical trial matching for oncology. OncoAgent finds which patients could join which trials, shows the evidence for every eligibility criterion, and tracks each candidate from first flag to enrollment.

**Live demo:** https://onco-health.vercel.app (synthetic patients only)

---

## Why

Most adult cancer patients never join a clinical trial, and many trials struggle to enroll enough patients. Finding eligible patients is slow manual work: a coordinator reads long eligibility criteria and compares them against each patient's records by hand. Eligible patients are missed, and trials run late.

OncoAgent does the first pass automatically and keeps doing it as patients and trials change, so coordinators spend their time on the patients most likely to qualify.

---

## What it does

| | |
|---|---|
| **Trial Screening** | Pick a recruiting trial (US and/or India sites) and see which patients it applies to before spending anything. Then screen them: each patient is checked against every eligibility criterion, with a quote from their record as evidence, and ranked as likely eligible, potentially eligible or likely ineligible. Each result lists what still needs confirming. |
| **Watched trials** | Watch a trial and new or updated patients are screened against it automatically. A daily check re-reads each watched trial on ClinicalTrials.gov, flags changed criteria and closed trials, and announces newly opened trials for your patients' cancer types. |
| **Candidates** | Every flagged patient goes into a pipeline: New → Reviewing → Referred → Consented → Enrolled, or closed as screen failed / not pursued with a reason. Each step is dated and can carry a note, and the page shows the funnel. |
| **Patients** | Records arrive from the hospital EHR in FHIR format (25 synthetic patients via **Sync from EHR**), or as an uploaded FHIR file or pasted report. Each patient's page shows **Matching Trials** (the reverse direction: trials for this patient), a **Visit Prep** briefing, and the **Source Record** behind every evidence quote. |
| **Quick Analysis** | Try any clinical document without saving it: extracted data, matching trials and visit prep. |

---

## How it works

```
Patient records (FHIR / document)          ClinicalTrials.gov (live)
              │                                       │
              │                         Eligibility text split into
              │                         individual criteria (cached)
              ▼                                       ▼
   Quick filter: cancer type, age, sex  (free, no AI call)
              │
              ▼
   Claude checks each criterion → satisfied / violated / unknown + evidence quote
              │
              ▼
   Evidence verified against the record → score → ranked candidates
              │
              ├──► Candidates pipeline (flagged → enrolled)
              └──► Watched trials: re-screened on every patient change and daily
```

- **Cost control:** a patient whose record and the trial's criteria haven't changed keeps their earlier result, so repeat screenings and the daily check only spend AI calls on what changed. All AI calls use Claude Haiku 5.5.
- **Trust:** every verdict is broken down by criterion, and evidence quotes are checked word for word against the patient's record. Unsupported quotes are dropped.
- **Synthetic data:** patients are generated with [Synthea](https://github.com/synthetichealth/synthea) and filled in with realistic biomarkers, staging, pathology reports and clinic notes. Added data is tagged as synthetic in the FHIR records.

**Stack**

- **Frontend:** Next.js 16 · Tailwind CSS v4 · shadcn/ui, on Vercel
- **Backend:** Python FastAPI · Anthropic Claude API, on Render
- **Database:** PostgreSQL on Supabase
- **Scheduling:** GitHub Actions (daily monitoring, `.github/workflows/daily-monitor.yml`)

---

## Running locally

**Backend**
```bash
cd backend
python3 -m venv venv && source venv/bin/activate
pip install -r requirements.txt
cp .env.example .env   # set ANTHROPIC_API_KEY, and add DATABASE_URL (postgresql+asyncpg://...)
uvicorn main:app --reload
```
Tables are created on startup. Run the tests with `python -m unittest discover tests`.

**Frontend**
```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:3000`, then click **Sync from EHR** on the Patients page to load the synthetic patients.

---

## More

- [OVERVIEW.md](OVERVIEW.md): what the product does and how it's used, in plain language
- [ARCHITECTURE.md](ARCHITECTURE.md): API, agents, database, monitoring and frontend in detail

OncoAgent is a prototype. It runs on synthetic data and is not for clinical use.
