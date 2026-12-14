# OncoAgent

OncoAgent helps find cancer patients who could join a clinical trial. It checks each patient against every eligibility rule of a trial, shows the line in the patient's record that supports each answer, and then tracks each likely patient from "flagged" to "enrolled".

**Live demo:** https://onco-health.vercel.app

> OncoAgent is a prototype. All patients are synthetic (made up), and its answers are a first pass for a person to confirm, not a clinical decision.

---

## The problem

Clinical trials are how new cancer treatments get tested, but most adult cancer patients never join one, and many trials struggle to find enough patients. A big reason is that finding eligible patients is slow, manual work. A trial can have dozens of eligibility rules (cancer type, stage, gene mutations, past treatments, blood test limits, and more). Someone has to read those rules and compare them against each patient's records by hand.

OncoAgent does that first pass automatically, explains every answer, and keeps doing it as new patients arrive and trials change.

## Who it is for

- **Trial coordinators** at a hospital, whose question is: *"Which of my patients could join this trial?"*
- **Oncologists**, whose question is: *"Which trials could this patient join?"*

The app answers both questions with the same rule-by-rule check, run in opposite directions.

---

## What you can do

### Patients
- **Sync from EHR** loads 25 synthetic patients the way a hospital's records system would send them, in **FHIR** (the standard format for health records in the US). They have lung (9), breast (8) or colorectal (8) cancer.
- **Add Patient** lets you upload one FHIR file or paste a clinical document such as a pathology report.
- Each patient shows a badge for where their record came from: **EHR** or **Pasted**.

### A patient's page
- **Summary:** diagnosis, stage, biomarkers (gene and protein test results), treatment history and performance status (ECOG, a 0–5 score of how well the patient manages daily activities).
- **Matching Trials:** the top 5 trials for this patient, with sites in the US, India or both. Each trial shows a verdict, the check of every rule, and what still needs confirming. From here you can **track the patient as a candidate** for a trial, or **screen all patients** for that trial.
- **Visit Prep:** a one-page briefing for the doctor before an appointment. It covers disease status, test results, treatment so far, points to discuss, and tests or referrals to order.
- **Source Record:** the full text that every evidence quote comes from.

### Trial Screening
This is the coordinator's main screen. It covers lung, breast and colorectal cancer, the cancer types among the synthetic patients.
1. **Choose a trial.** Pick from suggested open trials for your patients' cancer types (US, India, or both), from your recent screenings, or type any trial number (NCT ID).
2. **See it before anything is checked.** The trial's details, which patients it could apply to, and which patients don't fit and why (different cancer type, or outside the age or sex limits). This step uses no AI and costs nothing.
3. **Screen.** Each relevant patient is checked against every rule and the patients are ranked. Likely and potentially eligible patients are added to **Candidates** automatically.

You can also **watch** a recruiting trial, so it keeps being checked automatically (see [Automatic checks](#automatic-checks)). The **Updates** list on this page shows what those checks found, and the sidebar shows how many updates are unread.

### Candidates
Every patient flagged for a trial goes into a simple pipeline:

**New → Reviewing → Referred → Consented → Enrolled**

- A candidate can also be closed as **Screen failed** (didn't pass the trial's own screening) or **Not pursued**. Closing always needs a reason.
- Every step is dated and can carry a note, so there is a history for each patient and trial.
- The top of the page counts how many patients are at each stage. That is the number a trial sponsor cares about.
- The sidebar shows how many new candidates are waiting for review.

### Quick Analysis
Paste any clinical document to try the app without saving anything: the extracted data, matching trials and visit prep. You can then save it as a patient. Ten sample documents are included (lung, breast, colorectal, melanoma, ovarian, prostate, pancreatic, leukemia and brain cancer). Documents that aren't about cancer are rejected before any AI is used.

---

## How the trial check works

**Finding trials for a patient (Matching Trials):**
1. Open trials (recruiting, not yet recruiting, or enrolling by invitation) for the patient's cancer type are fetched live from [ClinicalTrials.gov](https://clinicaltrials.gov). By default that's up to 20 with US sites plus 15 with Indian sites, or 30 for one country if you pick "US only" or "India only".
2. Trials the patient can't join because of age or sex are dropped. No AI is used for this.
3. The AI picks the 8 trials most worth a detailed check.
4. Each trial's eligibility text is split into individual rules. This is done once per trial and saved, and redone only if the trial's text changes.
5. The AI checks the patient against every rule. Each rule comes back as **met**, **not met** or **unknown**, with a quote from the patient's record and, for unknown rules, what would settle it (for example "Get a kidney function test from the last 14 days").
6. Every quote is checked word for word against the record. A quote that can't be found there is not shown.
7. Each trial gets a verdict and a score, and the top 5 are returned. When two trials fit about equally well, the one with US sites comes first.

**Finding patients for a trial (Trial Screening)** uses the same steps 4–6 in the other direction. Patients are first filtered by cancer type, age and sex for free, then each remaining patient is checked against the trial's rules.

**How the verdict is decided:**
- **Likely Ineligible:** at least one rule is not met.
- **Likely Eligible:** no rule is not met, and all the important rules are met (diagnosis, stage, biomarkers, prior treatment, performance status), including at least one about the disease itself.
- **Potentially Eligible:** everything else, usually because some important rules are still unknown.
- **Score:** the share of rules met, with unknown rules counting half.

If ClinicalTrials.gov can't be reached, or returns fewer than 5 trials, Matching Trials falls back to a built-in list of 20 trials.

---

## Automatic checks

Two scheduled jobs run on GitHub Actions:

- **Daily trial monitoring** (once a day; scheduled for 11:00 UTC, but GitHub sometimes runs scheduled jobs hours late):
  - re-reads every watched trial on ClinicalTrials.gov. If a trial stops recruiting, monitoring stops and an update is posted. If its eligibility rules change, an update is posted and every relevant patient is checked again;
  - looks for **new treatment trials**: first posted in the last 7 days, open, testing a drug, biologic, radiation, procedure or device, for patients (not healthy volunteers), with a site in the US or India, and fitting at least one of your patients by cancer type, age and sex. Each new trial is announced once, at most 5 per cancer type per day.
- **Keep the server awake:** a quick request every 14 minutes from about 07:30 to 00:30 India time, because the free backend host sleeps after 15 idle minutes (see [Limitations](#limitations)).

Watched trials are also checked whenever patients are added or updated.

---

## What it saves

Everything is stored in a PostgreSQL database:

| What | Details |
|---|---|
| Patients | The record text, the extracted data, their latest matching trials and visit prep |
| Screening runs | Every screening of a trial: each patient's verdict, score, rule-by-rule results with quotes, and stats. The app shows the latest run per trial; older runs are kept. |
| Candidates | Each patient–trial pair in the pipeline, its stage and its dated history |
| Trial rules | Each trial's eligibility text split into rules, so it isn't redone every time |
| Watched trials, updates | What is being monitored, and what the checks found |

**Keeping AI costs down:** when a trial is screened again, a patient whose record and the trial's rules haven't changed keeps their earlier result, so only new or changed patients use the AI. If nothing changed, nothing is spent. Every AI call uses Claude Haiku 5.5, Anthropic's lowest-cost current model.

---

## Where the data comes from

- **Patients:** generated with [Synthea](https://github.com/synthetichealth/synthea), a free tool that creates realistic synthetic patient records. Synthea doesn't model some cancer details, so biomarkers, staging, pathology reports and clinic notes were filled in at realistic rates. Everything added is labelled as synthetic inside the records. No real patient data is used anywhere.
- **Trials:** live from ClinicalTrials.gov, the US government's public registry, which also lists trials with sites in India.

---

## Limitations

- **Synthetic data only.** It has not been tested on real patient records.
- **A first pass, not a decision.** The AI can be wrong. Every verdict is meant to be reviewed by a person, which is why each answer comes with evidence and a "to confirm" list.
- **No login.** Anyone with the link can see the synthetic patients, move candidates and start AI checks.
- **Indian trial coverage is partial.** Only trials listed on ClinicalTrials.gov are included. Trials registered only in India's own registry (CTRI) are not.
- **Trial Screening covers lung, breast and colorectal cancer.** Matching Trials for a single patient works for any cancer type.
- **Free hosting.** The backend sleeps when idle and takes up to a minute to wake. The site shows *"Waking up the server…"* when that happens. The free database pauses after about a week without any use.

---

## Tech stack

- **Frontend:** Next.js 16, Tailwind CSS v4, shadcn/ui. Hosted on Vercel.
- **Backend:** Python, FastAPI, SQLAlchemy (async). Hosted on Render.
- **Database:** PostgreSQL on Supabase.
- **AI:** Anthropic Claude API (Claude Haiku 5.5).
- **Trial data:** ClinicalTrials.gov API v2.
- **Scheduled jobs:** GitHub Actions.

---

## Running it locally

You need Python 3, Node.js, a PostgreSQL database and an Anthropic API key.

**Backend**
```bash
cd backend
python3 -m venv venv && source venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
uvicorn main:app --reload
```

Settings for `backend/.env`:

| Variable | What it is |
|---|---|
| `ANTHROPIC_API_KEY` | Your Anthropic API key (used for all AI calls) |
| `DATABASE_URL` | Your Postgres database, in the form `postgresql+asyncpg://user:password@host:5432/dbname` |
| `ALLOWED_ORIGINS` | Optional. Which websites may call the API. Defaults to `http://localhost:3000` |

The database tables are created automatically when the backend starts. Run the tests with `python -m unittest discover tests`.

**Frontend**
```bash
cd frontend
npm install
npm run dev
```

The frontend calls `http://localhost:8000` unless you set `NEXT_PUBLIC_API_URL`. Open http://localhost:3000, then click **Sync from EHR** on the Patients page to load the synthetic patients.

---

## Project layout

```
backend/
  main.py            API routes
  monitoring.py      Candidate pipeline and automatic trial checks
  agents/            Trial fetching, rule splitting, rule checking, screening, extraction, visit prep
  ehr/               FHIR import
  data/ehr_cohort/   The 25 synthetic patient records
  data/sample_docs/  Sample clinical documents for Quick Analysis
  tests/             Unit tests
frontend/
  app/               Pages: Patients, patient record, Trial Screening, Candidates, Quick Analysis
  components/        Shared parts (trial cards, stage badges, sidebar)
.github/workflows/   Daily trial monitoring and keep-awake jobs
```

## More detail

- [OVERVIEW.md](OVERVIEW.md): the product and how it's used, in plain language
- [ARCHITECTURE.md](ARCHITECTURE.md): the API, AI steps, database and frontend in technical detail
