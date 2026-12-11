"""Unit tests for the deterministic parts of the trial matcher. Run: python -m unittest discover tests"""

import unittest

from agents.trial_matcher import prefilter, rank, score_trial, verify_evidence


def r(status, category="other"):
    return {"status": status, "category": category}


class ScoreTests(unittest.TestCase):
    def test_any_violation_is_ineligible_and_scaled_down(self):
        verdict, score, counts = score_trial([r("satisfied", "diagnosis")] * 9 + [r("violated", "biomarker")])
        self.assertEqual(verdict, "Likely Ineligible")
        self.assertAlmostEqual(score, 0.27)
        self.assertEqual(counts["violated"], 1)

    def test_all_key_satisfied_is_eligible_even_with_open_labs(self):
        verdict, score, _ = score_trial(
            [r("satisfied", "diagnosis"), r("satisfied", "biomarker"), r("unknown", "labs_organ_function")]
        )
        self.assertEqual(verdict, "Likely Eligible")
        self.assertAlmostEqual(score, 2.5 / 3, places=3)

    def test_unknown_key_criterion_is_potential(self):
        verdict, _, _ = score_trial([r("satisfied", "diagnosis"), r("unknown", "biomarker")])
        self.assertEqual(verdict, "Potentially Eligible")

    def test_generic_criteria_alone_are_not_enough(self):
        verdict, _, _ = score_trial([r("satisfied", "performance_status"), r("satisfied", "demographics")])
        self.assertEqual(verdict, "Potentially Eligible")

    def test_no_key_criteria_is_potential(self):
        verdict, _, _ = score_trial([r("satisfied", "labs_organ_function")])
        self.assertEqual(verdict, "Potentially Eligible")


class EvidenceTests(unittest.TestCase):
    DOC = "Molecular testing:   EGFR exon 21 L858R mutation detected.\nECOG performance status 1."

    def test_exact_quote_with_whitespace_and_case_differences(self):
        self.assertTrue(verify_evidence("egfr exon 21 L858R mutation detected", self.DOC))

    def test_elided_quote(self):
        self.assertTrue(verify_evidence("EGFR exon 21 ... ECOG performance status 1", self.DOC))

    def test_invented_quote_rejected(self):
        self.assertFalse(verify_evidence("ALK rearrangement negative", self.DOC))
        self.assertFalse(verify_evidence(None, self.DOC))


class PrefilterTests(unittest.TestCase):
    def test_age_and_sex(self):
        trials = [
            {"trial_id": "a", "minimum_age": "18 Years", "maximum_age": None, "sex": "ALL"},
            {"trial_id": "b", "minimum_age": "65 Years", "sex": "ALL"},
            {"trial_id": "c", "minimum_age": "18 Years", "sex": "MALE"},
            {"trial_id": "d"},  # no data -> kept
        ]
        kept = prefilter(trials, {"patient_info": {"age": "58", "gender": "Female"}})
        self.assertEqual([t["trial_id"] for t in kept], ["a", "d"])


class RankTests(unittest.TestCase):
    def test_us_breaks_near_ties_but_not_clinical_fit(self):
        m = lambda tid, v, s, us: {"trial_id": tid, "eligibility_verdict": v, "match_score": s, "us_sites": us}
        ranked = rank([
            m("india_close", "Likely Eligible", 0.81, 0),
            m("us_close", "Likely Eligible", 0.80, 3),
            m("india_better", "Likely Eligible", 0.95, 0),
            m("us_ineligible", "Likely Ineligible", 0.29, 10),
        ])
        self.assertEqual([x["trial_id"] for x in ranked], ["india_better", "us_close", "india_close", "us_ineligible"])


if __name__ == "__main__":
    unittest.main()
