"""Shared FHIR helpers: code sets and small accessors used by the trimmer and importer."""

import re

# SNOMED codes for the cancers in the synthetic cohort.
CANCER_CONDITIONS = {
    "254637007": "Non-Small Cell Lung Cancer",
    "254632001": "Small Cell Lung Cancer",
    "424132000": "Non-Small Cell Lung Cancer",  # NSCLC, TNM stage 1
    "425048006": "Non-Small Cell Lung Cancer",  # stage 2
    "422968005": "Non-Small Cell Lung Cancer",  # stage 3
    "423121009": "Non-Small Cell Lung Cancer",  # stage 4
    "254837009": "Breast Cancer",
    "363406005": "Colorectal Cancer",
    "93761005": "Colorectal Cancer",
    "109838007": "Colorectal Cancer",
    "94260004": "Colorectal Cancer",
}
# Stage-specific NSCLC condition codes → overall stage
NSCLC_STAGE_CODES = {"424132000": "I", "425048006": "II", "422968005": "III", "423121009": "IV"}

CANCER_KEYWORDS = re.compile(
    r"cancer|neoplasm|carcinoma|tumou?r|metasta|lymph node|receptor|her2|erbb2|stage group|polyp|"
    r"chemotherapy|radiation|mastectomy|lumpectomy|colectomy|lobectomy|resection|biopsy|colonoscopy|"
    r"excision|sentinel|\b(?:egfr|alk|kras|braf|msi)\b|pd-l1|mismatch|ecog|performance status",
    re.I,
)

CANCER_DRUGS = re.compile(
    r"cisplatin|carboplatin|paclitaxel|docetaxel|etoposide|pemetrexed|doxorubicin|epirubicin|"
    r"cyclophosphamide|tamoxifen|toremifene|exemestane|anastrozole|letrozole|fluorouracil|"
    r"oxaliplatin|leucovorin|capecitabine|irinotecan|bevacizumab|trastuzumab|pembrolizumab|"
    r"osimertinib|nivolumab|atezolizumab|durvalumab",
    re.I,
)

# Lab panel most trials check (LOINC). Used to find gaps worth filling in enrichment.
TRIAL_LAB_PANEL = {
    "718-7": ("Hemoglobin [Mass/volume] in Blood", "g/dL"),
    "777-3": ("Platelets [#/volume] in Blood by Automated count", "10*3/uL"),
    "751-8": ("Neutrophils [#/volume] in Blood by Automated count", "10*3/uL"),
    "1742-6": ("Alanine aminotransferase [Enzymatic activity/volume] in Serum or Plasma", "U/L"),
    "1920-8": ("Aspartate aminotransferase [Enzymatic activity/volume] in Serum or Plasma", "U/L"),
    "1975-2": ("Bilirubin.total [Mass/volume] in Serum or Plasma", "mg/dL"),
    "2160-0": ("Creatinine [Mass/volume] in Serum or Plasma", "mg/dL"),
}

SYNTHETIC_TAG = {"system": "http://onco-health.app/tags", "code": "synthetic-enrichment",
                 "display": "Added by Claude to a Synthea record (synthetic)"}


def coding(concept: dict | None) -> dict:
    return ((concept or {}).get("coding") or [{}])[0]


def display(concept: dict | None) -> str:
    c = concept or {}
    return c.get("text") or coding(c).get("display") or ""


def code_of(concept: dict | None) -> str:
    return coding(concept).get("code", "")


def clean_display(text: str) -> str:
    """'Malignant neoplasm of breast (disorder)' -> 'Malignant neoplasm of breast'."""
    return re.sub(r"\s*\((disorder|finding|procedure|situation|qualifier value|observable entity)\)$", "", text or "").strip()


def clean_name(name: str) -> str:
    """Synthea appends digits to names ('Tina856'); drop them."""
    return re.sub(r"\d+", "", name or "").strip()


def when(resource: dict) -> str:
    """Best date for a resource, as YYYY-MM-DD ('' if none)."""
    for key in ("effectiveDateTime", "onsetDateTime", "authoredOn", "recordedDate", "date", "issued"):
        if resource.get(key):
            return resource[key][:10]
    for key in ("performedPeriod", "effectivePeriod"):
        if resource.get(key, {}).get("start"):
            return resource[key]["start"][:10]
    return resource.get("performedDateTime", "")[:10]


def is_synthetic(resource: dict) -> bool:
    return any(t.get("code") == SYNTHETIC_TAG["code"] for t in resource.get("meta", {}).get("tag", []))
