"""Map a FHIR R4 bundle to OncoAgent's patient record, deterministically (no LLM call).

Produces:
- extraction: the same schema the extraction agent returns, so trial matching and
  visit prep work unchanged
- chart: a readable chart summary used as the patient's document; trial matching quotes
  evidence from it
"""

import base64
from datetime import date

from ehr.fhir_common import (
    CANCER_CONDITIONS, CANCER_DRUGS, NSCLC_STAGE_CODES, clean_display, clean_name, code_of, display, when,
)

ECOG_LOINC = "89247-1"


class FHIRImportError(ValueError):
    pass


def _age(birth: str, today: date) -> int | None:
    try:
        b = date.fromisoformat(birth[:10])
    except ValueError:
        return None
    return today.year - b.year - ((today.month, today.day) < (b.month, b.day))


def _value(o: dict) -> str:
    if o.get("valueQuantity"):
        q = o["valueQuantity"]
        v = q.get("value")
        v = round(v, 2) if isinstance(v, float) else v
        return f"{v} {q.get('unit', '')}".strip()
    if o.get("valueCodeableConcept"):
        return clean_display(display(o["valueCodeableConcept"]))
    if o.get("valueString"):
        return o["valueString"]
    if o.get("component"):
        parts = [f"{display(c.get('code'))}: {_value(c)}" for c in o["component"]]
        return "; ".join(p for p in parts if not p.endswith(": "))
    return ""


ROMAN = {"0": "0", "1": "I", "2": "II", "3": "III", "4": "IV"}


def _ajcc(value: str) -> str:
    """'American Joint Committee on Cancer stage IIA' -> 'IIA'; 'American Joint Committee on Cancer cT1' -> 'cT1';
    'Stage 4' -> 'IV'."""
    v = value.replace("American Joint Committee on Cancer", "").replace("stage", "").replace("Stage", "").strip()
    return ROMAN.get(v, v)


def import_bundle(bundle: dict, today: date | None = None) -> dict:
    if bundle.get("resourceType") != "Bundle":
        raise FHIRImportError("Not a FHIR Bundle")
    today = today or date.today()
    rs = [e.get("resource", {}) for e in bundle.get("entry", [])]
    by_type: dict[str, list] = {}
    for r in rs:
        by_type.setdefault(r.get("resourceType"), []).append(r)

    patients = by_type.get("Patient", [])
    if not patients:
        raise FHIRImportError("Bundle has no Patient resource")
    pt = patients[0]
    name = (pt.get("name") or [{}])[0]
    full_name = " ".join(clean_name(n) for n in name.get("given", []) + [name.get("family", "")]).strip()
    mrn = next((i.get("value") for i in pt.get("identifier", []) if i.get("value")), pt.get("id"))
    age = _age(pt.get("birthDate", ""), today)
    gender = (pt.get("gender") or "").capitalize() or None
    addr = (pt.get("address") or [{}])[0]

    # ── Diagnosis ──
    conditions = by_type.get("Condition", [])
    cancer = sorted((c for c in conditions if code_of(c.get("code")) in CANCER_CONDITIONS), key=when)
    if not cancer:
        raise FHIRImportError("No supported cancer diagnosis (lung, breast, colorectal) in this record")
    primary = cancer[0]
    cancer_type = CANCER_CONDITIONS[code_of(primary.get("code"))]
    comorbidities = [
        clean_display(display(c.get("code"))) for c in conditions
        if c not in cancer and code_of(c.get("clinicalStatus")) == "active"
    ]

    obs = sorted(by_type.get("Observation", []), key=when)

    def latest(match) -> dict | None:
        found = [o for o in obs if match(display(o.get("code")), o)]
        return found[-1] if found else None

    histology = latest(lambda n, o: n.lower().startswith("histolog"))
    site = latest(lambda n, o: n.lower().startswith("primary tumor site") or n.lower() == "laterality")

    # ── Staging ──
    t = latest(lambda n, o: n.startswith("Primary tumor.clinical") or n.startswith("Primary tumor.pathology"))
    n_ = latest(lambda n, o: n.startswith("Regional lymph nodes"))
    m = latest(lambda n, o: n.startswith("Distant metastases"))
    stage_obs = [o for o in obs if display(o.get("code")).startswith("Stage group")]
    overall = None
    for o in stage_obs:  # prefer AJCC substage (e.g. IIA) over plain "Stage 2"
        v = _value(o)
        if "American Joint Committee" in v or overall is None:
            overall = _ajcc(v).replace("Stage ", "")
    if overall is None:
        for c in cancer:
            if code_of(c.get("code")) in NSCLC_STAGE_CODES:
                overall = NSCLC_STAGE_CODES[code_of(c.get("code"))]
    staging = {
        "t_stage": _ajcc(_value(t)) if t else None,
        "n_stage": _ajcc(_value(n_)) if n_ else None,
        "m_stage": _ajcc(_value(m)) if m else None,
        "overall_stage": f"Stage {overall}" if overall else None,
        "staging_system": "AJCC 8th Edition" if (t or stage_obs) else None,
    }

    # ── Biomarkers ──
    # Enriched biomarkers carry code.text "Biomarker: <name>"; Synthea's breast receptors use LOINC displays.
    biomarkers = []
    for o in obs:
        n = display(o.get("code"))
        text = (o.get("code") or {}).get("text") or ""
        if text.startswith("Biomarker:"):
            biomarkers.append({
                "name": text.split(":", 1)[1].strip(),
                "status": _value(o),
                "variant": next((c.get("valueString") for c in o.get("component", []) if display(c.get("code")) == "Variant"), None),
                "value": next((c.get("valueString") for c in o.get("component", []) if display(c.get("code")) == "Value"), None),
                "method": (o.get("method") or {}).get("text"),
            })
        elif "Estrogen receptor" in n and "Progesterone" not in n:
            biomarkers.append({"name": "ER", "status": _value(o), "variant": None, "value": None, "method": "IHC"})
        elif "Progesterone receptor" in n and "Estrogen" not in n:
            biomarkers.append({"name": "PR", "status": _value(o), "variant": None, "value": None, "method": "IHC"})
        elif n.startswith("HER2 [Presence]"):
            biomarkers.append({"name": "HER2", "status": _value(o), "variant": None, "value": None, "method": "IHC"})
        elif n.startswith("ERBB2 gene duplication") and _value(o):
            biomarkers.append({"name": "HER2 (ERBB2) amplification", "status": _value(o), "variant": None, "value": None, "method": "FISH"})

    # ── Performance status ──
    ecog = latest(lambda n, o: code_of(o.get("code")) == ECOG_LOINC or "ECOG" in n)
    performance = {"scale": "ECOG", "score": ecog["valueInteger"] if ecog and "valueInteger" in ecog else None,
                   "description": None}

    # ── Treatments ──
    def period(r):
        p = r.get("performedPeriod") or {}
        return p.get("start", when(r))[:10], (p.get("end") or "")[:10]

    treatments = []
    for r in sorted(by_type.get("MedicationRequest", []), key=when):
        drug = display(r.get("medicationCodeableConcept"))
        if CANCER_DRUGS.search(drug):
            ongoing = r.get("status") == "active"
            treatments.append({"agent": drug, "line": "1st line", "status": "Ongoing" if ongoing else "Completed",
                               "start_date": when(r), "end_date": None, "best_response": None})
    for r in sorted(by_type.get("Procedure", []), key=when):
        start, end = period(r)
        treatments.append({"agent": clean_display(display(r.get("code"))), "line": "Procedure", "status": "Completed",
                           "start_date": start, "end_date": end or None, "best_response": None})
    response = latest(lambda n, o: n == "Response to cancer treatment")
    if response and treatments:
        treatments[0]["best_response"] = _value(response)

    mets = [_value(o) for o in obs if display(o.get("code")).startswith("Site of distant metastasis") and _value(o) not in ("None", "")]
    mets += [o.get("valueString") for o in obs if display(o.get("code")) == "Metastatic site" and o.get("valueString")]

    extraction = {
        "patient_info": {"age": age, "gender": gender, "mrn": mrn},
        "diagnosis": {
            "primary_cancer_type": cancer_type,
            "histologic_subtype": _value(histology) if histology else None,
            "laterality": _value(site) if site else None,
            "date_of_diagnosis": when(primary),
        },
        "staging": staging,
        "biomarkers": biomarkers,
        "treatment_history": [t for t in treatments if t["line"] != "Procedure" or "chemo" in t["agent"].lower()
                              or "radiation" in t["agent"].lower() or "ectomy" in t["agent"].lower()],
        "performance_status": performance,
        "metastatic_sites": mets,
        "key_comorbidities": comorbidities[:12],
        "confidence_scores": {},
        "extraction_notes": "Imported from structured EHR data (FHIR); values are as recorded, not inferred.",
    }

    label = cancer_type + (f" — {staging['overall_stage']}" if staging["overall_stage"] else "")
    chart = _render_chart(full_name, age, gender, mrn, addr, conditions, cancer, obs, by_type, extraction)
    return {"label": label, "extraction": extraction, "chart": chart, "external_id": f"fhir:{pt.get('id')}",
            "name": full_name}


def _render_chart(full_name, age, gender, mrn, addr, conditions, cancer, obs, by_type, extraction) -> str:
    L = [
        "ELECTRONIC HEALTH RECORD — imported via FHIR",
        f"Patient: {full_name}, {age}-year-old {(gender or '').lower()}   MRN: {mrn}",
    ]
    if addr:
        L.append(f"Location: {addr.get('city', '')}, {addr.get('state', '')}, {addr.get('country', 'US')}")

    L += ["", "PROBLEM LIST"]
    for c in sorted(conditions, key=when):
        status = code_of(c.get("clinicalStatus")) or "unknown"
        L.append(f"- {clean_display(display(c.get('code')))} (onset {when(c)}; {status})")

    cancer_obs = [o for o in obs if not o.get("valueQuantity") or "tumor" in display(o.get("code")).lower()
                  or "lymph" in display(o.get("code")).lower()]
    cancer_obs = [o for o in cancer_obs if display(o.get("code")) not in ("Tobacco smoking status",)]
    onc = [o for o in cancer_obs if o.get("valueCodeableConcept") or o.get("valueString") or o.get("valueInteger") is not None
           or o.get("component") or o.get("valueQuantity")]
    labs = [o for o in obs if o.get("valueQuantity") and o not in onc]

    L += ["", "ONCOLOGY FINDINGS (staging, pathology, biomarkers, performance status)"]
    for o in onc:
        name = (o.get("code") or {}).get("text") or display(o.get("code"))
        val = _value(o) if "valueInteger" not in o else str(o["valueInteger"])
        extra = "; ".join(f"{display(c.get('code'))}: {c['valueString']}" for c in o.get("component", []) if c.get("valueString"))
        if extra and extra not in val:
            val = f"{val} ({extra})"
        method = f" [{o['method']['text']}]" if o.get("method", {}).get("text") else ""
        L.append(f"- {when(o)}  {name}: {val}{method}")

    L += ["", "TREATMENT HISTORY"]
    for r in sorted(by_type.get("Procedure", []), key=when):
        p = r.get("performedPeriod") or {}
        span = f"{p.get('start', '')[:10]} to {p.get('end', '')[:10]}" if p.get("end") and p.get("end")[:10] != p.get("start", "")[:10] else when(r)
        note = f" ({r['note'][0]['text']})" if r.get("note") else ""
        L.append(f"- {clean_display(display(r.get('code')))}: {span}{note}")
    meds = sorted(by_type.get("MedicationRequest", []), key=when)
    for r in meds:
        drug = display(r.get("medicationCodeableConcept"))
        if CANCER_DRUGS.search(drug):
            note = f" ({r['note'][0]['text']})" if r.get("note") else ""
            L.append(f"- {drug}: started {when(r)}; {r.get('status')}{note}")

    active = [display(r.get("medicationCodeableConcept")) for r in meds
              if r.get("status") == "active" and not CANCER_DRUGS.search(display(r.get("medicationCodeableConcept")))]
    if active:
        L += ["", "ACTIVE MEDICATIONS"] + [f"- {m}" for m in active]

    if labs:
        L += ["", "MOST RECENT LABS AND VITALS"]
        for o in sorted(labs, key=lambda o: display(o.get("code"))):
            L.append(f"- {display(o.get('code'))}: {_value(o)} ({when(o)})")

    notes = by_type.get("DocumentReference", [])
    for d in sorted(notes, key=when):
        for content in d.get("content", []):
            data = content.get("attachment", {}).get("data")
            if data:
                L += ["", f"--- {display(d.get('type')) or 'Clinical note'} ({when(d)}) ---",
                      base64.b64decode(data).decode("utf-8", "replace").strip()]
    return "\n".join(L)
