# OncoAgent

An agentic AI platform that turns unstructured oncology records into structured clinical intelligence — built to demonstrate how AI can accelerate decision-making in cancer care.

---

## Why

Oncologists spend significant time manually parsing pathology reports, genomic panels, and clinical notes before every patient visit. Critical information — staging, biomarkers, trial eligibility — is buried in free text, leading to delays and cognitive overload. OncoAgent automates this extraction pipeline end-to-end, so clinicians can focus on decisions, not data entry.

---

## What

OncoAgent is a full-stack web app with four core modules:

| Module | What it does |
|---|---|
| **Document Analysis** | Paste any pathology report or clinical note → get structured extraction: diagnosis, TNM staging, biomarkers, treatment history, ECOG status — each with a confidence score |
| **Trial Matching** | The extracted patient profile is matched against 20 clinical trials using AI semantic reasoning → returns top 5 matches with eligibility verdict and criteria breakdown |
| **Visit Prep** | Generates a structured pre-visit oncologist summary: disease status, molecular profile, treatment history, key discussion points, and a pre-visit checklist |
| **Evaluation Dashboard** | Runs the extraction agent against annotated ground-truth cases and reports field-level precision, recall, F1, and an LLM-as-judge score |

---

## How

**Agent Pipeline**

```
Clinical Document
      ↓
Extraction Agent       →  Structured JSON (diagnosis, staging, biomarkers, treatments)
      ↓                         ↓                        ↓
  Evaluator            Trial Matcher Agent       Visit Prep Agent
(F1 / accuracy)        (top 5 trial matches)    (oncologist summary)
```

Every agent is a Claude API call with a carefully structured prompt. No vector database — Claude handles semantic trial matching directly from the patient profile.

**Non-oncology guard:** A zero-latency keyword classifier rejects off-domain documents (e.g. cardiology notes) before any API call is made.

**Stack**

- **Frontend:** Next.js 16 · Tailwind CSS v4 · shadcn/ui
- **Backend:** Python FastAPI · Anthropic Claude API
- **Deployment:** Vercel (frontend) · Render (backend)
- **Data:** Synthetic oncology records covering NSCLC, Breast, Colorectal, and Melanoma

---

## Running Locally

**Backend**
```bash
cd backend
python3 -m venv venv && source venv/bin/activate
pip install -r requirements.txt
cp .env.example .env          # add your ANTHROPIC_API_KEY
uvicorn main:app --reload
```

**Frontend**
```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:3000`.
