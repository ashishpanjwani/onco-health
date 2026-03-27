import os

import anthropic

client = anthropic.Anthropic(api_key=os.environ.get("ANTHROPIC_API_KEY"))

SYSTEM_PROMPT = """You are a senior oncology nurse practitioner preparing pre-visit summaries for
attending oncologists. Your summaries are concise, clinically precise, and highlight what matters
most for the upcoming visit. Write in structured markdown. Use clinical shorthand where appropriate."""

VISIT_PREP_PROMPT = """Generate a pre-visit oncology summary for the attending physician based on
the following extracted patient data.

EXTRACTED PATIENT DATA:
{patient_data}

Format the summary in markdown with these exact sections:

## Patient Overview
One sentence: age, gender, diagnosis, stage, key biomarker(s).

## Disease Status
Current stage, metastatic sites (if any), date of diagnosis, progression/response status.

## Molecular Profile
Table of all tested biomarkers with status and clinical relevance.

## Treatment Summary
Current and prior therapies, lines of therapy, response and discontinuation reasons.

## Performance & Comorbidities
ECOG/Karnofsky score and any relevant comorbidities or allergies.

## Key Discussion Points
Bullet list of 3–5 clinically relevant discussion points for this visit (e.g. next imaging,
dose modifications, trial eligibility, resistance testing, genetic counseling).

## Suggested Pre-Visit Checklist
Bullet list of labs, imaging, or consults to review before the visit."""

from agents.trial_matcher import _build_patient_profile


async def generate_visit_prep(extraction: dict) -> dict:
    patient_data = _build_patient_profile(extraction)

    # Also include raw structured fields for completeness
    import json
    patient_data_full = f"{patient_data}\n\nFull extracted data:\n{json.dumps(extraction, indent=2)}"

    message = client.messages.create(
        model="claude-sonnet-4-6",
        max_tokens=1500,
        messages=[
            {"role": "user", "content": VISIT_PREP_PROMPT.format(patient_data=patient_data_full)}
        ],
        system=SYSTEM_PROMPT,
    )

    summary_markdown = message.content[0].text.strip()

    return {
        "summary": summary_markdown,
        "patient_profile": patient_data,
    }
