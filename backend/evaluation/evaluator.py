import json
import os
import re

import anthropic

from agents.extraction_agent import extract_oncology_data

client = anthropic.Anthropic(api_key=os.environ.get("ANTHROPIC_API_KEY"))

# Fields scored with exact/fuzzy match
CATEGORICAL_FIELDS = [
    ("diagnosis.primary_cancer_type", "Cancer Type"),
    ("diagnosis.histologic_subtype", "Histologic Subtype"),
    ("staging.t_stage", "T Stage"),
    ("staging.n_stage", "N Stage"),
    ("staging.m_stage", "M Stage"),
    ("staging.overall_stage", "Overall Stage"),
    ("performance_status.score", "ECOG Score"),
]


def _get_nested(obj: dict, path: str):
    """Safely get a nested value by dot-notation path."""
    keys = path.split(".")
    for key in keys:
        if not isinstance(obj, dict):
            return None
        obj = obj.get(key)
    return obj


def _normalize(val) -> str:
    if val is None:
        return ""
    return str(val).strip().lower()


def _score_categorical(predicted, expected) -> float:
    p = _normalize(predicted)
    e = _normalize(expected)
    if not e:
        return 1.0  # nothing to compare
    if p == e:
        return 1.0
    # Partial credit: one contains the other
    if p and (p in e or e in p):
        return 0.5
    return 0.0


def _score_biomarkers(predicted_bms: list, expected_bms: list) -> dict:
    """Score biomarker extraction: match by name, check status."""
    if not expected_bms:
        return {"score": 1.0, "matched": [], "missed": [], "extra": []}

    matched = []
    missed = []

    pred_map = {_normalize(b.get("name", "")): b for b in (predicted_bms or [])}

    for exp_bm in expected_bms:
        name_key = _normalize(exp_bm.get("name", ""))
        pred_bm = pred_map.get(name_key)

        if pred_bm is None:
            missed.append(exp_bm["name"])
        else:
            status_score = _score_categorical(pred_bm.get("status"), exp_bm.get("status"))
            matched.append({
                "name": exp_bm["name"],
                "expected_status": exp_bm.get("status"),
                "predicted_status": pred_bm.get("status"),
                "status_correct": status_score == 1.0,
            })

    pred_names = set(pred_map.keys())
    exp_names = {_normalize(b["name"]) for b in expected_bms}
    extra = [n for n in pred_names if n not in exp_names and n]

    total = len(expected_bms)
    correct = sum(1 for m in matched if m["status_correct"])
    score = correct / total if total > 0 else 1.0

    return {"score": round(score, 3), "matched": matched, "missed": missed, "extra": extra}


async def _llm_judge_field(field_name: str, predicted: str, expected: str) -> float:
    """Use Claude as judge for free-text fields (0.0–1.0)."""
    if not expected:
        return 1.0
    if not predicted:
        return 0.0

    prompt = f"""You are evaluating a clinical NLP extraction system.
Field: {field_name}
Expected value: {expected}
Predicted value: {predicted}

Score the prediction from 0.0 to 1.0:
- 1.0 = Semantically identical or clinically equivalent
- 0.7 = Mostly correct, minor wording difference
- 0.5 = Partially correct
- 0.0 = Wrong or missing

Respond with ONLY a number between 0.0 and 1.0."""

    message = client.messages.create(
        model="claude-sonnet-4-6",
        max_tokens=10,
        messages=[{"role": "user", "content": prompt}],
    )
    try:
        return float(message.content[0].text.strip())
    except ValueError:
        return 0.5


async def _score_case(case: dict, prediction: dict) -> dict:
    gt = case["ground_truth"]
    field_scores = {}
    details = []

    # Score categorical fields
    for path, label in CATEGORICAL_FIELDS:
        expected = _get_nested(gt, path)
        predicted = _get_nested(prediction, path)
        score = _score_categorical(predicted, expected)
        field_scores[label] = score
        details.append({
            "field": label,
            "expected": expected,
            "predicted": predicted,
            "score": score,
            "method": "exact_match",
        })

    # Score biomarkers
    bm_result = _score_biomarkers(
        prediction.get("biomarkers", []),
        gt.get("biomarkers", []),
    )
    field_scores["Biomarkers"] = bm_result["score"]
    details.append({
        "field": "Biomarkers",
        "expected": f"{len(gt.get('biomarkers', []))} biomarkers",
        "predicted": f"{len(prediction.get('biomarkers', []))} extracted",
        "score": bm_result["score"],
        "method": "biomarker_match",
        "breakdown": bm_result,
    })

    # Completeness: % of expected non-null fields that were extracted
    expected_fields = [
        "diagnosis.primary_cancer_type", "diagnosis.histologic_subtype",
        "staging.overall_stage", "staging.t_stage", "staging.n_stage", "staging.m_stage",
        "performance_status.score",
    ]
    extracted_count = sum(
        1 for f in expected_fields if _get_nested(prediction, f) is not None
    )
    completeness = extracted_count / len(expected_fields)

    all_scores = list(field_scores.values())
    overall = sum(all_scores) / len(all_scores)

    return {
        "case_id": case["id"],
        "label": case["label"],
        "overall_score": round(overall, 3),
        "completeness": round(completeness, 3),
        "field_scores": field_scores,
        "details": details,
        "extraction_notes": prediction.get("extraction_notes", ""),
        "confidence_scores": prediction.get("confidence_scores", {}),
    }


def _compute_aggregate(case_results: list) -> dict:
    if not case_results:
        return {}

    all_field_scores = {}
    for result in case_results:
        for field, score in result["field_scores"].items():
            all_field_scores.setdefault(field, []).append(score)

    per_field_avg = {
        field: round(sum(scores) / len(scores), 3)
        for field, scores in all_field_scores.items()
    }

    overall_scores = [r["overall_score"] for r in case_results]
    completeness_scores = [r["completeness"] for r in case_results]
    avg_overall = sum(overall_scores) / len(overall_scores)

    # Precision / Recall approximation over biomarker field
    bm_scores = [r["field_scores"].get("Biomarkers", 0) for r in case_results]
    avg_bm = sum(bm_scores) / len(bm_scores) if bm_scores else 0

    # F1 approximation (treating avg_overall as precision ≈ recall for balanced eval)
    precision = avg_overall
    recall = sum(completeness_scores) / len(completeness_scores)
    f1 = (2 * precision * recall / (precision + recall)) if (precision + recall) > 0 else 0

    return {
        "total_cases": len(case_results),
        "average_overall_score": round(avg_overall, 3),
        "average_completeness": round(recall, 3),
        "precision": round(precision, 3),
        "recall": round(recall, 3),
        "f1_score": round(f1, 3),
        "biomarker_accuracy": round(avg_bm, 3),
        "per_field_accuracy": per_field_avg,
    }


async def run_evaluation(eval_cases: list) -> dict:
    case_results = []

    for case in eval_cases:
        try:
            prediction = await extract_oncology_data(case["document"])
            scored = await _score_case(case, prediction)
            case_results.append(scored)
        except Exception as e:
            case_results.append({
                "case_id": case["id"],
                "label": case["label"],
                "error": str(e),
                "overall_score": 0.0,
            })

    aggregate = _compute_aggregate(case_results)

    return {
        "aggregate": aggregate,
        "cases": case_results,
    }
