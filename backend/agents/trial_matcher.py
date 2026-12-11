"""Clinical trial matching pipeline.

    fetch (trials_fetcher) -> pre-filter (age/sex) -> quick screen (Haiku)
    -> split criteria (Haiku, cached) -> check each criterion (Sonnet)
    -> verify evidence quotes -> score, rank and explain (Python)

Claude judges individual criteria; the verdict and score are computed here
so every ranking can be explained and reproduced.
"""

import asyncio
import json
import logging
import re
import time

from agents.criteria_parser import eligibility_text, get_criteria
from agents.llm import FAST_MODEL, JUDGE_MODEL, LLMError, Usage, call_json

log = logging.getLogger(__name__)

SCREEN_LIMIT = 8        # trials that get the full per-criterion check
TOP_N = 5               # matches returned
CONCURRENCY = 8         # parallel Claude calls (one wave for the screened trials)
MAX_DOC_CHARS = 20000   # patient document sent to the judge

# Criteria in these categories decide whether a patient is a real candidate.
# Unknowns elsewhere (labs, comorbidities) are things a coordinator can check.
KEY_CATEGORIES = {"diagnosis", "stage", "biomarker", "prior_therapy", "performance_status"}
# A trial is only "Likely Eligible" if at least one disease-specific criterion is confirmed;
# generic age/ECOG criteria alone aren't enough.
DISEASE_CATEGORIES = {"diagnosis", "stage", "biomarker"}

VERDICT_RANK = {"Likely Eligible": 0, "Potentially Eligible": 1, "Likely Ineligible": 2}


def _build_patient_profile(extraction: dict) -> str:
    """Convert extracted JSON into a readable natural-language patient profile."""
    lines = []

    info = extraction.get("patient_info", {})
    if info.get("age") or info.get("gender"):
        lines.append(f"Patient: {info.get('age', 'Unknown age')} year old {info.get('gender', 'Unknown gender')}")

    dx = extraction.get("diagnosis", {})
    if dx.get("primary_cancer_type"):
        subtype = dx.get("histologic_subtype", "")
        laterality = dx.get("laterality", "")
        dx_line = f"Diagnosis: {dx['primary_cancer_type']}"
        if subtype:
            dx_line += f", {subtype}"
        if laterality:
            dx_line += f" ({laterality})"
        lines.append(dx_line)

    staging = extraction.get("staging", {})
    if staging.get("overall_stage"):
        t = staging.get("t_stage", "")
        n = staging.get("n_stage", "")
        m = staging.get("m_stage", "")
        tnm = " ".join(filter(None, [t, n, m]))
        lines.append(f"Stage: {staging['overall_stage']} ({tnm}) — {staging.get('staging_system', 'AJCC')}")

    biomarkers = extraction.get("biomarkers", [])
    if biomarkers:
        bm_parts = []
        for bm in biomarkers:
            part = f"{bm['name']} {bm['status']}"
            if bm.get("variant"):
                part += f" ({bm['variant']})"
            if bm.get("value"):
                part += f" [{bm['value']}]"
            bm_parts.append(part)
        lines.append(f"Biomarkers: {', '.join(bm_parts)}")

    tx = extraction.get("treatment_history", [])
    if tx:
        tx_parts = [f"{t['line']} {t['agent']} ({t['status']})" for t in tx]
        lines.append(f"Treatment history: {'; '.join(tx_parts)}")
    else:
        lines.append("Treatment history: No prior systemic therapy (treatment-naive)")

    ps = extraction.get("performance_status", {})
    if ps.get("score") is not None:
        lines.append(f"Performance status: {ps.get('scale', 'ECOG')} {ps['score']}")

    mets = extraction.get("metastatic_sites", [])
    if mets:
        lines.append(f"Metastatic sites: {', '.join(mets)}")

    return "\n".join(lines)


# ── Stage A: deterministic pre-filter ──────────────────────────────────────────

def _years(value) -> float | None:
    """Parse '18 Years' / '6 Months' / 58 / '58' into years."""
    if value is None:
        return None
    if isinstance(value, (int, float)):
        return float(value)
    m = re.match(r"\s*(\d+(?:\.\d+)?)\s*(year|month|week|day)?", str(value), re.I)
    if not m:
        return None
    n = float(m.group(1))
    unit = (m.group(2) or "year").lower()
    return n / {"year": 1, "month": 12, "week": 52, "day": 365}[unit]


def _patient_sex(extraction: dict) -> str | None:
    g = str(extraction.get("patient_info", {}).get("gender") or "").strip().lower()
    if g.startswith("f"):
        return "FEMALE"
    if g.startswith("m"):
        return "MALE"
    return None


def prefilter(trials: list[dict], extraction: dict) -> list[dict]:
    """Drop trials the patient clearly can't join on age or sex. Missing data never excludes."""
    age = _years(extraction.get("patient_info", {}).get("age"))
    sex = _patient_sex(extraction)
    kept = []
    for t in trials:
        lo, hi = _years(t.get("minimum_age")), _years(t.get("maximum_age"))
        if age is not None and ((lo is not None and age < lo) or (hi is not None and age > hi)):
            continue
        if sex and t.get("sex") in ("FEMALE", "MALE") and t["sex"] != sex:
            continue
        kept.append(t)
    return kept


# ── Stage B: quick relevance screen ────────────────────────────────────────────

SCREEN_SYSTEM = """You are an oncology clinical trial screener. Return ONLY valid JSON, no prose."""

SCREEN_PROMPT = """Pick the {limit} trials most worth a detailed eligibility check for this patient.
Prefer trials whose disease, stage, biomarkers and line of therapy fit the patient.

PATIENT:
{profile}

TRIALS:
{trials}

Return JSON: {{"trial_ids": [<trial_id>, ...]}} ordered from most to least relevant."""


async def screen(trials: list[dict], profile: str, usage: Usage) -> list[dict]:
    if len(trials) <= SCREEN_LIMIT:
        return trials


    summaries = [
        {
            "trial_id": t["trial_id"],
            "title": t["title"],
            "conditions": t.get("cancer_type", ""),
            "intervention": t.get("intervention", ""),
            "eligibility_excerpt": eligibility_text(t)[:1200],
        }
        for t in trials
    ]
    try:
        out = await call_json(
            model=FAST_MODEL,
            system=SCREEN_SYSTEM,
            prompt=SCREEN_PROMPT.format(limit=SCREEN_LIMIT, profile=profile, trials=json.dumps(summaries)),
            max_tokens=2000,
            usage=usage,
            effort="low",
        )
        by_id = {t["trial_id"]: t for t in trials}
        picked = [by_id[i] for i in out.get("trial_ids", []) if i in by_id]
        if picked:
            return picked[:SCREEN_LIMIT]
    except LLMError as e:
        log.warning("screen failed, falling back to first %d trials: %s", SCREEN_LIMIT, e)
    return trials[:SCREEN_LIMIT]


# ── Stage D: per-criterion check ───────────────────────────────────────────────

JUDGE_SYSTEM = """You are a clinical research coordinator pre-screening oncology patients for trials.
You check each eligibility criterion against the patient's record and are strict about evidence:
a criterion is only "satisfied" or "violated" when the record supports it. If the record does not
say, the status is "unknown". Return ONLY valid JSON, no prose."""

JUDGE_PROMPT = """Check this patient against each criterion of trial {trial_id}.

Status is always from the patient's point of view:
- "satisfied": the patient meets this inclusion criterion, or is clear of this exclusion criterion
- "violated": the patient fails this inclusion criterion, or has this exclusion condition
- "unknown": the record does not contain enough information to decide

For "evidence", copy a short exact quote (under 25 words) from the PATIENT RECORD that supports
the status; use null if there is none. Never paraphrase inside "evidence".
For "unknown" criteria, "to_confirm" is the concrete action that would resolve it
(e.g. "Order serum creatinine / eGFR"); otherwise null.

PATIENT RECORD:
\"\"\"
{document}
\"\"\"

PATIENT SUMMARY:
{profile}

TRIAL: {title}

CRITERIA:
{criteria}

Return JSON:
{{
  "criteria": [
    {{"id": <criterion id>, "status": "satisfied" | "violated" | "unknown",
      "evidence": <exact quote or null>, "reason": <one short sentence>, "to_confirm": <string or null>}}
  ],
  "summary": <2-3 sentences: overall fit, the deciding factors, and what blocks or remains open>
}}"""


def _norm(text: str) -> str:
    return re.sub(r"\s+", " ", text.replace("’", "'").replace("‘", "'")).strip().lower()


def verify_evidence(quote: str | None, source: str) -> bool:
    """True if the quote (or every part of an elided quote) appears in the source text."""
    if not quote:
        return False
    parts = [p for p in re.split(r"\.\.\.|…", _norm(quote).strip("\"' ")) if p.strip()]
    src = _norm(source)
    return bool(parts) and all(p.strip(" .,;:\"'") in src for p in parts)


async def judge(trial: dict, criteria: list[dict], document: str, profile: str, usage: Usage) -> dict:
    prompt = JUDGE_PROMPT.format(
        trial_id=trial["trial_id"],
        document=document[:MAX_DOC_CHARS],
        profile=profile,
        title=trial["title"],
        criteria=json.dumps([{"id": c["id"], "type": c["type"], "text": c["text"]} for c in criteria], indent=1),
    )
    return await call_json(model=JUDGE_MODEL, system=JUDGE_SYSTEM, prompt=prompt, max_tokens=10000, usage=usage)


# ── Stages E + F: verify, score, explain ───────────────────────────────────────

def score_trial(results: list[dict]) -> tuple[str, float, dict]:
    """Verdict and score from per-criterion results.

    - Any violated criterion            -> Likely Ineligible (score scaled down so it ranks last)
    - All key criteria satisfied, incl.
      at least one disease-specific one -> Likely Eligible
    - Otherwise                         -> Potentially Eligible
    Score = share of criteria satisfied, unknowns counting half.
    """
    counts = {"satisfied": 0, "violated": 0, "unknown": 0}
    for r in results:
        counts[r["status"]] += 1
    total = sum(counts.values())
    if total == 0:
        return "Potentially Eligible", 0.0, counts

    score = (counts["satisfied"] + 0.5 * counts["unknown"]) / total
    key = [r for r in results if r["category"] in KEY_CATEGORIES]

    if counts["violated"]:
        return "Likely Ineligible", round(score * 0.3, 3), counts
    disease_confirmed = any(r["category"] in DISEASE_CATEGORIES for r in key)
    if key and disease_confirmed and all(r["status"] == "satisfied" for r in key):
        return "Likely Eligible", round(score, 3), counts
    return "Potentially Eligible", round(score, 3), counts


def build_match(trial: dict, criteria: list[dict], judged: dict, source: str) -> dict:
    by_id = {r.get("id"): r for r in judged.get("criteria", []) if isinstance(r, dict)}
    results = []
    for c in criteria:
        r = by_id.get(c["id"], {})
        status = r.get("status") if r.get("status") in ("satisfied", "violated", "unknown") else "unknown"
        evidence = r.get("evidence") or None
        verified = verify_evidence(evidence, source)
        results.append({
            **c,
            "status": status,
            "evidence": evidence if verified else None,
            "evidence_verified": verified,
            "reason": r.get("reason") or "",
            "to_confirm": r.get("to_confirm") if status == "unknown" else None,
        })

    verdict, score, counts = score_trial(results)
    to_confirm = list(dict.fromkeys(r["to_confirm"] for r in results if r["to_confirm"]))

    return {
        "trial_id": trial["trial_id"],
        "title": trial["title"],
        "phase": trial.get("phase", "N/A"),
        "intervention": trial.get("intervention", ""),
        "status": trial.get("status", ""),
        "url": f"https://clinicaltrials.gov/study/{trial['trial_id']}" if trial["trial_id"].startswith("NCT0") else None,
        "us_sites": trial.get("us_sites"),
        "india_sites": trial.get("india_sites"),
        "total_sites": trial.get("total_sites"),
        "eligibility_verdict": verdict,
        "match_score": score,
        "counts": counts,
        "criteria": results,
        "to_confirm": to_confirm,
        "match_rationale": judged.get("summary", ""),
        # Older UI fields, derived from the per-criterion results.
        "criteria_met": [r["text"] for r in results if r["status"] == "satisfied"],
        "criteria_unmet": [
            (r["text"] if r["status"] == "violated" else f"To verify: {r['text']}")
            for r in results if r["status"] != "satisfied"
        ],
    }


def rank(matches: list[dict]) -> list[dict]:
    """Clinical fit first; among near-equal fits (same 0.05 score band), trials with US sites first."""
    return sorted(
        matches,
        key=lambda m: (
            VERDICT_RANK[m["eligibility_verdict"]],
            -round(m["match_score"] * 20),
            0 if m.get("us_sites") else 1,
            -m["match_score"],
        ),
    )


# ── Pipeline ───────────────────────────────────────────────────────────────────

async def match_trials(extraction: dict, trials: list, document: str | None = None, region: str | None = None) -> dict:
    started = time.monotonic()
    usage = Usage()
    sem = asyncio.Semaphore(CONCURRENCY)
    profile = _build_patient_profile(extraction)
    # Evidence must come from the original record when we have it.
    source = document or (profile + "\n" + json.dumps(extraction))

    eligible_pool = prefilter(trials, extraction)
    screened = await screen(eligible_pool, profile, usage)
    criteria_by_trial, cache_hits = await get_criteria(screened, usage, sem)

    async def run(trial: dict):
        criteria = criteria_by_trial.get(trial["trial_id"])
        if not criteria:
            return None
        async with sem:
            try:
                judged = await judge(trial, criteria, source, profile, usage)
            except LLMError as e:
                log.warning("judge failed for %s: %s", trial["trial_id"], e)
                return None
        return build_match(trial, criteria, judged, source)

    matches = [m for m in await asyncio.gather(*[run(t) for t in screened]) if m]
    if not matches:
        cause = f" ({usage.errors[-1]})" if usage.errors else ""
        return {"error": f"Trial matching failed: no trials could be evaluated{cause}.", "patient_profile": profile,
                "total_trials_evaluated": len(trials), "matches": []}

    all_criteria = [c for m in matches for c in m["criteria"]]
    with_evidence = [c for c in all_criteria if c["status"] != "unknown"]

    return {
        "patient_profile": profile,
        "total_trials_evaluated": len(trials),
        "region": region,
        "matches": rank(matches)[:TOP_N],
        "pipeline": {
            "fetched": len(trials),
            "after_prefilter": len(eligible_pool),
            "screened": len(screened),
            "criteria_cache_hits": cache_hits,
            "evaluated": len(matches),
            "criteria_checked": len(all_criteria),
            "evidence_verified_rate": (
                round(sum(c["evidence_verified"] for c in with_evidence) / len(with_evidence), 3)
                if with_evidence else None
            ),
            "seconds": round(time.monotonic() - started, 1),
            "usage": usage.to_dict(),
        },
    }
