# OncoAgent: Overview

OncoAgent is an AI assistant for oncologists (cancer doctors). It reads messy, free-text cancer records, such as pathology reports, genomic test results and clinic notes, and turns them into organized clinical information. It then uses that information to find suitable clinical trials and to write a briefing before the patient's visit.

> This is a demo project. It runs on synthetic (made-up) patient records and is not meant for real clinical use.

---

## The problem it solves

Before every appointment, an oncologist has to dig through long, unstructured documents to answer basic questions:

- What cancer does this patient have, and what stage is it?
- Which biomarkers (for example EGFR, BRAF, PD-L1) have been tested, and what did they show?
- Which treatments have they already had, and how did they respond?
- Are there any clinical trials they might qualify for?

That information is scattered through free text, so finding it is slow and tiring. OncoAgent does the reading and organizing so the doctor can spend their time on decisions.

---

## What it does

### 1. Reads a clinical document and extracts the key facts
You paste in a pathology report or clinic note. The **Extraction Agent** returns structured data:

- **Diagnosis**: cancer type, subtype, location, date of diagnosis
- **Staging**: TNM stage (tumor, node, metastasis) and overall stage
- **Biomarkers**: each marker with its status, variant and test method
- **Treatment history**: drugs, line of therapy, dates, response
- **Performance status**: ECOG score (how well the patient manages daily activities)
- **Metastatic sites and major comorbidities**

Each field gets a **confidence score**: high when the document states it directly, lower when it was inferred or the text is ambiguous.

Documents that aren't about cancer, such as a cardiology note, are rejected right away by a simple keyword check, without spending an AI call.

### 2. Matches the patient to clinical trials
The **Trial Matcher** fetches currently recruiting trials for the patient's cancer type from **ClinicalTrials.gov**, then has Claude compare the patient's profile with each trial's eligibility criteria. It returns the **top 5 trials**, each with:

- A verdict: *Likely Eligible*, *Potentially Eligible* or *Likely Ineligible*
- A match score from 0 to 1
- Which criteria the patient meets, and which they don't meet or still need checking
- A short explanation in clinical terms

If ClinicalTrials.gov is unavailable or returns too few results, the matcher falls back to a built-in set of 20 trials.

### 3. Writes a visit-prep briefing
The **Visit Prep Agent** produces a one-page pre-visit summary for the oncologist with these sections:

- Patient overview and disease status
- Molecular profile (biomarker table)
- Treatment summary
- Performance status and comorbidities
- **Key discussion points** for the appointment
- **Pre-visit checklist** (labs, imaging, referrals to order)

---

### 2b. Screens the whole patient list for one trial
The **Trial Screening** page works the other way round, the way a trial-site coordinator does: pick an open trial, and OncoAgent checks every relevant patient against it, criterion by criterion, then ranks the candidates. Patients with a different cancer type are skipped without spending an AI call. Each candidate comes with the evidence for each criterion and a checklist of what still needs confirming.

### 2c. Tracks each candidate to enrollment
Likely and potentially eligible patients are added to **Candidates** as *New*. The coordinator moves each one through **Reviewing → Referred → Consented → Enrolled**, or closes it as *Screen failed* or *Not pursued* with a reason. Every step is dated and can carry a note, and the page shows the funnel: how many patients are at each stage. A patient can also be tracked straight from their Matching Trials.

### 2d. Keeps watching trials
A coordinator can **watch** a trial. From then on:
- every new or updated patient is screened against it automatically, and any new candidates are announced;
- once a day the trial is re-checked on ClinicalTrials.gov: if it stops recruiting, monitoring stops and that's announced; if its eligibility criteria change, every relevant patient is screened again;
- new treatment trials (first posted on ClinicalTrials.gov in the past week, with US or India sites) for the cancer types among your patients are announced, with how many patients they could apply to.

Screening only spends an AI call on patients whose record (or the trial's criteria) changed since their last check, so the daily check costs nothing when nothing has changed.

### Where patients come from
In a real clinic, patient data comes from the hospital's records system, not from pasted reports. OncoAgent imports records in **FHIR**, the standard format for health records in the US: **Sync from EHR** loads 25 synthetic cancer patients (lung, breast and colorectal) generated with Synthea and filled in with realistic biomarkers, staging, pathology reports and clinic notes. A single FHIR file can also be uploaded. Pasting a document still works for quick tests.

## How it's used

The app is organized around two questions, which run the same criterion-by-criterion check in opposite directions:

- **"Which trials could this patient join?"** Open a patient from **Patients** and use the **Matching Trials** tab. This is the treating oncologist's view.
- **"Which of my patients could join this trial?"** Use **Trial Screening**. This is the trial coordinator's view.
- **"Where does each flagged patient stand?"** Use **Candidates**: the pipeline from flagged to enrolled.

Each links to the other: a trial in a patient's Matching Trials can be screened against all patients in one click, and every screening candidate links back to the patient.

A typical flow:
1. **Load patients**: on **Patients**, click **Sync from EHR** (or **Add Patient** to upload a FHIR record or paste a document).
2. **Screen a trial**: on **Trial Screening**, pick an open trial and review the ranked candidates, their evidence and what still needs confirming. Click **Watch this trial** to keep screening new patients automatically.
3. **Work the pipeline**: on **Candidates**, review each new candidate and move them through referral, consent and enrollment.
4. **Look at one patient**: their page shows the extracted summary, **Matching Trials**, **Visit Prep** and the **Source Record** behind every evidence quote.

**Quick Analysis** tries OncoAgent on any document without saving it (extracted data, matching trials, visit prep), with a button to save it as a patient.

## How it works (in brief)

```
Clinical document (free text)
          │
          ▼
  Extraction Agent ──► structured patient data ──► saved in database
          │
          ├──► Trial Matcher   (ClinicalTrials.gov + Claude) ──► top 5 trials
          └──► Visit Prep Agent (Claude) ──► pre-visit briefing
```

Each agent is a single Claude API call (model `claude-haiku-5-5`, chosen for cost: about 30x cheaper than Sonnet 4.6) with a carefully designed prompt. There is no vector database: Claude reasons over the trial eligibility text directly.

| Part | Technology | Hosted on |
|---|---|---|
| Frontend | Next.js, Tailwind CSS, shadcn/ui | Vercel |
| Backend | Python, FastAPI | Render (free tier) |
| Database | PostgreSQL | Supabase (free tier) |
| AI | Anthropic Claude API | — |
| Trial data | ClinicalTrials.gov v2 API | — |

**Cancer types covered by the sample records:** lung (EGFR+ and ALK+ NSCLC), triple-negative breast, colorectal (KRAS), melanoma (BRAF V600E), ovarian (BRCA1), prostate (castration-resistant), pancreatic (KRAS G12C), chronic myeloid leukemia in blast crisis, and glioblastoma.

---

## Operational notes

- **Render free tier** puts the backend to sleep after 15 idle minutes; waking takes 30–60 seconds. A scheduled GitHub Action (`.github/workflows/keep-awake.yml`) pings it every 14 minutes from 07:30 to 00:30 India time (about 530 of Render's 750 free hours a month), so it's slow only on the first visit at night. When a request is slow because the server is waking, the site says so ("Waking up the server…"); normal loads never show that message.
- **Daily monitoring** runs from a scheduled GitHub Action (`.github/workflows/daily-monitor.yml`, 11:00 UTC) that wakes the backend and calls `POST /api/monitor/run`. GitHub disables scheduled workflows after 60 days without commits; re-enable it from the repository's Actions tab.
- **Supabase free tier** pauses the database after about a week without activity. When that happens, everything that needs patient data fails, including the patient list on the home page. Tools that don't use the database still work. Restore the project from the Supabase dashboard to fix it.

---

## Further reading

- [README.md](README.md): quick start and how to run it locally
- [ARCHITECTURE.md](ARCHITECTURE.md): full technical design (API endpoints, agent prompts, database schema, scoring details)
