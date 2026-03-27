import json
import os
import re

import anthropic

client = anthropic.Anthropic(api_key=os.environ.get("ANTHROPIC_API_KEY"))

# Keywords that indicate an oncology document — if none are present, reject immediately
_ONCO_KEYWORDS = {
    "cancer", "carcinoma", "tumor", "tumour", "malignancy", "malignant",
    "oncology", "oncologist", "metastasis", "metastatic", "lymphoma", "leukemia",
    "sarcoma", "melanoma", "adenocarcinoma", "pathology", "biopsy",
    "staging", "tnm", "chemotherapy", "radiation therapy", "immunotherapy",
    "egfr", "kras", "braf", "alk", "her2", "pd-l1", "brca", "ros1",
    "osimertinib", "pembrolizumab", "trastuzumab", "bevacizumab", "erlotinib",
    "neoplasm", "neoplasia", "resection", "excision", "lumpectomy", "mastectomy",
    "lobectomy", "cytology", "histology", "ecog", "karnofsky", "psa",
    "ngs", "next generation sequencing", "molecular profiling",
}


def _is_oncology_document(text: str) -> bool:
    lower = text.lower()
    return any(kw in lower for kw in _ONCO_KEYWORDS)

SYSTEM_PROMPT = """You are a clinical oncology data extraction specialist with deep expertise in
pathology reports, molecular profiling, and cancer staging. Your task is to extract structured
oncology data from unstructured clinical documents with high precision.

Extract all available information and return ONLY a valid JSON object — no prose, no markdown fences.
If a field is not mentioned in the document, set it to null.
For confidence scores, rate your certainty (0.0–1.0) based on how explicitly the information
was stated vs inferred. Explicit = 0.9+, Inferred = 0.6–0.8, Ambiguous = below 0.6."""

EXTRACTION_PROMPT = """Extract all oncology information from the following clinical document.

Return a JSON object with EXACTLY this structure:

{{
  "patient_info": {{
    "age": <integer or null>,
    "gender": <"Male" | "Female" | "Other" | null>,
    "mrn": <string or null>
  }},
  "diagnosis": {{
    "primary_cancer_type": <string, e.g. "Non-Small Cell Lung Cancer">,
    "histologic_subtype": <string, e.g. "Adenocarcinoma">,
    "laterality": <string or null, e.g. "Right upper lobe">,
    "date_of_diagnosis": <"YYYY-MM-DD" or null>
  }},
  "staging": {{
    "t_stage": <string or null, e.g. "T2a">,
    "n_stage": <string or null, e.g. "N1">,
    "m_stage": <string or null, e.g. "M0">,
    "overall_stage": <string or null, e.g. "IIA">,
    "staging_system": <string or null, e.g. "AJCC 8th Edition">
  }},
  "biomarkers": [
    {{
      "name": <string, e.g. "EGFR">,
      "status": <"Mutated" | "Wild-type" | "Positive" | "Negative" | "Rearranged" | "Amplified" | "Not tested" | "High" | "Low" | "Intermediate" | string>,
      "variant": <string or null, e.g. "Exon 19 deletion">,
      "value": <string or null, e.g. "TPS 45%">,
      "method": <string or null, e.g. "NGS" | "FISH" | "IHC" | "PCR">
    }}
  ],
  "treatment_history": [
    {{
      "agent": <string>,
      "line": <string, e.g. "1st line" | "Adjuvant" | "Neoadjuvant">,
      "status": <"Ongoing" | "Completed" | "Discontinued — PD" | "Planned" | string>,
      "start_date": <"YYYY-MM-DD" or null>,
      "end_date": <"YYYY-MM-DD" or null>,
      "best_response": <string or null, e.g. "Partial Response">
    }}
  ],
  "performance_status": {{
    "scale": <"ECOG" | "Karnofsky" | null>,
    "score": <integer or null>,
    "description": <string or null>
  }},
  "metastatic_sites": [<string>],
  "key_comorbidities": [<string>],
  "confidence_scores": {{
    "diagnosis": <float 0.0–1.0>,
    "staging": <float 0.0–1.0>,
    "biomarkers": <float 0.0–1.0>,
    "treatment_history": <float 0.0–1.0>,
    "performance_status": <float 0.0–1.0>
  }},
  "extraction_notes": <string — brief note on document quality, ambiguities, or inferences made>
}}

CLINICAL DOCUMENT:
{document}"""


async def extract_oncology_data(document: str) -> dict:
    if not _is_oncology_document(document):
        return {
            "error": "non_oncology_document",
            "message": "This document does not appear to be an oncology record. Please upload a pathology report, oncology clinic note, or cancer-related clinical document.",
        }

    prompt = EXTRACTION_PROMPT.format(document=document)

    message = client.messages.create(
        model="claude-sonnet-4-6",
        max_tokens=2048,
        messages=[{"role": "user", "content": prompt}],
        system=SYSTEM_PROMPT,
    )

    raw = message.content[0].text.strip()

    # Strip markdown fences if model wraps output
    raw = re.sub(r"^```(?:json)?\s*", "", raw)
    raw = re.sub(r"\s*```$", "", raw)

    try:
        result = json.loads(raw)
    except json.JSONDecodeError as e:
        return {
            "error": f"Failed to parse extraction output: {str(e)}",
            "raw_output": raw,
        }

    return result
