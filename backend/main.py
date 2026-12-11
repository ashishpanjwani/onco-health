import json
import os
from datetime import datetime, timezone
from pathlib import Path

from dotenv import load_dotenv

# Must run before any agent imports so the API key is in env when clients are created
load_dotenv()

from fastapi import FastAPI, HTTPException, Depends
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from sqlalchemy import select, delete as sa_delete
from sqlalchemy.ext.asyncio import AsyncSession

from agents.extraction_agent import extract_oncology_data
from agents.trial_matcher import match_trials
from agents.trials_fetcher import DEFAULT_REGION, REGION_QUOTAS, fetch_trials_for_patient
from agents.visit_prep_agent import generate_visit_prep
from database import engine, get_db
from evaluation.evaluator import run_evaluation
from models import Patient, TrialCriteria

app = FastAPI(title="OncoAgent API", version="1.0.0")

_origins = os.environ.get("ALLOWED_ORIGINS", "http://localhost:3000").split(",")

app.add_middleware(
    CORSMiddleware,
    allow_origins=_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

DATA_DIR = Path(__file__).parent / "data"


@app.on_event("startup")
async def create_missing_tables():
    # Creates the trial criteria cache table if it doesn't exist; existing tables are untouched.
    try:
        async with engine.begin() as conn:
            await conn.run_sync(lambda c: TrialCriteria.__table__.create(c, checkfirst=True))
    except Exception as e:
        print(f"Warning: could not create trial_criteria table: {e}")


class DocumentRequest(BaseModel):
    document: str


class ExtractionRequest(BaseModel):
    extraction: dict


class MatchRequest(BaseModel):
    extraction: dict
    document: str | None = None
    region: str = DEFAULT_REGION


class PatientMatchRequest(BaseModel):
    region: str = DEFAULT_REGION


def _check_region(region: str) -> str:
    if region not in REGION_QUOTAS:
        raise HTTPException(status_code=400, detail=f"region must be one of {list(REGION_QUOTAS)}")
    return region


# ── Shared helper ──────────────────────────────────────────────────────────────

async def _get_trials(extraction: dict, region: str) -> list:
    try:
        trials = await fetch_trials_for_patient(extraction, region=region)
    except Exception:
        trials = []
    if len(trials) < 5:
        trials = json.loads((DATA_DIR / "clinical_trials.json").read_text())
    return trials


# ── Document Analysis ──────────────────────────────────────────────────────────

@app.post("/api/analyze")
async def analyze_document(req: DocumentRequest):
    if not req.document.strip():
        raise HTTPException(status_code=400, detail="Document text is required")
    result = await extract_oncology_data(req.document)
    return result


# ── Trial Matching (standalone) ────────────────────────────────────────────────

@app.post("/api/match-trials")
async def match_clinical_trials(req: MatchRequest):
    region = _check_region(req.region)
    trials = await _get_trials(req.extraction, region)
    return await match_trials(req.extraction, trials, document=req.document, region=region)


# ── Visit Prep (standalone) ────────────────────────────────────────────────────

@app.post("/api/visit-prep")
async def create_visit_prep(req: ExtractionRequest):
    return await generate_visit_prep(req.extraction)


# ── Patients ───────────────────────────────────────────────────────────────────

@app.get("/api/patients")
async def list_patients(db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(Patient).order_by(Patient.created_at.desc()))
    patients = result.scalars().all()
    return [
        {
            "id": str(p.id),
            "label": p.label,
            "created_at": p.created_at.isoformat(),
            "has_trial_matches": p.trial_matches is not None,
            "has_visit_prep": p.visit_prep is not None,
        }
        for p in patients
    ]


@app.post("/api/patients")
async def create_patient(req: DocumentRequest, db: AsyncSession = Depends(get_db)):
    if not req.document.strip():
        raise HTTPException(status_code=400, detail="Document text is required")

    extraction = await extract_oncology_data(req.document)
    if extraction.get("error"):
        return extraction

    dx = extraction.get("diagnosis", {})
    stage = extraction.get("staging", {}).get("overall_stage")
    cancer_type = dx.get("primary_cancer_type", "Unknown")
    label = f"{cancer_type} — Stage {stage}" if stage else cancer_type

    patient = Patient(label=label, document=req.document, extraction=extraction)
    db.add(patient)
    await db.commit()
    await db.refresh(patient)
    return {"id": str(patient.id), "label": patient.label, "extraction": patient.extraction}


@app.get("/api/patients/{patient_id}")
async def get_patient(patient_id: str, db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(Patient).where(Patient.id == patient_id))
    patient = result.scalar_one_or_none()
    if not patient:
        raise HTTPException(status_code=404, detail="Patient not found")
    return {
        "id": str(patient.id),
        "label": patient.label,
        "extraction": patient.extraction,
        "trial_matches": patient.trial_matches,
        "visit_prep": patient.visit_prep,
        "created_at": patient.created_at.isoformat(),
    }


@app.patch("/api/patients/{patient_id}/trials")
async def save_trial_matches(
    patient_id: str, req: PatientMatchRequest | None = None, db: AsyncSession = Depends(get_db)
):
    region = _check_region(req.region if req else DEFAULT_REGION)
    result = await db.execute(select(Patient).where(Patient.id == patient_id))
    patient = result.scalar_one_or_none()
    if not patient:
        raise HTTPException(status_code=404, detail="Patient not found")
    trials = await _get_trials(patient.extraction, region)
    trial_result = await match_trials(patient.extraction, trials, document=patient.document, region=region)
    if trial_result.get("error"):
        raise HTTPException(status_code=502, detail=trial_result["error"])
    patient.trial_matches = trial_result
    patient.updated_at = datetime.now(timezone.utc)
    await db.commit()
    return trial_result


@app.patch("/api/patients/{patient_id}/visit-prep")
async def save_visit_prep(patient_id: str, db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(Patient).where(Patient.id == patient_id))
    patient = result.scalar_one_or_none()
    if not patient:
        raise HTTPException(status_code=404, detail="Patient not found")
    prep_result = await generate_visit_prep(patient.extraction)
    patient.visit_prep = prep_result.get("summary", "")
    patient.updated_at = datetime.now(timezone.utc)
    await db.commit()
    return prep_result


@app.delete("/api/patients/{patient_id}")
async def delete_patient(patient_id: str, db: AsyncSession = Depends(get_db)):
    await db.execute(sa_delete(Patient).where(Patient.id == patient_id))
    await db.commit()
    return {"ok": True}


# ── Sample Documents ───────────────────────────────────────────────────────────

@app.get("/api/samples")
async def list_samples():
    sample_dir = DATA_DIR / "sample_docs"
    files = sorted(sample_dir.glob("*.txt"))
    return [{"id": f.stem, "label": f.stem.replace("_", " ").title()} for f in files]


@app.get("/api/samples/{name}")
async def get_sample(name: str):
    sample_path = DATA_DIR / "sample_docs" / f"{name}.txt"
    if not sample_path.exists():
        raise HTTPException(status_code=404, detail="Sample not found")
    return {"text": sample_path.read_text()}


# ── Clinical Trials ────────────────────────────────────────────────────────────

@app.get("/api/trials")
async def list_trials():
    return json.loads((DATA_DIR / "clinical_trials.json").read_text())


# ── Evaluation ─────────────────────────────────────────────────────────────────

@app.post("/api/evaluate/run")
async def run_eval():
    eval_cases = json.loads((DATA_DIR / "eval_cases.json").read_text())
    return await run_evaluation(eval_cases)


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=True)
