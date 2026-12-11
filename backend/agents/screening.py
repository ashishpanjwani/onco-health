"""Coordinator screening: check every patient against one trial.

Reuses the trial matcher's pieces: cached criteria, the per-criterion judge, evidence
verification and scoring. Patients whose cancer type doesn't fit the trial are skipped
without a Claude call.
"""

import asyncio
import logging
import re
import time

import httpx

from agents.criteria_parser import get_criteria
from agents.llm import LLMError, Usage
from agents.trial_matcher import _build_patient_profile, build_match, judge, prefilter
from agents.trials_fetcher import CTGOV_BASE, _normalize

log = logging.getLogger(__name__)

CONCURRENCY = 8

# Which trial condition text counts as relevant for each cancer type.
CANCER_PATTERNS = {
    "lung": re.compile(r"lung|nsclc|sclc|thoracic", re.I),
    "breast": re.compile(r"breast", re.I),
    "colorectal": re.compile(r"colorectal|colon|rectal|rectum|crc", re.I),
}
PAN_TUMOR = re.compile(r"solid tumou?r|advanced cancer|malignan|neoplasm|tumou?r agnostic|pan-tumou?r", re.I)


def cancer_key(cancer_type: str) -> str | None:
    t = (cancer_type or "").lower()
    if "lung" in t:
        return "lung"
    if "breast" in t:
        return "breast"
    if "colo" in t or "rect" in t:
        return "colorectal"
    return None


def trial_fits_cancer(trial: dict, cancer_type: str) -> bool:
    text = f"{trial.get('cancer_type', '')} {trial.get('title', '')}"
    key = cancer_key(cancer_type)
    if key and CANCER_PATTERNS[key].search(text):
        return True
    return bool(PAN_TUMOR.search(text))


async def fetch_trial(trial_id: str) -> dict:
    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.get(f"{CTGOV_BASE}/{trial_id}")
        if resp.status_code == 404:
            raise LookupError(f"Trial {trial_id} not found on ClinicalTrials.gov")
        resp.raise_for_status()
    return _normalize(resp.json())


ACTIONABLE = ("mutat", "positive", "msi-high", "amplified", "pathogenic", "rearrang", "fusion")


def patient_brief(extraction: dict) -> str:
    """One line a coordinator can scan: '68 F · Stage IVB · EGFR exon 19 deletion, PD-L1 positive · ECOG 1'."""
    ex = extraction or {}
    info = ex.get("patient_info") or {}
    sex = (info.get("gender") or "")[:1].upper()
    parts = [" ".join(str(x) for x in (info.get("age"), sex) if x)]
    stage = (ex.get("staging") or {}).get("overall_stage")
    if stage:
        parts.append(stage if stage.lower().startswith("stage") else f"Stage {stage}")
    markers = []
    for b in ex.get("biomarkers") or []:
        status = (b.get("status") or "").lower()
        if any(w in status for w in ACTIONABLE) and "negative" not in status:
            markers.append(f"{b.get('name')} {b.get('variant') or b.get('status')}".strip())
    if markers:
        parts.append(", ".join(markers[:3]))
    ecog = (ex.get("performance_status") or {}).get("score")
    if ecog is not None:
        parts.append(f"ECOG {ecog}")
    return " · ".join(p for p in parts if p)


def patient_row(p: dict) -> dict:
    return {"patient_id": p["id"], "label": p["label"], "display_name": p.get("display_name"),
            "source": p.get("source"), "brief": patient_brief(p.get("extraction"))}


def split_patients(trial: dict, patients: list[dict]) -> tuple[list[dict], list[dict]]:
    """Which patients get the criterion-by-criterion check, and which are skipped (with why). No AI call."""
    skipped, to_check = [], []
    for p in patients:
        ex = p["extraction"] or {}
        cancer_type = ex.get("diagnosis", {}).get("primary_cancer_type", "")
        if not trial_fits_cancer(trial, cancer_type):
            skipped.append(patient_row(p) | {"skip_reason": f"Different cancer type ({cancer_type or 'unknown'})"})
        elif not prefilter([trial], ex):
            skipped.append(patient_row(p) | {"skip_reason": "Outside the trial's age or sex range"})
        else:
            to_check.append(p)
    return to_check, skipped


async def screen_patients(trial: dict, patients: list[dict]) -> dict:
    """patients: [{id, label, display_name, source, document, extraction}]"""
    started = time.monotonic()
    usage = Usage()
    sem = asyncio.Semaphore(CONCURRENCY)

    criteria_by_trial, cache_hits = await get_criteria([trial], usage, sem)
    criteria = criteria_by_trial.get(trial["trial_id"])
    if not criteria:
        cause = f" ({usage.errors[-1]})" if usage.errors else ""
        raise LLMError(f"Could not read this trial's eligibility criteria{cause}")

    base = patient_row
    to_check, skipped = split_patients(trial, patients)

    async def check(p):
        ex = p["extraction"]
        profile = _build_patient_profile(ex)
        source = p.get("document") or profile
        async with sem:
            try:
                judged = await judge(trial, criteria, source, profile, usage)
            except LLMError as e:
                return base(p) | {"error": str(e)}
        m = build_match(trial, criteria, judged, source)
        keep = ("eligibility_verdict", "match_score", "counts", "criteria", "to_confirm", "match_rationale")
        return base(p) | {k: m[k] for k in keep}

    checked = await asyncio.gather(*[check(p) for p in to_check])
    ok = [c for c in checked if "error" not in c]
    failed = [c for c in checked if "error" in c]
    order = {"Likely Eligible": 0, "Potentially Eligible": 1, "Likely Ineligible": 2}
    ok.sort(key=lambda c: (order[c["eligibility_verdict"]], -c["match_score"]))

    counts = {v: sum(1 for c in ok if c["eligibility_verdict"] == v) for v in order}
    with_evidence = [c for r in ok for c in r["criteria"] if c["status"] != "unknown"]
    return {
        "results": ok + failed + skipped,
        "stats": {
            "patients_total": len(patients),
            "checked": len(ok),
            "failed": len(failed),
            "skipped": len(skipped),
            "verdicts": counts,
            "criteria_per_patient": len(criteria),
            "criteria_cache_hit": bool(cache_hits),
            "evidence_verified_rate": (
                round(sum(c["evidence_verified"] for c in with_evidence) / len(with_evidence), 3) if with_evidence else None
            ),
            "seconds": round(time.monotonic() - started, 1),
            "usage": usage.to_dict(),
            "errors": usage.errors[:3],
        },
    }
