import json
import os
from pathlib import Path

from dotenv import load_dotenv

# Must run before any agent imports so the API key is in env when clients are created
load_dotenv()

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from agents.extraction_agent import extract_oncology_data
from agents.trial_matcher import match_trials
from agents.visit_prep_agent import generate_visit_prep
from evaluation.evaluator import run_evaluation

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


class DocumentRequest(BaseModel):
    document: str


class ExtractionRequest(BaseModel):
    extraction: dict


# ── Document Analysis ──────────────────────────────────────────────────────────

@app.post("/api/analyze")
async def analyze_document(req: DocumentRequest):
    if not req.document.strip():
        raise HTTPException(status_code=400, detail="Document text is required")
    result = await extract_oncology_data(req.document)
    return result


# ── Trial Matching ─────────────────────────────────────────────────────────────

@app.post("/api/match-trials")
async def match_clinical_trials(req: ExtractionRequest):
    trials = json.loads((DATA_DIR / "clinical_trials.json").read_text())
    result = await match_trials(req.extraction, trials)
    return result


# ── Visit Prep ─────────────────────────────────────────────────────────────────

@app.post("/api/visit-prep")
async def create_visit_prep(req: ExtractionRequest):
    result = await generate_visit_prep(req.extraction)
    return result


# ── Sample Documents ───────────────────────────────────────────────────────────

@app.get("/api/samples")
async def list_samples():
    sample_dir = DATA_DIR / "sample_docs"
    files = sorted(sample_dir.glob("*.txt"))
    return [
        {
            "id": f.stem,
            "label": f.stem.replace("_", " ").title(),
        }
        for f in files
    ]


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
    result = await run_evaluation(eval_cases)
    return result


if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=True)
