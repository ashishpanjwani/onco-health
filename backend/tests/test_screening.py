"""Incremental screening: only new or changed patients are checked again. Run: python -m unittest discover tests"""

import asyncio
import unittest
from unittest import mock

from agents import screening

TRIAL = {
    "trial_id": "NCT00000001", "title": "EGFR lung trial", "cancer_type": "Non-Small Cell Lung Cancer",
    "eligibility_criteria": "Inclusion Criteria:\n* EGFR mutation\nExclusion Criteria:\n* Brain metastases",
    "minimum_age": "18 Years", "maximum_age": None, "sex": "ALL",
}
CRITERIA = [
    {"id": "I1", "type": "inclusion", "category": "biomarker", "text": "EGFR mutation"},
    {"id": "E1", "type": "exclusion", "category": "other", "text": "Brain metastases"},
]


def patient(pid, document, cancer="Non-Small Cell Lung Cancer"):
    return {"id": pid, "label": cancer, "display_name": pid, "source": "fhir", "document": document,
            "extraction": {"diagnosis": {"primary_cancer_type": cancer}, "patient_info": {"age": 60}}}


class ScreeningReuseTests(unittest.TestCase):
    def setUp(self):
        self.judged = []

        async def fake_criteria(trials, usage, sem):
            return {trials[0]["trial_id"]: CRITERIA}, 1

        async def fake_judge(trial, criteria, document, profile, usage):
            self.judged.append(document)
            egfr = "EGFR" in document
            return {"criteria": [
                {"id": "I1", "status": "satisfied" if egfr else "violated", "evidence": "EGFR" if egfr else None},
                {"id": "E1", "status": "unknown"},
            ]}

        patches = [mock.patch.object(screening, "get_criteria", fake_criteria),
                   mock.patch.object(screening, "judge", fake_judge)]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)

    def run_screen(self, patients, previous=None, trial=TRIAL):
        return asyncio.run(screening.screen_patients(trial, patients, previous))

    def test_first_run_checks_everyone_relevant(self):
        out = self.run_screen([patient("a", "EGFR L858R"), patient("b", "KRAS G12C"), patient("c", "x", "Breast Cancer")])
        self.assertEqual(out["stats"]["newly_checked"], 2)
        self.assertEqual(out["stats"]["skipped"], 1)
        self.assertEqual(sorted(out["newly_checked"]), ["a", "b"])
        self.assertTrue(all(r.get("record_hash") for r in out["results"] if r.get("eligibility_verdict")))

    def test_unchanged_patients_keep_their_result(self):
        first = self.run_screen([patient("a", "EGFR L858R"), patient("b", "KRAS G12C")])
        self.judged.clear()
        second = self.run_screen([patient("a", "EGFR L858R"), patient("b", "KRAS G12C")], first)
        self.assertEqual(self.judged, [])
        self.assertEqual(second["stats"]["newly_checked"], 0)
        self.assertEqual(second["stats"]["reused"], 2)
        self.assertEqual(second["stats"]["verdicts"], first["stats"]["verdicts"])

    def test_new_and_changed_patients_are_checked_again(self):
        first = self.run_screen([patient("a", "EGFR L858R"), patient("b", "KRAS G12C")])
        self.judged.clear()
        second = self.run_screen(
            [patient("a", "EGFR L858R"), patient("b", "KRAS G12C, now EGFR exon 19"), patient("d", "EGFR")], first
        )
        self.assertEqual(sorted(second["newly_checked"]), ["b", "d"])
        self.assertEqual(second["stats"]["reused"], 1)
        b = next(r for r in second["results"] if r["patient_id"] == "b")
        self.assertNotEqual(b["eligibility_verdict"], "Likely Ineligible")

    def test_changed_criteria_rechecks_everyone(self):
        first = self.run_screen([patient("a", "EGFR L858R")])
        self.judged.clear()
        changed = TRIAL | {"eligibility_criteria": TRIAL["eligibility_criteria"] + "\n* ECOG 0-1"}
        second = self.run_screen([patient("a", "EGFR L858R")], first, trial=changed)
        self.assertEqual(second["stats"]["newly_checked"], 1)
        self.assertEqual(len(self.judged), 1)


if __name__ == "__main__":
    unittest.main()
