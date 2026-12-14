import asyncio

import httpx

CTGOV_BASE = "https://clinicaltrials.gov/api/v2/studies"

# How many trials to pull per country. The US gets the larger share: it is the
# primary market and has far more recruiting oncology trials than India.
REGION_QUOTAS = {
    "us_india": {"United States": 20, "India": 15},
    "us": {"United States": 30},
    "india": {"India": 30},
}
DEFAULT_REGION = "us_india"

# Trials that can take patients (now or soon). "Active, not recruiting" trials are closed to new patients.
OPEN_STATUS_FILTER = "RECRUITING,NOT_YET_RECRUITING,ENROLLING_BY_INVITATION"

# What counts as a new trial worth announcing: an interventional treatment trial for patients (no healthy
# volunteers), with a site in the US or India, testing a drug, biologic, radiation, procedure or device
# (not behavioral or screening-only studies).
NEW_TRIAL_FILTER = (
    "AREA[StudyType]INTERVENTIONAL AND AREA[DesignPrimaryPurpose]TREATMENT AND AREA[HealthyVolunteers]false"
    ' AND (AREA[LocationCountry]"United States" OR AREA[LocationCountry]India)'
    " AND AREA[InterventionType](DRUG OR BIOLOGICAL OR RADIATION OR PROCEDURE OR DEVICE OR GENETIC OR COMBINATION_PRODUCT)"
)


async def _fetch_country(client: httpx.AsyncClient, cancer_type: str, country: str, page_size: int) -> list[dict]:
    params = {
        "query.cond": cancer_type,
        "query.locn": country,
        "filter.overallStatus": OPEN_STATUS_FILTER,
        "pageSize": page_size,
    }
    resp = await client.get(CTGOV_BASE, params=params)
    resp.raise_for_status()
    return resp.json().get("studies", [])


async def fetch_trials_for_patient(extraction: dict, region: str = DEFAULT_REGION) -> list[dict]:
    """Fetch recruiting trials from ClinicalTrials.gov for the patient's cancer type,
    restricted to trials with sites in the requested region."""
    cancer_type = extraction.get("diagnosis", {}).get("primary_cancer_type", "")
    if not cancer_type:
        return []

    quotas = REGION_QUOTAS.get(region, REGION_QUOTAS[DEFAULT_REGION])
    async with httpx.AsyncClient(timeout=15.0) as client:
        results = await asyncio.gather(
            *[_fetch_country(client, cancer_type, c, n) for c, n in quotas.items()],
            return_exceptions=True,
        )

    trials: dict[str, dict] = {}
    for studies in results:
        if isinstance(studies, Exception):
            continue
        for s in studies:
            t = _normalize(s)
            if t["trial_id"] and t["trial_id"] not in trials:
                trials[t["trial_id"]] = t
    return list(trials.values())


async def fetch_new_trials(condition: str, since: str) -> list[dict]:
    """Open treatment trials for `condition` first posted on ClinicalTrials.gov on or after `since` (YYYY-MM-DD)."""
    params = {
        "query.cond": condition,
        "filter.overallStatus": "RECRUITING,NOT_YET_RECRUITING",
        "filter.advanced": f"AREA[StudyFirstPostDate]RANGE[{since},MAX] AND {NEW_TRIAL_FILTER}",
        "pageSize": 50,
    }
    async with httpx.AsyncClient(timeout=20.0) as client:
        resp = await client.get(CTGOV_BASE, params=params)
        resp.raise_for_status()
    return [_normalize(s) for s in resp.json().get("studies", [])]


def _normalize(study: dict) -> dict:
    proto = study.get("protocolSection", {})
    ident = proto.get("identificationModule", {})
    status = proto.get("statusModule", {})
    design = proto.get("designModule", {})
    eligibility = proto.get("eligibilityModule", {})
    conditions = proto.get("conditionsModule", {})
    arms = proto.get("armsInterventionsModule", {})
    description = proto.get("descriptionModule", {})
    locations = proto.get("contactsLocationsModule", {}).get("locations", [])

    phases = design.get("phases", [])
    phase = phases[0].replace("PHASE", "Phase ") if phases else "N/A"

    interventions = [i.get("name", "") for i in arms.get("interventions", [])[:3]]

    site_counts: dict[str, int] = {}
    for loc in locations:
        country = loc.get("country")
        if country:
            site_counts[country] = site_counts.get(country, 0) + 1

    return {
        "trial_id": ident.get("nctId", ""),
        "title": ident.get("officialTitle") or ident.get("briefTitle", ""),
        "phase": phase,
        "cancer_type": ", ".join(conditions.get("conditions", [])),
        "intervention": ", ".join(filter(None, interventions)),
        "eligibility_criteria": eligibility.get("eligibilityCriteria", ""),
        "minimum_age": eligibility.get("minimumAge"),
        "maximum_age": eligibility.get("maximumAge"),
        "sex": eligibility.get("sex"),
        "us_sites": site_counts.get("United States", 0),
        "india_sites": site_counts.get("India", 0),
        "total_sites": sum(site_counts.values()),
        "status": status.get("overallStatus", "").replace("_", " ").title(),
        "first_posted": status.get("studyFirstPostDateStruct", {}).get("date"),
        "brief_summary": description.get("briefSummary", ""),
        "url": f"https://clinicaltrials.gov/study/{ident.get('nctId', '')}",
    }
