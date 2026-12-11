"""Unit tests for the FHIR importer. Run: python -m unittest discover tests"""

import base64
import unittest
from datetime import date

from ehr.importer import FHIRImportError, _ajcc, import_bundle


def entry(r):
    return {"fullUrl": f"urn:uuid:{r.get('id', 'x')}", "resource": r}


def concept(text, code=None, system="http://snomed.info/sct"):
    return {"text": text, **({"coding": [{"system": system, "code": code, "display": text}]} if code else {})}


BUNDLE = {
    "resourceType": "Bundle",
    "type": "collection",
    "entry": [
        entry({"resourceType": "Patient", "id": "p1", "gender": "female", "birthDate": "1966-03-14",
               "name": [{"given": ["Jane123"], "family": "Doe456"}], "identifier": [{"value": "MRN-1"}],
               "address": [{"city": "Boston", "state": "MA"}]}),
        entry({"resourceType": "Condition", "id": "c1", "onsetDateTime": "2025-05-03",
               "clinicalStatus": concept("active", "active"),
               "code": concept("Non-small cell lung cancer (disorder)", "254637007")}),
        entry({"resourceType": "Condition", "id": "c2", "onsetDateTime": "2020-01-01",
               "clinicalStatus": concept("active", "active"),
               "code": concept("Chronic kidney disease stage 3 (disorder)", "433144002")}),
        entry({"resourceType": "Observation", "id": "o1", "effectiveDateTime": "2025-05-10",
               "code": {"text": "Stage group.clinical Cancer"},
               "valueCodeableConcept": {"text": "American Joint Committee on Cancer stage IIIA"}}),
        entry({"resourceType": "Observation", "id": "o2", "effectiveDateTime": "2025-05-10",
               "code": {"text": "Biomarker: EGFR"}, "valueCodeableConcept": {"text": "Mutated"},
               "component": [{"code": {"text": "Variant"}, "valueString": "exon 19 deletion"}],
               "method": {"text": "NGS (tissue)"}}),
        entry({"resourceType": "Observation", "id": "o3", "effectiveDateTime": "2026-11-20",
               "code": {"text": "ECOG Performance Status score", "coding": [{"system": "http://loinc.org", "code": "89247-1"}]},
               "valueInteger": 1}),
        entry({"resourceType": "Observation", "id": "o4", "effectiveDateTime": "2026-11-20",
               "code": {"text": "Creatinine [Mass/volume] in Serum or Plasma"},
               "valueQuantity": {"value": 1.8, "unit": "mg/dL"}}),
        entry({"resourceType": "MedicationRequest", "id": "m1", "status": "active", "authoredOn": "2025-06-01",
               "medicationCodeableConcept": concept("osimertinib 80 MG Oral Tablet")}),
        entry({"resourceType": "DocumentReference", "id": "d1", "date": "2025-05-10",
               "type": {"text": "Surgical pathology report"},
               "content": [{"attachment": {"data": base64.b64encode(b"Adenocarcinoma, grade 2.").decode()}}]}),
    ],
}


class ImporterTests(unittest.TestCase):
    def setUp(self):
        self.r = import_bundle(BUNDLE, today=date(2026, 12, 11))
        self.ex = self.r["extraction"]

    def test_patient_and_label(self):
        self.assertEqual(self.r["name"], "Jane Doe")
        self.assertEqual(self.ex["patient_info"], {"age": 60, "gender": "Female", "mrn": "MRN-1"})
        self.assertEqual(self.r["label"], "Non-Small Cell Lung Cancer — Stage IIIA")
        self.assertEqual(self.r["external_id"], "fhir:p1")

    def test_oncology_fields(self):
        self.assertEqual(self.ex["diagnosis"]["date_of_diagnosis"], "2025-05-03")
        self.assertEqual(self.ex["biomarkers"][0]["name"], "EGFR")
        self.assertEqual(self.ex["biomarkers"][0]["variant"], "exon 19 deletion")
        self.assertEqual(self.ex["performance_status"]["score"], 1)
        self.assertEqual(self.ex["treatment_history"][0]["status"], "Ongoing")
        self.assertIn("Chronic kidney disease stage 3", self.ex["key_comorbidities"])

    def test_chart_contains_quotable_evidence(self):
        chart = self.r["chart"]
        for text in ("Biomarker: EGFR: Mutated (Variant: exon 19 deletion)", "Creatinine [Mass/volume] in Serum or Plasma: 1.8 mg/dL",
                     "ECOG Performance Status score: 1", "Adenocarcinoma, grade 2."):
            self.assertIn(text, chart)

    def test_rejects_non_cancer_and_non_bundle(self):
        with self.assertRaises(FHIRImportError):
            import_bundle({"resourceType": "Patient"})
        no_cancer = {"resourceType": "Bundle", "entry": BUNDLE["entry"][:1]}
        with self.assertRaises(FHIRImportError):
            import_bundle(no_cancer)

    def test_stage_normalisation(self):
        self.assertEqual(_ajcc("American Joint Committee on Cancer stage IIA"), "IIA")
        self.assertEqual(_ajcc("Stage 4"), "IV")
        self.assertEqual(_ajcc("American Joint Committee on Cancer cT1"), "cT1")


if __name__ == "__main__":
    unittest.main()
