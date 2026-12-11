"""Build the synthetic EHR cohort: Synthea patients, trimmed and enriched, saved as FHIR bundles.

Synthea gives realistic demographics, diagnoses, stage (lung/breast), treatments and labs, but no
oncology detail trial matching needs. This script fills those gaps:

  1. Pick living patients diagnosed since 2023 (lung, breast, colorectal) from Synthea output
  2. Trim each bundle to the clinically relevant resources
  3. Draw the missing facts in Python from realistic prevalence (histology, biomarkers, ECOG,
     colorectal stage), so the cohort's mix is controlled and reproducible
  4. Write what must read like a real chart: consistent TNM detail, missing pre-treatment labs,
     a pathology report and an oncology progress note. Two writers: "claude" (varied prose, needs
     API credits) or "template" (deterministic clinical templates, free, no API calls)
  5. Add everything as FHIR resources tagged "synthetic-enrichment" and save to data/ehr_cohort/

Usage (from backend/):
  python -m scripts.build_cohort --synthea-dir <dir with out_*/fhir folders> [--lung 9 --breast 8 --colon 8]
                                 [--writer claude|template]
"""

import argparse
import asyncio
import base64
import glob
import json
import random
import sys
import uuid
from datetime import date, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from dotenv import load_dotenv  # noqa: E402

load_dotenv()

from agents.llm import JUDGE_MODEL, Usage, call_json  # noqa: E402
from ehr.fhir_common import CANCER_CONDITIONS, SYNTHETIC_TAG, TRIAL_LAB_PANEL, code_of, when  # noqa: E402
from ehr.importer import import_bundle  # noqa: E402
from ehr.trim import trim_bundle  # noqa: E402

OUT_DIR = Path(__file__).resolve().parents[1] / "data" / "ehr_cohort"
GROUP_CODES = {"lung": {"254637007"}, "breast": {"254837009"}, "colon": {"363406005", "93761005"}}


# ── Step 3: facts drawn in Python ──────────────────────────────────────────────

def pick(rng, options):
    """options: list of (value, weight)."""
    values, weights = zip(*options)
    return rng.choices(values, weights=weights)[0]


ECOG = [(0, 40), (1, 45), (2, 12), (3, 3)]


def draw_lung(rng, forced=None):
    histology = forced.get("histology") if forced else pick(rng, [("Adenocarcinoma", 70), ("Squamous cell carcinoma", 25), ("Large cell carcinoma", 5)])
    driver = forced.get("driver") if forced else (
        pick(rng, [("EGFR exon 19 deletion", 9), ("EGFR L858R", 6), ("KRAS G12C", 13), ("KRAS G12D", 6),
                   ("ALK rearrangement", 5), ("ROS1 rearrangement", 2), ("none", 59)])
        if histology == "Adenocarcinoma" else pick(rng, [("KRAS G12C", 5), ("none", 95)])
    )
    biomarkers = [
        ("EGFR", "Mutated", driver.replace("EGFR ", "")) if driver.startswith("EGFR") else ("EGFR", "Wild-type", None),
        ("ALK", "Positive (rearranged)", "EML4-ALK fusion") if driver.startswith("ALK") else ("ALK", "Negative", None),
        ("ROS1", "Positive (rearranged)", "CD74-ROS1 fusion") if driver.startswith("ROS1") else ("ROS1", "Negative", None),
        ("KRAS", "Mutated", driver.replace("KRAS ", "")) if driver.startswith("KRAS") else ("KRAS", "Wild-type", None),
        ("BRAF", "Wild-type", None),
    ]
    tps = pick(rng, [("<1%", 30), (f"{rng.randint(1, 49)}%", 35), (f"{rng.randint(50, 95)}%", 35)])
    markers = [{"name": n, "result": r, "variant": v, "value": None, "method": "NGS (tissue)"} for n, r, v in biomarkers]
    markers.append({"name": "PD-L1", "result": "Negative" if tps == "<1%" else "Positive", "variant": None,
                    "value": f"TPS {tps} (22C3)", "method": "IHC"})
    # Synthea only stages lung cancer at diagnosis (all living patients are stage I), while most lung
    # trials enrol advanced disease. Give the driver-positive profiles and ~40% of the rest a later
    # distant recurrence, recorded as a dated restaging, so the original diagnosis stays intact.
    recurrence = bool(forced) or rng.random() < 0.4
    return {"histology": histology, "biomarkers": markers, "recurrence": recurrence}


def draw_colon(rng, forced=None):
    stage = forced.get("stage") if forced and forced.get("stage") else pick(rng, [("I", 15), ("II", 25), ("III", 35), ("IV", 25)])
    profile = forced.get("profile") if forced and forced.get("profile") else pick(
        rng, [("MSI-H", 15), ("KRAS G12D", 15), ("KRAS G12V", 12), ("KRAS G13D", 8), ("KRAS G12C", 3),
              ("NRAS Q61K", 4), ("BRAF V600E", 8), ("HER2 amplified", 3), ("none", 32)])
    msi_h = profile == "MSI-H"
    braf = profile == "BRAF V600E" or (msi_h and rng.random() < 0.4)
    markers = [
        {"name": "MSI / MMR", "result": "MSI-High (dMMR, MLH1/PMS2 loss)" if msi_h else "Microsatellite stable (pMMR)",
         "variant": None, "value": None, "method": "IHC + PCR"},
        {"name": "KRAS", "result": "Mutated" if profile.startswith("KRAS") else "Wild-type",
         "variant": profile.replace("KRAS ", "") if profile.startswith("KRAS") else None, "value": None, "method": "NGS (tissue)"},
        {"name": "NRAS", "result": "Mutated" if profile.startswith("NRAS") else "Wild-type",
         "variant": "Q61K" if profile.startswith("NRAS") else None, "value": None, "method": "NGS (tissue)"},
        {"name": "BRAF", "result": "Mutated" if braf else "Wild-type", "variant": "V600E" if braf else None,
         "value": None, "method": "NGS (tissue)"},
        {"name": "HER2", "result": "Amplified" if profile == "HER2 amplified" else "Not amplified", "variant": None,
         "value": None, "method": "IHC/ISH"},
    ]
    return {"histology": "Adenocarcinoma", "stage": stage, "biomarkers": markers}


def draw_breast(rng, existing: list[dict], forced=None):
    names = {b["name"] for b in existing}
    hr_pos = any(b["name"] in ("ER", "PR") and "Positive" in (b["status"] or "") for b in existing)
    her2_pos = any(b["name"] == "HER2" and "Positive" in (b["status"] or "") for b in existing)
    histology = pick(rng, [("Invasive ductal carcinoma", 80), ("Invasive lobular carcinoma", 15), ("Mixed ductal/lobular carcinoma", 5)])
    markers = [{"name": "Ki-67", "result": "Reported", "variant": None, "value": f"{rng.choice([8, 12, 15, 20, 25, 30, 40, 55, 70])}%", "method": "IHC"}]
    brca = forced.get("brca") if forced else pick(rng, [("BRCA1", 3), ("BRCA2", 3), ("none", 94)])
    markers.append({"name": "Germline BRCA1/2", "result": "Pathogenic variant detected" if brca != "none" else "No pathogenic variant",
                    "variant": brca if brca != "none" else None, "value": None, "method": "Germline panel"})
    if hr_pos and not her2_pos:
        pik3ca = rng.random() < 0.35
        markers.append({"name": "PIK3CA", "result": "Mutated" if pik3ca else "Wild-type",
                        "variant": rng.choice(["H1047R", "E545K"]) if pik3ca else None, "value": None, "method": "NGS (tissue)"})
    if not hr_pos and not her2_pos:
        cps = rng.choice([0, 5, 12, 25, 40])
        markers.append({"name": "PD-L1", "result": "Positive" if cps >= 10 else "Negative", "variant": None,
                        "value": f"CPS {cps} (22C3)", "method": "IHC"})
    if "HER2" not in names:
        markers.append({"name": "HER2", "result": "Negative (IHC 1+)", "variant": None, "value": None, "method": "IHC"})
    return {"histology": histology, "biomarkers": markers}


# A few forced profiles so a small cohort still contains the actionable subgroups trials look for.
FORCED = {
    "lung": [{"histology": "Adenocarcinoma", "driver": "EGFR exon 19 deletion"},
             {"histology": "Adenocarcinoma", "driver": "KRAS G12C"},
             {"histology": "Adenocarcinoma", "driver": "ALK rearrangement"},
             {"histology": "Adenocarcinoma", "driver": "EGFR L858R"}],
    "colon": [{"profile": "MSI-H", "stage": "IV"}, {"profile": "BRAF V600E", "stage": "IV"}, {"profile": "KRAS G12C", "stage": "IV"}],
    "breast": [{"brca": "BRCA1"}],
}


# ── Step 4: narrative from Claude ──────────────────────────────────────────────

SYSTEM = """You write realistic synthetic oncology records for software testing. Everything you write
must be consistent with the record and facts you are given; never contradict them, and never add
biomarker results beyond those given. Return ONLY valid JSON."""

PROMPT = """Here is a synthetic patient's EHR summary and facts decided for them.

EHR SUMMARY:
{chart}

DECIDED FACTS (use exactly):
{facts}

Today is {today}. Produce JSON:
{{
  "tnm": {{"t": <e.g. "cT2a">, "n": <"cN1">, "m": <"cM0">, "overall": <AJCC 8th stage e.g. "IIB">}} or null if the summary already has T, N, M and stage group,
  "primary_site": <e.g. "Right upper lobe" / "Left breast, upper outer quadrant" / "Sigmoid colon">,
  "metastatic_sites": [<sites, only if stage IV; else []>],
  "labs": [{{"loinc": <one of {missing_labs}>, "value": <number>, "date": <YYYY-MM-DD, within 30 days after diagnosis or at the latest visit>}}],
  "pathology_report": <surgical pathology / biopsy report, 120-220 words, dated near diagnosis, stating histology, grade, site, and the biomarker results exactly as given>,
  "progress_note": <oncology progress note dated within the last 60 days, 120-200 words: current status, ECOG {ecog}, current or completed treatment consistent with the record, and plan>
}}
Lab values should be plausible for this patient (mostly normal; reflect existing comorbidities)."""


# ── Step 4 (alternative): deterministic template writer, no API calls ─────────

import re  # noqa: E402

# Representative AJCC 8th edition T/N/M for each stage group (simplified, internally consistent).
TNM_BY_STAGE = {
    "lung": {"I": [("cT1b", "cN0", "cM0", "IA2"), ("cT2a", "cN0", "cM0", "IB")],
             "II": [("cT2b", "cN0", "cM0", "IIA"), ("cT1c", "cN1", "cM0", "IIB")],
             "III": [("cT3", "cN1", "cM0", "IIIA"), ("cT2a", "cN2", "cM0", "IIIA"), ("cT4", "cN2", "cM0", "IIIB")],
             "IV": [("cT2b", "cN2", "cM1a", "IVA"), ("cT3", "cN2", "cM1c", "IVB")]},
    "colon": {"I": [("pT2", "pN0", "cM0", "I")], "II": [("pT3", "pN0", "cM0", "IIA")],
              "III": [("pT3", "pN1a", "cM0", "IIIB"), ("pT4a", "pN1b", "cM0", "IIIB")],
              "IV": [("cT3", "cN1", "cM1a", "IVA"), ("cT4a", "cN2", "cM1b", "IVB")]},
    "breast": {"I": [("cT1c", "cN0", "cM0", "IA")], "II": [("cT2", "cN0", "cM0", "IIA"), ("cT2", "cN1", "cM0", "IIB")],
               "III": [("cT3", "cN1", "cM0", "IIIA"), ("cT4b", "cN2", "cM0", "IIIB")], "IV": [("cT2", "cN1", "cM1", "IV")]},
}
PRIMARY_SITES = {
    "lung": ["Right upper lobe", "Right lower lobe", "Left upper lobe", "Left lower lobe", "Right middle lobe"],
    "colon": ["Sigmoid colon", "Ascending colon", "Descending colon", "Transverse colon", "Cecum", "Rectosigmoid junction"],
    "breast": ["Left breast, upper outer quadrant", "Right breast, upper outer quadrant", "Left breast, upper inner quadrant",
               "Right breast, lower outer quadrant"],
}
MET_SITES = {
    "lung": [("Bone", 35), ("Liver", 20), ("Adrenal gland", 15), ("Contralateral lung", 20), ("Brain", 10)],
    "colon": [("Liver", 60), ("Lung", 20), ("Peritoneum", 20)],
    "breast": [("Bone", 50), ("Liver", 25), ("Lung", 25)],
}
# (low, high) for a mostly-normal adult; unit comes from TRIAL_LAB_PANEL.
LAB_RANGES = {"718-7": (12.0, 15.5), "777-3": (170, 360), "751-8": (2.3, 6.5), "1742-6": (12, 38),
              "1920-8": (14, 34), "1975-2": (0.3, 1.0), "2160-0": (0.65, 1.1)}
GROUP_LABEL = {"lung": "lung", "colon": "colon", "breast": "breast"}
SPECIMEN = {"lung": "CT-guided core needle biopsy", "colon": "Colonoscopic biopsy", "breast": "Ultrasound-guided core needle biopsy"}


def _stage_roman(overall: str | None) -> str | None:
    m = re.search(r"\b(IV|III|II|I)", overall or "")
    return m.group(1) if m else None


def _drug_name(agent: str) -> str:
    """'10 ML Doxorubicin Hydrochloride 2 MG/ML Injection' -> 'doxorubicin hydrochloride'."""
    words = [w for w in agent.split() if not re.fullmatch(r"[\d.,/]+|MG|ML|MG/ML|MCG|HR|Injection|Oral|Tablet|Capsule|Solution|Prefilled|Syringe|Auto-Injector|Pen|Injector|Extended|Release|\[.*", w, re.I)]
    return " ".join(words).lower().strip() or agent


def _biomarker_lines(markers: list[dict]) -> list[str]:
    out = []
    for b in markers:
        detail = ", ".join(x for x in (b.get("variant"), b.get("value")) if x)
        out.append(f"{b['name']}: {b['result']}{f' ({detail})' if detail else ''} [{b['method']}]")
    return out


def template_narrative(group: str, base: dict, facts: dict, missing_labs: list[str], today: date, rng: random.Random) -> dict:
    ex = base["extraction"]
    age, sex = ex["patient_info"].get("age"), (ex["patient_info"].get("gender") or "").lower()
    dx_date = ex["diagnosis"]["date_of_diagnosis"]
    staging = ex["staging"]
    stage = facts.get("stage") or _stage_roman(staging.get("overall_stage")) or rng.choice(["II", "III"])
    rec = facts.get("recurrence")

    tnm = None
    if not (staging.get("t_stage") and staging.get("n_stage") and staging.get("m_stage")):
        t, n, m, overall = rng.choice(TNM_BY_STAGE[group][stage])
        tnm = {"t": t, "n": n, "m": m, "overall": overall}
    overall = (tnm or {}).get("overall") or stage

    primary = rng.choice(PRIMARY_SITES[group])
    mets = []
    if stage == "IV":
        k = rng.choice([1, 1, 2])
        while len(mets) < k:
            site = pick(rng, MET_SITES[group])
            if site not in mets:
                mets.append(site)

    comorb = " ".join(ex.get("key_comorbidities") or []).lower()
    labs = []
    for loinc in missing_labs:
        lo, hi = LAB_RANGES[loinc]
        v = rng.uniform(lo, hi)
        if loinc == "718-7":
            v -= 1.0 if sex == "female" else 0
            v -= 1.8 if "anemia" in comorb else 0
        if loinc == "2160-0" and "kidney" in comorb:
            v += rng.uniform(0.3, 0.7)
        labs.append({"loinc": loinc, "value": round(v, 1 if v < 20 else 0), "date": (date.fromisoformat(dx_date) + timedelta(days=rng.randint(1, 20))).isoformat()})

    grade = rng.choice(["moderately differentiated (G2)", "poorly differentiated (G3)", "moderately differentiated (G2)", "well differentiated (G1)"])
    markers = _biomarker_lines(facts["biomarkers"])
    path = (
        f"SURGICAL PATHOLOGY REPORT\nDate: {dx_date}\nSpecimen: {primary}, {SPECIMEN[group].lower()}.\n"
        f"Clinical history: {age}-year-old {sex} with a {GROUP_LABEL[group]} mass on imaging.\n\n"
        f"FINAL DIAGNOSIS:\n{primary}: {facts['histology']}, {grade}.\n"
        + ("Lymphovascular invasion: present.\n" if stage in ("III", "IV") else "Lymphovascular invasion: not identified.\n")
        + "\nANCILLARY STUDIES:\n" + "\n".join(f"- {line}" for line in markers)
        + "\n\nComment: Tumor content of the specimen is adequate for molecular testing. "
          "Results were discussed with the treating oncologist."
    )

    tx = ex.get("treatment_history") or []
    drugs = sorted({_drug_name(t["agent"]) for t in tx if t.get("line") != "Procedure"})
    procedures = sorted({t["agent"].lower() for t in tx if t.get("line") == "Procedure"})
    ongoing = any(t.get("status") == "Ongoing" for t in tx)
    if drugs or procedures:
        tx_text = "Treatment to date: " + "; ".join(filter(None, [
            f"systemic therapy with {', '.join(drugs)}" if drugs else "", ", ".join(procedures)])) + "."
    else:
        tx_text = "No cancer-directed treatment has been given yet."
    actionable = [b for b in facts["biomarkers"] if b["result"].startswith(("Mutated", "Positive (rearranged)", "MSI-High", "Amplified", "Pathogenic"))]
    ecog = facts["ecog"]
    ecog_text = {0: "fully active", 1: "restricted in strenuous activity but ambulatory", 2: "ambulatory, up more than 50% of waking hours",
                 3: "capable of limited self-care"}[ecog]
    if rec:
        plan = (f"Distant recurrence confirmed on {rec['date']} (AJCC stage {rec['overall']}; {', '.join(rec['sites']).lower()})"
                + ". First-line treatment for metastatic disease to be decided"
                + (f"; tumor harbors {', '.join(b['name'] + ' ' + (b.get('variant') or b['result']) for b in actionable)}, "
                   "so biomarker-directed therapy and biomarker-selected clinical trials were reviewed" if actionable else "")
                + ". Restaging CT chest/abdomen/pelvis and MRI brain ordered. Patient is interested in clinical trial screening.")
    elif stage == "IV":
        plan = ("Metastatic disease. Discussed systemic options"
                + (f"; tumor harbors {', '.join(b['name'] + ' ' + (b.get('variant') or b['result']) for b in actionable)}, "
                   "so biomarker-directed therapy and biomarker-selected clinical trials were reviewed" if actionable else "")
                + ". Restaging CT chest/abdomen/pelvis in 8 weeks. Patient is interested in clinical trial screening.")
    elif ongoing:
        plan = "Continue current therapy with labs before each cycle. Restaging imaging after the current course."
    else:
        plan = "Surveillance with CT imaging every 3-6 months and labs at each visit. Return sooner for new symptoms."
    note = (
        f"ONCOLOGY PROGRESS NOTE\nPatient: {age}-year-old {sex}\n\n"
        f"Diagnosis: {facts['histology']} of the {primary.lower()}, AJCC stage {overall}, diagnosed {dx_date}."
        + (f" Metastatic sites: {', '.join(mets).lower()}." if mets else "")
        + (f" Distant recurrence {rec['date']}: now stage {rec['overall']}, metastatic to {', '.join(rec['sites']).lower()}." if rec else "")
        + "\n"
        + f"{tx_text}\n\n"
        f"Interval history: Seen today for follow-up. Tolerating care without new complaints. Appetite stable.\n"
        f"Performance status: ECOG {ecog} ({ecog_text}).\n"
        f"Molecular profile: {'; '.join(markers[:4])}.\n\n"
        f"Assessment and plan: {plan}"
    )
    return {"tnm": tnm, "primary_site": primary, "metastatic_sites": mets, "labs": labs,
            "pathology_report": path, "progress_note": note}


def make_obs(code_text, value, when_date, loinc=None, category="laboratory", components=None, method=None, value_int=None):
    o = {
        "resourceType": "Observation", "id": str(uuid.uuid4()), "status": "final",
        "meta": {"tag": [SYNTHETIC_TAG]},
        "category": [{"coding": [{"system": "http://terminology.hl7.org/CodeSystem/observation-category", "code": category}]}],
        "code": {"text": code_text, **({"coding": [{"system": "http://loinc.org", "code": loinc, "display": code_text}]} if loinc else {})},
        "effectiveDateTime": when_date,
    }
    if value_int is not None:
        o["valueInteger"] = value_int
    elif isinstance(value, dict):
        o["valueQuantity"] = value
    elif value is not None:
        o["valueCodeableConcept"] = {"text": value}
    if components:
        o["component"] = components
    if method:
        o["method"] = {"text": method}
    return o


def make_note(type_text, loinc, when_date, text):
    return {
        "resourceType": "DocumentReference", "id": str(uuid.uuid4()), "status": "current",
        "meta": {"tag": [SYNTHETIC_TAG]},
        "type": {"text": type_text, "coding": [{"system": "http://loinc.org", "code": loinc, "display": type_text}]},
        "date": when_date,
        "content": [{"attachment": {"contentType": "text/plain", "data": base64.b64encode(text.encode()).decode()}}],
    }


async def enrich(group: str, trimmed: dict, rng: random.Random, forced: dict | None, usage: Usage, today: date,
                 writer: str = "claude") -> dict:
    base = import_bundle(trimmed, today)
    ex = base["extraction"]
    dx_date = ex["diagnosis"]["date_of_diagnosis"]
    near_dx = (date.fromisoformat(dx_date) + timedelta(days=7)).isoformat()

    if group == "lung":
        facts = draw_lung(rng, forced)
    elif group == "colon":
        facts = draw_colon(rng, forced)
    else:
        facts = draw_breast(rng, ex["biomarkers"], forced)
    ecog = forced.get("ecog") if forced and "ecog" in forced else pick(rng, ECOG)
    facts["ecog"] = ecog

    if facts.get("recurrence"):
        dx = date.fromisoformat(dx_date)
        earliest, latest_ = dx + timedelta(days=240), today - timedelta(days=45)
        if latest_ <= earliest:
            earliest = dx + timedelta(days=max(60, (latest_ - dx).days // 2))
        rec_date = earliest + timedelta(days=rng.randint(0, max(0, (latest_ - earliest).days)))
        t, n, m, overall = rng.choice(TNM_BY_STAGE["lung"]["IV"])
        k = rng.choice([1, 1, 2])
        sites = []
        while len(sites) < k:
            site = pick(rng, MET_SITES["lung"])
            if site not in sites:
                sites.append(site)
        facts["recurrence"] = {"date": rec_date.isoformat(), "t": t, "n": n, "m": m, "overall": overall, "sites": sites}
    else:
        facts.pop("recurrence", None)

    present = {code_of(e["resource"].get("code")) for e in trimmed["entry"] if e["resource"]["resourceType"] == "Observation"}
    missing_labs = [c for c in TRIAL_LAB_PANEL if c not in present]

    if writer == "template":
        out = template_narrative(group, base, facts, missing_labs, today, rng)
    else:
        out = await call_json(
            model=JUDGE_MODEL, system=SYSTEM, max_tokens=4000, usage=usage,
            prompt=PROMPT.format(chart=base["chart"][:12000], facts=json.dumps(facts, indent=1), today=today.isoformat(),
                                 missing_labs=missing_labs or "none (return [])", ecog=ecog),
        )

    new = [make_obs("Histology", facts["histology"], near_dx, category="laboratory")]
    if out.get("primary_site"):
        new.append(make_obs("Primary tumor site", out["primary_site"], near_dx, category="exam"))
    tnm = out.get("tnm")
    if group == "colon" and tnm:
        tnm["overall"] = tnm.get("overall") or facts["stage"]
    if tnm:
        for name, key in (("Primary tumor.clinical [Class] Cancer", "t"), ("Regional lymph nodes.clinical [Class] Cancer", "n"),
                          ("Distant metastases.clinical [Class] Cancer", "m")):
            if tnm.get(key):
                new.append(make_obs(name, f"American Joint Committee on Cancer {tnm[key]}", near_dx))
        if tnm.get("overall"):
            new.append(make_obs("Stage group.clinical Cancer", f"American Joint Committee on Cancer stage {tnm['overall']}", near_dx))
    rec = facts.get("recurrence")
    if rec:
        new.append(make_obs("Cancer disease status", "Distant recurrence (biopsy-confirmed)", rec["date"], category="exam"))
        for name, key in (("Primary tumor.clinical [Class] Cancer", "t"), ("Regional lymph nodes.clinical [Class] Cancer", "n"),
                          ("Distant metastases.clinical [Class] Cancer", "m")):
            new.append(make_obs(name, f"American Joint Committee on Cancer {rec[key]}", rec["date"]))
        new.append(make_obs("Stage group.clinical Cancer", f"American Joint Committee on Cancer stage {rec['overall']}", rec["date"]))
        for site in rec["sites"]:
            o = make_obs("Metastatic site", None, rec["date"], category="exam")
            o["valueString"] = site
            new.append(o)
    for site in out.get("metastatic_sites") or []:
        o = make_obs("Metastatic site", None, near_dx, category="exam")
        o["valueString"] = site
        new.append(o)
    for b in facts["biomarkers"]:
        comps = [{"code": {"text": "Variant"}, "valueString": b["variant"]}] if b.get("variant") else []
        if b.get("value"):
            comps.append({"code": {"text": "Value"}, "valueString": b["value"]})
        new.append(make_obs(f"Biomarker: {b['name']}", b["result"], near_dx, components=comps or None, method=b.get("method")))
    last_visit = (today - timedelta(days=rng.randint(5, 45))).isoformat()
    new.append(make_obs("ECOG Performance Status score", None, last_visit, loinc="89247-1", category="survey", value_int=ecog))
    for lab in out.get("labs") or []:
        if lab.get("loinc") in TRIAL_LAB_PANEL and isinstance(lab.get("value"), (int, float)):
            name, unit = TRIAL_LAB_PANEL[lab["loinc"]]
            new.append(make_obs(name, {"value": lab["value"], "unit": unit}, lab.get("date") or near_dx, loinc=lab["loinc"]))
    if out.get("pathology_report"):
        new.append(make_note("Surgical pathology report", "11526-1", near_dx, out["pathology_report"]))
    if out.get("progress_note"):
        new.append(make_note("Oncology progress note", "11506-3", last_visit, out["progress_note"]))

    trimmed["entry"].extend({"fullUrl": f"urn:uuid:{r['id']}", "resource": r} for r in new)
    trimmed["meta"] = {"tag": [{"system": "http://onco-health.app/tags", "code": "synthetic",
                                "display": f"Synthetic patient: Synthea record with {'Claude' if writer == 'claude' else 'template'} enrichment"}]}
    return trimmed


# ── Steps 1, 2, 5 ──────────────────────────────────────────────────────────────

def candidates(synthea_dir: Path, group: str, since: str) -> list[Path]:
    found = []
    for f in sorted(glob.glob(str(synthea_dir / f"out_{group}*" / "fhir" / "*.json"))):
        if "hospitalInformation" in f or "practitionerInformation" in f:
            continue
        b = json.load(open(f))
        rs = [e["resource"] for e in b["entry"]]
        pt = next(r for r in rs if r["resourceType"] == "Patient")
        if pt.get("deceasedDateTime"):
            continue
        onsets = [when(r) for r in rs if r["resourceType"] == "Condition" and code_of(r.get("code")) in GROUP_CODES[group]]
        other_codes = set().union(*(codes for g, codes in GROUP_CODES.items() if g != group))
        other = [r for r in rs if r["resourceType"] == "Condition" and code_of(r.get("code")) in other_codes]  # second primary
        if onsets and min(onsets) >= since and not other:
            found.append(Path(f))
    return found


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--synthea-dir", required=True, type=Path)
    ap.add_argument("--lung", type=int, default=9)
    ap.add_argument("--breast", type=int, default=8)
    ap.add_argument("--colon", type=int, default=8)
    ap.add_argument("--since", default="2023-01-01")
    ap.add_argument("--seed", type=int, default=2026)
    ap.add_argument("--writer", choices=["claude", "template"], default="claude")
    args = ap.parse_args()

    rng = random.Random(args.seed)
    today = date.today()
    usage = Usage()
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    sem = asyncio.Semaphore(6)

    jobs = []
    for group, n in (("lung", args.lung), ("breast", args.breast), ("colon", args.colon)):
        pool = candidates(args.synthea_dir, group, args.since)
        rng.shuffle(pool)
        print(f"{group}: {len(pool)} candidates, taking {min(n, len(pool))}")
        for i, path in enumerate(pool[:n]):
            forced = FORCED[group][i] if i < len(FORCED[group]) else None
            jobs.append((group, i, path, forced, random.Random(rng.random())))

    async def run(group, i, path, forced, prng):
        async with sem:
            trimmed = trim_bundle(json.load(open(path)), today)
            try:
                enriched = await enrich(group, trimmed, prng, forced, usage, today, args.writer)
            except Exception as e:  # keep going; report at the end
                return f"FAILED {path.name}: {e}"
            pid = next(e["resource"]["id"] for e in enriched["entry"] if e["resource"]["resourceType"] == "Patient")
            out = OUT_DIR / f"{group}_{i + 1:02d}_{pid[:8]}.json"
            out.write_text(json.dumps(enriched, indent=1))
            summary = import_bundle(enriched, today)
            return f"{out.name}: {summary['label']} | {len(out.read_bytes()) // 1024} KB"

    for line in await asyncio.gather(*[run(*j) for j in jobs]):
        print(line)
    print(json.dumps(usage.to_dict(), indent=1))
    if usage.errors:
        print("errors:", usage.errors[:5])


if __name__ == "__main__":
    asyncio.run(main())
