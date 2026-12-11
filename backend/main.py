import asyncio
import json
import os
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

from dotenv import load_dotenv

# Must run before any agent imports so the API key is in env when clients are created
load_dotenv()

import re
import time

from fastapi import FastAPI, HTTPException, Depends, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from sqlalchemy import select, text, delete as sa_delete
from sqlalchemy.ext.asyncio import AsyncSession

from agents.extraction_agent import extract_oncology_data
from agents.llm import LLMError
from agents.screening import cancer_key, fetch_trial, patient_row, screen_patients, split_patients
from agents.trial_matcher import match_trials
from agents.trials_fetcher import DEFAULT_REGION, REGION_QUOTAS, fetch_trials_for_patient
from agents.visit_prep_agent import generate_visit_prep
from database import AsyncSessionLocal, engine, get_db
from ehr.importer import FHIRImportError, import_bundle
from ehr.trim import trim_bundle
from evaluation.evaluator import run_evaluation
from evaluation.trial_benchmark import run_benchmark
from models import Patient, ScreeningRun, TrialCriteria, BenchmarkRun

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
    # Additive schema changes only: new tables and new nullable/defaulted columns. Existing data is untouched.
    try:
        async with engine.begin() as conn:
            for table in (TrialCriteria.__table__, ScreeningRun.__table__, BenchmarkRun.__table__):
                await conn.run_sync(lambda c, t=table: t.create(c, checkfirst=True))
            for ddl in (
                "ALTER TABLE patients ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'document'",
                "ALTER TABLE patients ADD COLUMN IF NOT EXISTS external_id TEXT UNIQUE",
                "ALTER TABLE patients ADD COLUMN IF NOT EXISTS display_name TEXT",
            ):
                await conn.execute(text(ddl))
    except Exception as e:
        print(f"Warning: schema update failed: {e}")


class DocumentRequest(BaseModel):
    document: str


class CreatePatientRequest(BaseModel):
    document: str
    # Already-extracted data (from Quick Analysis), so saving doesn't pay for a second extraction.
    extraction: dict | None = None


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
            "display_name": p.display_name,
            "source": p.source,
            "created_at": p.created_at.isoformat(),
            "has_trial_matches": p.trial_matches is not None,
            "has_visit_prep": p.visit_prep is not None,
        }
        for p in patients
    ]


@app.post("/api/patients")
async def create_patient(req: CreatePatientRequest, db: AsyncSession = Depends(get_db)):
    if not req.document.strip():
        raise HTTPException(status_code=400, detail="Document text is required")

    usable = req.extraction and not req.extraction.get("error") and isinstance(req.extraction.get("diagnosis"), dict)
    extraction = req.extraction if usable else await extract_oncology_data(req.document)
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
        "display_name": patient.display_name,
        "source": patient.source,
        "document": patient.document,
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

# ── Trial-matching benchmark (TREC Clinical Trials) ───────────────────────────

BENCHMARK_FILE = DATA_DIR / "benchmark" / "trec_ct_oncology.json"
STALE_RUN = timedelta(minutes=30)   # a "running" row older than this was interrupted (e.g. a redeploy)
_benchmark_tasks: set = set()       # keep references so background runs aren't garbage-collected


def _benchmark_dataset() -> dict:
    if not BENCHMARK_FILE.exists():
        raise HTTPException(status_code=404, detail="Benchmark data not found. Run: python -m scripts.build_benchmark")
    return json.loads(BENCHMARK_FILE.read_text())


def _run_view(run: BenchmarkRun, full: bool) -> dict:
    status = run.status
    if status == "running" and datetime.now(timezone.utc) - run.created_at > STALE_RUN:
        status = "failed"
    out = {"id": str(run.id), "status": status, "progress": run.progress, "error": run.error or (
        "Interrupted (the server restarted during the run)" if status != run.status else None),
        "created_at": run.created_at.isoformat(),
        "finished_at": run.finished_at.isoformat() if run.finished_at else None}
    if run.results:
        out["results"] = run.results if full else {"summary": run.results["summary"]}
    return out


@app.get("/api/benchmark")
async def benchmark_info(db: AsyncSession = Depends(get_db)):
    """The benchmark dataset (what it is, where it comes from) and the latest run."""
    d = _benchmark_dataset()
    labels = [c["label"] for t in d["topics"] for c in t["candidates"]]
    latest = (await db.execute(select(BenchmarkRun).order_by(BenchmarkRun.created_at.desc()).limit(1))).scalar_one_or_none()
    return {
        "dataset": {
            "name": d["name"], "description": d["description"], "note": d["note"], "sources": d["sources"],
            "sampling": d["sampling"], "topics": len(d["topics"]), "pairs": len(labels),
            "labels": {"eligible": labels.count(2), "excluded": labels.count(1), "not_relevant": labels.count(0)},
        },
        "latest": _run_view(latest, full=True) if latest else None,
    }


async def _execute_benchmark(run_id: uuid.UUID):
    async def save(**fields):
        async with AsyncSessionLocal() as s:
            run = await s.get(BenchmarkRun, run_id)
            for k, v in fields.items():
                setattr(run, k, v)
            await s.commit()

    last = 0.0

    async def progress(p: dict):
        nonlocal last
        if time.monotonic() - last > 2 or p["done"] == p["total"]:  # don't write to the DB on every pair
            last = time.monotonic()
            await save(progress=p)

    try:
        results = await run_benchmark(_benchmark_dataset(), progress)
        await save(status="done", results=results, finished_at=datetime.now(timezone.utc))
    except Exception as e:
        await save(status="failed", error=str(e)[:500], finished_at=datetime.now(timezone.utc))


@app.post("/api/benchmark/run")
async def start_benchmark(db: AsyncSession = Depends(get_db)):
    """Start a benchmark run in the background (~150 Haiku checks, about $0.50). Poll GET /api/benchmark/runs/{id}."""
    _benchmark_dataset()
    running = (await db.execute(
        select(BenchmarkRun).where(BenchmarkRun.status == "running",
                                   BenchmarkRun.created_at > datetime.now(timezone.utc) - STALE_RUN)
    )).scalar_one_or_none()
    if running:
        raise HTTPException(status_code=409, detail="A benchmark run is already in progress")
    run = BenchmarkRun(status="running", progress={"phase": "Starting", "done": 0, "total": 0})
    db.add(run)
    await db.commit()
    await db.refresh(run)
    task = asyncio.create_task(_execute_benchmark(run.id))
    _benchmark_tasks.add(task)
    task.add_done_callback(_benchmark_tasks.discard)
    return _run_view(run, full=False)


@app.get("/api/benchmark/runs/{run_id}")
async def get_benchmark_run(run_id: str, db: AsyncSession = Depends(get_db)):
    try:
        run = await db.get(BenchmarkRun, uuid.UUID(run_id))
    except ValueError:
        run = None
    if not run:
        raise HTTPException(status_code=404, detail="Benchmark run not found")
    return _run_view(run, full=True)


@app.post("/api/evaluate/run")
async def run_eval():
    eval_cases = json.loads((DATA_DIR / "eval_cases.json").read_text())
    return await run_evaluation(eval_cases)


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=True)


# ── EHR import (FHIR) ──────────────────────────────────────────────────────────

COHORT_DIR = DATA_DIR / "ehr_cohort"


async def _upsert_imported(db: AsyncSession, imported: dict) -> tuple[Patient, bool]:
    """Create or update a patient from an imported FHIR record, keyed by its FHIR patient id."""
    existing = (await db.execute(select(Patient).where(Patient.external_id == imported["external_id"]))).scalar_one_or_none()
    if existing:
        changed = existing.document != imported["chart"]
        if changed:
            existing.document = imported["chart"]
            existing.extraction = imported["extraction"]
            existing.label = imported["label"]
            existing.trial_matches = None  # results were based on the old record
            existing.updated_at = datetime.now(timezone.utc)
        existing.display_name = imported["name"]
        return existing, False
    patient = Patient(
        label=imported["label"], document=imported["chart"], extraction=imported["extraction"],
        source="fhir", external_id=imported["external_id"], display_name=imported["name"],
    )
    db.add(patient)
    return patient, True


@app.post("/api/ehr/sync")
async def sync_ehr(db: AsyncSession = Depends(get_db)):
    """Simulates the nightly sync from a hospital EHR: imports the synthetic FHIR cohort."""
    files = sorted(COHORT_DIR.glob("*.json"))
    if not files:
        raise HTTPException(status_code=404, detail="No EHR cohort found on the server")
    created = updated = 0
    errors = []
    for f in files:
        try:
            imported = import_bundle(json.loads(f.read_text()))
        except (FHIRImportError, json.JSONDecodeError) as e:
            errors.append(f"{f.name}: {e}")
            continue
        _, is_new = await _upsert_imported(db, imported)
        created += is_new
        updated += not is_new
    await db.commit()
    return {"records": len(files), "created": created, "already_present": updated, "errors": errors}


@app.post("/api/patients/import-fhir")
async def import_fhir(request: Request, db: AsyncSession = Depends(get_db)):
    try:
        bundle = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Body must be a FHIR Bundle in JSON")
    try:
        if len(bundle.get("entry", [])) > 1500:  # raw Synthea export: keep the clinically relevant part
            bundle = trim_bundle(bundle)
        imported = import_bundle(bundle)
    except (FHIRImportError, StopIteration, AttributeError) as e:
        raise HTTPException(status_code=422, detail=f"Could not import this FHIR record: {e}")
    patient, _ = await _upsert_imported(db, imported)
    await db.commit()
    await db.refresh(patient)
    return {"id": str(patient.id), "label": patient.label, "extraction": patient.extraction}


# ── Coordinator screening ──────────────────────────────────────────────────────

_suggest_cache: dict[str, tuple[float, list]] = {}


@app.get("/api/screening/suggested-trials")
async def suggested_trials(region: str = DEFAULT_REGION, db: AsyncSession = Depends(get_db)):
    """Recruiting trials for the cancer types present in the patient list."""
    region = _check_region(region)
    rows = (await db.execute(select(Patient.extraction))).scalars().all()
    patient_counts: dict[str, int] = {}
    names: dict[str, str] = {}
    for ex in rows:
        ct = (ex or {}).get("diagnosis", {}).get("primary_cancer_type", "")
        key = cancer_key(ct)
        if key:
            patient_counts[key] = patient_counts.get(key, 0) + 1
            names.setdefault(key, ct)

    cache_key = f"{region}:{','.join(sorted(patient_counts))}"
    cached = _suggest_cache.get(cache_key)
    if cached and time.monotonic() - cached[0] < 3600:
        groups = cached[1]
    else:
        groups = []
        for key, ct in names.items():
            try:
                trials = await fetch_trials_for_patient({"diagnosis": {"primary_cancer_type": ct}}, region=region)
            except Exception:
                trials = []
            groups.append({"cancer": key, "trials": [
                {k: t.get(k) for k in ("trial_id", "title", "phase", "status", "us_sites", "india_sites", "total_sites")}
                for t in trials[:15]
            ]})
        _suggest_cache[cache_key] = (time.monotonic(), groups)
    return [g | {"patients": patient_counts.get(g["cancer"], 0)} for g in groups]


class ScreeningRequest(BaseModel):
    trial_id: str


def _run_summary(run: ScreeningRun, full: bool) -> dict:
    out = {"id": str(run.id), "trial_id": run.trial_id, "trial": run.trial, "stats": run.stats,
           "created_at": run.created_at.isoformat()}
    if full:
        out["results"] = run.results
    return out


async def _load_trial(trial_id: str) -> dict:
    trial_id = trial_id.strip().upper()
    if not re.fullmatch(r"NCT\d{8}", trial_id):
        raise HTTPException(status_code=400, detail="Enter a ClinicalTrials.gov ID, e.g. NCT04035486")
    try:
        return await fetch_trial(trial_id)
    except LookupError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except Exception:
        raise HTTPException(status_code=502, detail="Could not reach ClinicalTrials.gov")


async def _all_patients(db: AsyncSession) -> list[dict]:
    rows = (await db.execute(select(Patient).order_by(Patient.created_at.desc()))).scalars().all()
    return [{"id": str(p.id), "label": p.label, "display_name": p.display_name, "source": p.source,
             "document": p.document, "extraction": p.extraction} for p in rows]


@app.get("/api/screening/trials/{trial_id}")
async def preview_trial(trial_id: str, db: AsyncSession = Depends(get_db)):
    """A trial's details and which patients a screening run would check. No AI call, so it costs nothing."""
    trial = await _load_trial(trial_id)
    to_check, skipped = split_patients(trial, await _all_patients(db))
    last = (await db.execute(
        select(ScreeningRun).where(ScreeningRun.trial_id == trial["trial_id"]).order_by(ScreeningRun.created_at.desc()).limit(1)
    )).scalar_one_or_none()
    return {
        "trial": trial,
        "to_check": [patient_row(p) for p in to_check],
        "not_relevant": skipped,
        "last_run_at": last.created_at.isoformat() if last else None,
    }


@app.post("/api/screening/run")
async def run_screening(req: ScreeningRequest, db: AsyncSession = Depends(get_db)):
    trial = await _load_trial(req.trial_id)
    trial_id = trial["trial_id"]
    patients = await _all_patients(db)
    try:
        outcome = await screen_patients(trial, patients)
    except LLMError as e:
        raise HTTPException(status_code=502, detail=str(e))

    trial_info = {k: trial.get(k) for k in ("trial_id", "title", "phase", "status", "cancer_type", "intervention",
                                            "us_sites", "india_sites", "total_sites", "url")}
    run = ScreeningRun(trial_id=trial_id, trial=trial_info, results=outcome["results"], stats=outcome["stats"])
    db.add(run)
    await db.commit()
    await db.refresh(run)
    return _run_summary(run, full=True)


@app.get("/api/screening/runs")
async def list_screening_runs(db: AsyncSession = Depends(get_db)):
    """Latest run per trial, newest first."""
    rows = (await db.execute(select(ScreeningRun).order_by(ScreeningRun.created_at.desc()))).scalars().all()
    seen, out = set(), []
    for r in rows:
        if r.trial_id not in seen:
            seen.add(r.trial_id)
            out.append(_run_summary(r, full=False))
    return out


@app.get("/api/screening/runs/{trial_id}")
async def get_screening_run(trial_id: str, db: AsyncSession = Depends(get_db)):
    run = (await db.execute(
        select(ScreeningRun).where(ScreeningRun.trial_id == trial_id.upper()).order_by(ScreeningRun.created_at.desc()).limit(1)
    )).scalar_one_or_none()
    if not run:
        raise HTTPException(status_code=404, detail="No screening run for this trial yet")
    return _run_summary(run, full=True)
