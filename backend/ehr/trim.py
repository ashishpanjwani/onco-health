"""Reduce a full Synthea FHIR bundle (3-30 MB, mostly billing) to the clinically relevant part.

Keeps: Patient; disorders and cancer conditions; cancer-related observations; the most recent
value of each blood lab, vital sign and smoking status; active medications plus cancer drugs;
cancer-related procedures. Repeated procedures and drug orders are collapsed into one resource
with a first-last period and a count. The output is still a valid FHIR R4 collection Bundle.
"""

from collections import defaultdict
from datetime import date, timedelta

from ehr.fhir_common import CANCER_CONDITIONS, CANCER_DRUGS, CANCER_KEYWORDS, code_of, display, when

LAB_WINDOW_DAYS = 540


def _category(r: dict) -> str:
    return ((r.get("category") or [{}])[0].get("coding") or [{}])[0].get("code", "")


def _strip(r: dict) -> dict:
    """Drop references to resources we don't keep (encounters, practitioners, claims)."""
    r = {k: v for k, v in r.items() if k not in ("encounter", "requester", "performer", "location", "text", "reasonReference")}
    return r


def trim_bundle(bundle: dict, today: date | None = None) -> dict:
    today = today or date.today()
    lab_cutoff = (today - timedelta(days=LAB_WINDOW_DAYS)).isoformat()
    resources = [e["resource"] for e in bundle.get("entry", [])]
    by_url = {e.get("fullUrl"): e["resource"] for e in bundle.get("entry", [])}

    patient = next(r for r in resources if r["resourceType"] == "Patient")
    patient = {k: v for k, v in patient.items() if k not in ("text", "extension", "identifier")} | {
        "identifier": [i for i in patient.get("identifier", []) if code_of(i.get("type")) == "MR"][:1]
    }
    keep = [patient]

    cancer_conditions = [r for r in resources if r["resourceType"] == "Condition" and code_of(r.get("code")) in CANCER_CONDITIONS]
    dx_date = min((when(c) for c in cancer_conditions), default=today.isoformat())
    tx_cutoff = (date.fromisoformat(dx_date) - timedelta(days=120)).isoformat()

    # Conditions: cancer + active disorders (Synthea also records social "findings" as conditions)
    for r in resources:
        if r["resourceType"] != "Condition":
            continue
        is_cancer = code_of(r.get("code")) in CANCER_CONDITIONS
        active = code_of(r.get("clinicalStatus")) == "active"
        if is_cancer or (active and "(disorder)" in display(r.get("code"))):
            keep.append(_strip(r))

    # Observations
    latest: dict[str, dict] = {}
    for r in resources:
        if r["resourceType"] != "Observation":
            continue
        name = display(r.get("code"))
        cat = _category(r)
        if CANCER_KEYWORDS.search(name) and when(r) >= tx_cutoff:
            keep.append(_strip(r))
        elif cat in ("laboratory", "vital-signs", "social-history") and "Urine" not in name and when(r) >= lab_cutoff:
            key = code_of(r.get("code"))
            if key not in latest or when(r) > when(latest[key]):
                latest[key] = r
        elif name == "Tobacco smoking status":
            key = "smoking"
            if key not in latest or when(r) > when(latest[key]):
                latest[key] = r
    keep.extend(_strip(r) for r in latest.values() if r.get("valueQuantity") or r.get("valueCodeableConcept"))

    # Procedures: cancer-related since shortly before diagnosis, collapsed per procedure type
    groups: dict[str, list] = defaultdict(list)
    for r in resources:
        if r["resourceType"] == "Procedure" and CANCER_KEYWORDS.search(display(r.get("code"))) and when(r) >= tx_cutoff:
            groups[code_of(r.get("code"))].append(r)
    for items in groups.values():
        items.sort(key=when)
        first, last = items[0], items[-1]
        p = _strip(first)
        p.pop("performedDateTime", None)
        p["performedPeriod"] = {"start": when(first), "end": (last.get("performedPeriod", {}).get("end") or when(last))[:10]}
        if len(items) > 1:
            p["note"] = [{"text": f"{len(items)} sessions"}]
        keep.append(p)

    # Medications: active ones + cancer drugs, collapsed per drug
    def med_concept(r):
        if r.get("medicationCodeableConcept"):
            return r["medicationCodeableConcept"]
        ref = (r.get("medicationReference") or {}).get("reference")
        return (by_url.get(ref) or {}).get("code")

    meds: dict[str, list] = defaultdict(list)
    for r in resources:
        if r["resourceType"] != "MedicationRequest":
            continue
        concept = med_concept(r)
        name = display(concept)
        if (CANCER_DRUGS.search(name) and when(r) >= tx_cutoff) or r.get("status") == "active":
            meds[name].append((r, concept))
    for name, items in meds.items():
        items.sort(key=lambda x: when(x[0]))
        r, concept = items[-1]
        m = _strip(r)
        m.pop("medicationReference", None)
        m["medicationCodeableConcept"] = concept
        m["authoredOn"] = when(items[0][0])
        if len(items) > 1:
            m["note"] = [{"text": f"{len(items)} orders, {when(items[0][0])} to {when(r)}"}]
        keep.append(m)

    return {
        "resourceType": "Bundle",
        "type": "collection",
        "entry": [{"fullUrl": f"urn:uuid:{r.get('id')}", "resource": r} for r in keep],
    }
