import httpx

CTGOV_BASE = "https://clinicaltrials.gov/api/v2/studies"


async def fetch_trials_for_patient(extraction: dict, max_trials: int = 30) -> list[dict]:
    """Fetch recruiting trials from ClinicalTrials.gov based on patient's cancer type."""
    cancer_type = extraction.get("diagnosis", {}).get("primary_cancer_type", "")
    if not cancer_type:
        return []

    params = {
        "query.cond": cancer_type,
        "filter.overallStatus": "RECRUITING,ACTIVE_NOT_RECRUITING,ENROLLING_BY_INVITATION",
        "pageSize": max_trials,
    }

    async with httpx.AsyncClient(timeout=15.0) as client:
        resp = await client.get(CTGOV_BASE, params=params)
        resp.raise_for_status()

    studies = resp.json().get("studies", [])
    return [_normalize(s) for s in studies]


def _normalize(study: dict) -> dict:
    proto = study.get("protocolSection", {})
    ident = proto.get("identificationModule", {})
    status = proto.get("statusModule", {})
    design = proto.get("designModule", {})
    eligibility = proto.get("eligibilityModule", {})
    conditions = proto.get("conditionsModule", {})
    arms = proto.get("armsInterventionsModule", {})

    phases = design.get("phases", [])
    phase = phases[0].replace("PHASE", "Phase ") if phases else "N/A"

    interventions = [i.get("name", "") for i in arms.get("interventions", [])[:3]]

    return {
        "trial_id": ident.get("nctId", ""),
        "title": ident.get("officialTitle") or ident.get("briefTitle", ""),
        "phase": phase,
        "cancer_type": ", ".join(conditions.get("conditions", [])),
        "intervention": ", ".join(filter(None, interventions)),
        "eligibility_criteria": eligibility.get("eligibilityCriteria", ""),
        "status": status.get("overallStatus", "").replace("_", " ").title(),
    }
