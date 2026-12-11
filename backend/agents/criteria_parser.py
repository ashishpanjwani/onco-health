"""Split a trial's free-text eligibility section into individual criteria, with a DB cache."""

import asyncio
import hashlib
import json
import logging

from sqlalchemy import select

from agents.llm import FAST_MODEL, LLMError, Usage, call_json
from database import AsyncSessionLocal
from models import TrialCriteria

log = logging.getLogger(__name__)

CATEGORIES = [
    "diagnosis", "stage", "biomarker", "prior_therapy", "performance_status",
    "labs_organ_function", "cns_metastases", "comorbidity", "demographics", "other",
]

SYSTEM_PROMPT = """You convert clinical trial eligibility text into a list of individual,
checkable criteria. Return ONLY valid JSON, no prose."""

PARSE_PROMPT = """Split this trial's eligibility text into individual criteria.

Rules:
- One criterion per item; split compound bullets ("ECOG 0-1 and adequate organ function") into separate items.
- Keep each criterion's meaning exact, but shorten wording to one line where possible.
- Skip purely administrative items (informed consent, willingness to comply, contraception, pregnancy tests).
- Keep at most 25 criteria, preferring the ones most likely to decide eligibility.
- "type" is "inclusion" or "exclusion", as written in the trial.
- "category" is one of: {categories}

ELIGIBILITY TEXT:
{text}

Return a JSON array:
[{{"type": "inclusion" | "exclusion", "category": <string>, "text": <string>}}]"""


def eligibility_text(trial: dict) -> str:
    """Free-text eligibility for a trial; built from structured fields for the static fallback trials."""
    if trial.get("eligibility_criteria"):
        return trial["eligibility_criteria"]

    inc = trial.get("inclusion", {}) or {}
    lines = ["Inclusion Criteria:"]
    if inc.get("cancer_types"):
        lines.append(f"* Diagnosis of {' or '.join(inc['cancer_types'])}")
    for bm in inc.get("required_biomarkers", []):
        variants = f" ({' or '.join(bm['variants'])})" if bm.get("variants") else ""
        lines.append(f"* {bm['name']} {bm['status']}{variants}")
    if inc.get("stages"):
        lines.append(f"* Stage {', '.join(inc['stages'])}")
    if inc.get("max_ecog") is not None:
        lines.append(f"* ECOG performance status 0-{inc['max_ecog']}")
    if inc.get("prior_systemic_therapy"):
        lines.append(f"* Prior systemic therapy: {inc['prior_systemic_therapy']}")
    lines.append("Exclusion Criteria:")
    lines.extend(f"* {e}" for e in trial.get("exclusion", []))
    return "\n".join(lines)


def _hash(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()[:16]


async def _load_cached(trial_ids: list[str]) -> dict[str, TrialCriteria]:
    try:
        async with AsyncSessionLocal() as db:
            rows = await db.execute(select(TrialCriteria).where(TrialCriteria.trial_id.in_(trial_ids)))
            return {r.trial_id: r for r in rows.scalars()}
    except Exception as e:  # cache is an optimisation; never fail matching because of it
        log.warning("criteria cache read failed: %s", e)
        return {}


async def _save_cached(entries: list[tuple[str, str, list]]):
    if not entries:
        return
    try:
        async with AsyncSessionLocal() as db:
            for trial_id, text_hash, criteria in entries:
                await db.merge(TrialCriteria(trial_id=trial_id, text_hash=text_hash, criteria=criteria))
            await db.commit()
    except Exception as e:
        log.warning("criteria cache write failed: %s", e)


async def _parse_one(text: str, usage: Usage) -> list[dict]:
    items = await call_json(
        model=FAST_MODEL,
        system=SYSTEM_PROMPT,
        prompt=PARSE_PROMPT.format(categories=", ".join(CATEGORIES), text=text[:12000]),
        max_tokens=12000,  # long eligibility sections (40+ bullets) need room
        usage=usage,
        effort="low",
    )
    criteria = []
    inc_n = exc_n = 0
    for item in items if isinstance(items, list) else []:
        ctype = item.get("type")
        if ctype not in ("inclusion", "exclusion") or not item.get("text"):
            continue
        if ctype == "inclusion":
            inc_n += 1
            cid = f"I{inc_n}"
        else:
            exc_n += 1
            cid = f"E{exc_n}"
        category = item.get("category") if item.get("category") in CATEGORIES else "other"
        criteria.append({"id": cid, "type": ctype, "category": category, "text": item["text"].strip()})
    return criteria


async def get_criteria(trials: list[dict], usage: Usage, semaphore) -> tuple[dict[str, list], int]:
    """Return {trial_id: criteria list} for the given trials, plus the number of cache hits."""
    texts = {t["trial_id"]: eligibility_text(t) for t in trials}
    cached = await _load_cached(list(texts))

    result: dict[str, list] = {}
    to_parse = []
    for trial_id, text in texts.items():
        row = cached.get(trial_id)
        if row and row.text_hash == _hash(text):
            result[trial_id] = row.criteria
        elif text.strip():
            to_parse.append(trial_id)
    hits = len(result)

    async def parse(trial_id: str):
        async with semaphore:
            try:
                return trial_id, await _parse_one(texts[trial_id], usage)
            except (LLMError, json.JSONDecodeError) as e:
                log.warning("criteria parse failed for %s: %s", trial_id, e)
                return trial_id, []

    parsed = await asyncio.gather(*[parse(tid) for tid in to_parse])

    new_entries = []
    for trial_id, criteria in parsed:
        if criteria:
            result[trial_id] = criteria
            new_entries.append((trial_id, _hash(texts[trial_id]), criteria))
    await _save_cached(new_entries)
    return result, hits
