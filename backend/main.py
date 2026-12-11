import json
import os
from datetime import datetime, timezone
from pathlib import Path

from dotenv import load_dotenv

# Must run before any agent imports so the API key is in env when clients are created
load_dotenv()

import re
import time
import uuid

from fastapi import BackgroundTasks, FastAPI, HTTPException, Depends, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from sqlalchemy import select, text, delete as sa_delete
from sqlalchemy.ext.asyncio import AsyncSession

from agents.extraction_agent import extract_oncology_data
from agents.llm import LLMError
from agents.screening import cancer_key, fetch_trial, patient_brief, patient_row, split_patients
from agents.trial_matcher import match_trials
from agents.trials_fetcher import DEFAULT_REGION, REGION_QUOTAS, fetch_trials_for_patient
from agents.visit_prep_agent import generate_visit_prep
from database import engine, get_db
from ehr.importer import FHIRImportError, import_bundle
from ehr.trim import trim_bundle
from models import (
    CANDIDATE_STAGES, CLOSED_STAGES, Alert, Candidate, KnownTrial, Patient, ScreeningRun, TrialCriteria, WatchedTrial,
)
import monitoring
from monitoring import all_patients, flag_candidates, history_entry, latest_run, run_monitor, screen_trial, trial_info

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
            for table in (TrialCriteria.__table__, ScreeningRun.__table__, Candidate.__table__, WatchedTrial.__table__,
                          KnownTrial.__table__, Alert.__table__):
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
async def create_patient(req: CreatePatientRequest, background: BackgroundTasks, db: AsyncSession = Depends(get_db)):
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
    background.add_task(run_monitor)  # screen the new patient against watched trials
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
        "candidates": [
            {"id": str(c.id), "trial_id": c.trial_id, "status": c.status}
            for c in (await db.execute(select(Candidate).where(Candidate.patient_id == patient.id))).scalars().all()
        ],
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
    await db.execute(sa_delete(Candidate).where(Candidate.patient_id == patient_id))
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
async def sync_ehr(background: BackgroundTasks, db: AsyncSession = Depends(get_db)):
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
    background.add_task(run_monitor)
    return {"records": len(files), "created": created, "already_present": updated, "errors": errors}


@app.post("/api/patients/import-fhir")
async def import_fhir(request: Request, background: BackgroundTasks, db: AsyncSession = Depends(get_db)):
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
    background.add_task(run_monitor)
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


@app.get("/api/screening/trials/{trial_id}")
async def preview_trial(trial_id: str, db: AsyncSession = Depends(get_db)):
    """A trial's details and which patients a screening run would check. No AI call, so it costs nothing."""
    trial = await _load_trial(trial_id)
    to_check, skipped = split_patients(trial, await all_patients(db))
    last = await latest_run(db, trial["trial_id"])
    watch = await db.get(WatchedTrial, trial["trial_id"])
    return {
        "trial": trial,
        "to_check": [patient_row(p) for p in to_check],
        "not_relevant": skipped,
        "last_run_at": last.created_at.isoformat() if last else None,
        "watched": bool(watch and watch.active),
    }


async def _run_view(db: AsyncSession, run: ScreeningRun, full: bool = True) -> dict:
    out = _run_summary(run, full)
    if full:
        ids = {str(i) for i in (await db.execute(select(Patient.id))).scalars().all()}
        out["results"] = [r for r in run.results if r["patient_id"] in ids]  # drop deleted patients
        cands = (await db.execute(select(Candidate).where(Candidate.trial_id == run.trial_id))).scalars().all()
        out["candidates"] = {str(c.patient_id): {"id": str(c.id), "status": c.status} for c in cands}
    return out


@app.post("/api/screening/run")
async def run_screening(req: ScreeningRequest, db: AsyncSession = Depends(get_db)):
    """Screen new and changed patients against a trial; patients unchanged since the last run keep their result."""
    trial = await _load_trial(req.trial_id)
    try:
        run, added, changed = await screen_trial(db, trial, origin="screening")
    except LLMError as e:
        raise HTTPException(status_code=502, detail=str(e))
    return await _run_view(db, run) | {"unchanged": not changed, "flagged": len(added)}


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
    run = await latest_run(db, trial_id.upper())
    if not run:
        raise HTTPException(status_code=404, detail="No screening run for this trial yet")
    return await _run_view(db, run)


# ── Candidate pipeline ─────────────────────────────────────────────────────────

def _uuid(value: str) -> uuid.UUID:
    try:
        return uuid.UUID(value)
    except ValueError:
        raise HTTPException(status_code=404, detail="Not found")


def _candidate_view(c: Candidate, p: Patient) -> dict:
    return {
        "id": str(c.id), "trial_id": c.trial_id, "trial": c.trial, "status": c.status, "verdict": c.verdict,
        "match_score": c.match_score, "origin": c.origin, "history": c.history,
        "created_at": c.created_at.isoformat(), "updated_at": c.updated_at.isoformat(),
        "patient": {"patient_id": str(p.id), "label": p.label, "display_name": p.display_name, "source": p.source,
                    "brief": patient_brief(p.extraction)},
    }


@app.get("/api/candidates")
async def list_candidates(db: AsyncSession = Depends(get_db)):
    rows = (await db.execute(
        select(Candidate, Patient).join(Patient, Patient.id == Candidate.patient_id).order_by(Candidate.updated_at.desc())
    )).all()
    items = [_candidate_view(c, p) for c, p in rows]
    counts = {s: sum(1 for i in items if i["status"] == s) for s in CANDIDATE_STAGES}
    return {"items": items, "counts": counts}


class AddCandidateRequest(BaseModel):
    patient_id: str
    trial_id: str


@app.post("/api/candidates")
async def add_candidate(req: AddCandidateRequest, db: AsyncSession = Depends(get_db)):
    """Track a patient for a trial from their Matching Trials list."""
    patient = await db.get(Patient, _uuid(req.patient_id))
    if not patient:
        raise HTTPException(status_code=404, detail="Patient not found")
    existing = (await db.execute(select(Candidate).where(
        Candidate.trial_id == req.trial_id, Candidate.patient_id == patient.id
    ))).scalar_one_or_none()
    if existing:
        return _candidate_view(existing, patient)
    match = next((m for m in (patient.trial_matches or {}).get("matches", []) if m.get("trial_id") == req.trial_id), None)
    trial = match or await _load_trial(req.trial_id)
    row = {"patient_id": str(patient.id), "eligibility_verdict": (match or {}).get("eligibility_verdict", "Potentially Eligible"),
           "match_score": (match or {}).get("match_score")}
    [c] = await flag_candidates(db, trial, [row], origin="patient_match")
    await db.commit()
    await db.refresh(c)
    return _candidate_view(c, patient)


class UpdateCandidateRequest(BaseModel):
    status: str
    note: str | None = None


@app.patch("/api/candidates/{candidate_id}")
async def update_candidate(candidate_id: str, req: UpdateCandidateRequest, db: AsyncSession = Depends(get_db)):
    if req.status not in CANDIDATE_STAGES:
        raise HTTPException(status_code=400, detail=f"status must be one of {list(CANDIDATE_STAGES)}")
    note = (req.note or "").strip() or None
    if req.status in CLOSED_STAGES and not note:
        raise HTTPException(status_code=400, detail="Give a reason when closing a candidate")
    c = await db.get(Candidate, _uuid(candidate_id))
    if not c:
        raise HTTPException(status_code=404, detail="Candidate not found")
    if req.status == c.status and not note:
        raise HTTPException(status_code=400, detail="Nothing to update")
    c.status = req.status
    c.history = [*c.history, history_entry(req.status, note)]
    c.updated_at = datetime.now(timezone.utc)
    await db.commit()
    patient = await db.get(Patient, c.patient_id)
    return _candidate_view(c, patient)


# ── Monitoring and alerts ──────────────────────────────────────────────────────

@app.get("/api/monitor")
async def monitor_info(db: AsyncSession = Depends(get_db)):
    watched = (await db.execute(select(WatchedTrial).order_by(WatchedTrial.created_at.desc()))).scalars().all()
    cands = (await db.execute(select(Candidate.trial_id, Candidate.status))).all()
    out = []
    for w in watched:
        mine = [s for t, s in cands if t == w.trial_id]
        out.append({
            "trial": trial_info(w.trial), "active": w.active, "created_at": w.created_at.isoformat(),
            "last_checked_at": w.last_checked_at.isoformat() if w.last_checked_at else None,
            "last_error": w.last_error,
            "candidates": len(mine), "new_candidates": sum(1 for s in mine if s == "new"),
        })
    return {"watched": out, "status": monitoring.status}


class WatchRequest(BaseModel):
    trial_id: str


@app.post("/api/monitor/watch")
async def watch_trial(req: WatchRequest, background: BackgroundTasks, db: AsyncSession = Depends(get_db)):
    """Start monitoring a trial. Its relevant patients are screened right away (only new or changed ones cost a call)."""
    trial = await _load_trial(req.trial_id)
    if trial.get("status") not in monitoring.OPEN_STATUSES:
        raise HTTPException(status_code=400, detail=f"This trial isn't recruiting ({trial.get('status')}), so there is nothing to watch")
    w = await db.get(WatchedTrial, trial["trial_id"])
    if w:
        w.active, w.trial = True, trial
    else:
        db.add(WatchedTrial(trial_id=trial["trial_id"], trial=trial))
    await db.commit()
    background.add_task(run_monitor)
    return {"trial_id": trial["trial_id"], "watched": True}


@app.delete("/api/monitor/watch/{trial_id}")
async def unwatch_trial(trial_id: str, db: AsyncSession = Depends(get_db)):
    w = await db.get(WatchedTrial, trial_id.upper())
    if w:
        w.active = False
        await db.commit()
    return {"trial_id": trial_id.upper(), "watched": False}


@app.post("/api/monitor/run")
async def start_monitor(background: BackgroundTasks):
    """The daily check (called by a scheduled GitHub Action). Safe to call repeatedly: unchanged patients and trials
    cost nothing."""
    if monitoring.status["running"]:
        return {"started": False, "status": monitoring.status}
    background.add_task(run_monitor, True)
    return {"started": True, "status": monitoring.status}


@app.get("/api/alerts")
async def list_alerts(db: AsyncSession = Depends(get_db)):
    rows = (await db.execute(select(Alert).order_by(Alert.created_at.desc()).limit(50))).scalars().all()
    unread = len((await db.execute(select(Alert.id).where(Alert.read_at.is_(None)))).scalars().all())
    return {
        "unread": unread,
        "items": [{"id": str(a.id), "kind": a.kind, "trial_id": a.trial_id, "title": a.title, "detail": a.detail,
                   "created_at": a.created_at.isoformat(), "read": a.read_at is not None} for a in rows],
    }


@app.post("/api/alerts/read")
async def mark_alerts_read(db: AsyncSession = Depends(get_db)):
    for a in (await db.execute(select(Alert).where(Alert.read_at.is_(None)))).scalars().all():
        a.read_at = datetime.now(timezone.utc)
    await db.commit()
    return {"ok": True}


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=True)
