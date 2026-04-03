import json
import os
import re

import anthropic

client = anthropic.AsyncAnthropic(api_key=os.environ.get("ANTHROPIC_API_KEY"))

SYSTEM_PROMPT = """You are a clinical trial matching specialist with expertise in oncology eligibility
criteria. Given a patient's extracted oncology profile and a list of clinical trials, you identify
the best matches based on cancer type, biomarker status, prior treatment history, and performance status.

Be clinically precise. A trial is only "Likely Eligible" if the patient clearly meets the key
inclusion criteria and has no clear exclusion criteria violations. Return ONLY valid JSON — no prose."""

MATCHING_PROMPT = """Match the following patient profile against the provided clinical trials.
Return the top 5 most relevant trials, ranked by eligibility confidence.

Each trial may have either:
- An `eligibility_criteria` field containing free-form inclusion/exclusion criteria text, OR
- Structured `inclusion` and `exclusion` fields
Read whichever is present to determine patient eligibility.

PATIENT PROFILE:
{patient_profile}

CLINICAL TRIALS:
{trials_json}

Return a JSON array of exactly 5 objects with this structure:
[
  {{
    "trial_id": <string>,
    "title": <string>,
    "phase": <string>,
    "intervention": <string>,
    "eligibility_verdict": <"Likely Eligible" | "Potentially Eligible" | "Likely Ineligible">,
    "match_score": <float 0.0–1.0, where 1.0 = perfect match>,
    "criteria_met": [<string — specific criteria the patient satisfies>],
    "criteria_unmet": [<string — criteria not met or requiring verification>],
    "match_rationale": <string — 2-3 sentence clinical reasoning for the match>
  }}
]

Rank by match_score descending. Only include trials where there is genuine clinical relevance."""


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


async def match_trials(extraction: dict, trials: list) -> dict:
    patient_profile = _build_patient_profile(extraction)

    # Send only essential trial fields to keep prompt focused
    trials_summary = []
    for t in trials:
        entry: dict = {
            "trial_id": t["trial_id"],
            "title": t["title"],
            "phase": t["phase"],
            "cancer_type": t["cancer_type"],
            "intervention": t["intervention"],
        }
        if t.get("eligibility_criteria"):
            entry["eligibility_criteria"] = t["eligibility_criteria"]
        else:
            entry["summary"] = t.get("summary", "")
            entry["inclusion"] = t.get("inclusion", {})
            entry["exclusion"] = t.get("exclusion", [])
        trials_summary.append(entry)

    prompt = MATCHING_PROMPT.format(
        patient_profile=patient_profile,
        trials_json=json.dumps(trials_summary, indent=2),
    )

    message = await client.messages.create(
        model="claude-sonnet-4-6",
        max_tokens=3000,
        messages=[{"role": "user", "content": prompt}],
        system=SYSTEM_PROMPT,
    )

    raw = message.content[0].text.strip()
    raw = re.sub(r"^```(?:json)?\s*", "", raw)
    raw = re.sub(r"\s*```$", "", raw)

    try:
        matches = json.loads(raw)
    except json.JSONDecodeError as e:
        return {"error": f"Failed to parse trial matching output: {str(e)}", "raw_output": raw}

    return {
        "patient_profile": patient_profile,
        "total_trials_evaluated": len(trials),
        "matches": matches,
    }
