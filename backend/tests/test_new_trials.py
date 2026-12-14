"""Which newly posted trials get announced. Run: python -m unittest discover tests"""

import unittest

from monitoring import MAX_NEW_TRIAL_ALERTS, pick_new_trials


def trial(tid, conditions="Non-Small Cell Lung Cancer", min_age="18 Years", sex="ALL"):
    return {"trial_id": tid, "title": tid, "cancer_type": conditions, "minimum_age": min_age,
            "maximum_age": None, "sex": sex}


def patient(pid, cancer="Non-Small Cell Lung Cancer", age=60, gender="male"):
    return {"id": pid, "label": cancer, "display_name": pid, "source": "fhir", "document": "",
            "extraction": {"diagnosis": {"primary_cancer_type": cancer}, "patient_info": {"age": age, "gender": gender}}}


PATIENTS = [patient("a"), patient("b"), patient("c", "Breast Cancer", gender="female")]


class PickNewTrialsTests(unittest.TestCase):
    def ids(self, picked):
        return [t["trial_id"] for t, _ in picked]

    def test_announces_relevant_new_trials_with_patient_count(self):
        picked = pick_new_trials({"lung": [trial("NCT1")]}, set(), PATIENTS)
        self.assertEqual(picked, [(trial("NCT1"), 2)])

    def test_skips_trials_already_announced(self):
        self.assertEqual(pick_new_trials({"lung": [trial("NCT1")]}, {"NCT1"}, PATIENTS), [])

    def test_skips_trials_no_patient_could_join(self):
        too_young_only = trial("NCT2", min_age="80 Years")
        men_only_breast = trial("NCT3", conditions="Breast Cancer", sex="MALE")
        self.assertEqual(pick_new_trials({"lung": [too_young_only], "breast": [men_only_breast]}, set(), PATIENTS), [])

    def test_trial_found_under_two_cancer_types_is_announced_once(self):
        pan = trial("NCT4", conditions="Advanced Solid Tumors")
        picked = pick_new_trials({"breast": [pan], "lung": [pan]}, set(), PATIENTS)
        self.assertEqual(self.ids(picked), ["NCT4"])
        self.assertEqual(picked[0][1], 3)

    def test_caps_announcements_per_cancer_type(self):
        many = [trial(f"NCT{i}") for i in range(10, 20)]
        self.assertEqual(len(pick_new_trials({"lung": many}, set(), PATIENTS)), MAX_NEW_TRIAL_ALERTS)


if __name__ == "__main__":
    unittest.main()
