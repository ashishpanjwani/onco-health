"""Offline tests for the trial-matching benchmark (metrics, baseline, and a full run with stubbed AI)."""

import asyncio
import unittest
from unittest import mock

from evaluation import trial_benchmark as tb


class MetricsTest(unittest.TestCase):
    def test_ndcg(self):
        self.assertAlmostEqual(tb.ndcg([2, 2, 1, 0, 0]), 1.0)
        worst, middle = tb.ndcg([0, 0, 0, 1, 2, 2]), tb.ndcg([2, 0, 1, 0, 2, 0])
        self.assertLess(worst, middle)
        self.assertLess(middle, 1.0)
        self.assertEqual(tb.ndcg([0, 0, 0]), 0.0)

    def test_precision(self):
        self.assertEqual(tb.precision([2, 2, 1, 0, 2, 2]), 0.6)

    def test_random_sits_between(self):
        n, p = tb.random_expectation([2, 2, 1, 0, 0, 0])
        self.assertTrue(0 < n < 1 and 0 < p < 1)

    def test_bm25_prefers_matching_text(self):
        s = tb.bm25("metastatic EGFR lung adenocarcinoma", {"a": "EGFR mutant lung adenocarcinoma osimertinib", "b": "knee osteoarthritis"})
        self.assertGreater(s["a"], s["b"])


class RunTest(unittest.TestCase):
    def test_perfect_judge_scores_perfectly(self):
        topic_text = "62-year-old woman with metastatic EGFR lung adenocarcinoma, ECOG 1."
        labels = {"NCT00000001": 2, "NCT00000002": 2, "NCT00000003": 1, "NCT00000004": 0, "NCT00000005": 0, "NCT00000006": 1}
        dataset = {
            "topics": [{"topic_id": "2021-9", "text": topic_text, "candidates": [{"trial_id": k, "label": v} for k, v in labels.items()]}],
            "trials": {k: {"trial_id": k, "title": f"Trial {k}", "eligibility_criteria": "x"} for k in labels},
        }
        crit = [{"id": "I1", "type": "inclusion", "category": "diagnosis", "text": "NSCLC"},
                {"id": "I2", "type": "inclusion", "category": "biomarker", "text": "EGFR mutation"}]

        async def fake_criteria(trials, usage, sem):
            return {t["trial_id"]: crit for t in trials}, 0

        async def fake_judge(trial, criteria, document, profile, usage):
            # eligible: everything met; excluded: right disease, fails the biomarker; not relevant: nothing met
            label = labels[trial["trial_id"]]
            status = {2: ["satisfied", "satisfied"], 1: ["satisfied", "violated"], 0: ["violated", "violated"]}[label]
            return {"summary": "", "criteria": [{"id": c["id"], "status": st, "evidence": "metastatic EGFR lung adenocarcinoma"}
                                                for c, st in zip(criteria, status)]}

        seen = []

        async def progress(p):
            seen.append(p)

        with mock.patch.object(tb, "get_criteria", fake_criteria), mock.patch.object(tb, "judge", fake_judge):
            out = asyncio.run(tb.run_benchmark(dataset, progress))
        s = out["summary"]
        self.assertEqual(s["checked"], 6)
        self.assertEqual(s["ndcg_at_5"]["oncoagent"], 1.0)
        self.assertEqual(s["precision_at_5"]["oncoagent"], 0.4)  # only 2 eligible trials exist in the top 5
        self.assertEqual(s["eligible_kept"], 1.0)
        self.assertEqual(s["ineligible_ruled_out"], 1.0)
        self.assertEqual(s["evidence_verified_rate"], 1.0)
        self.assertEqual(out["confusion"]["eligible"]["Likely Eligible"], 2)
        self.assertEqual(seen[-1]["done"], 6)


if __name__ == "__main__":
    unittest.main()
