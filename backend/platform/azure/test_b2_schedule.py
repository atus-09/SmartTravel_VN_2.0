import unittest
from datetime import date

from b2_schedule import merge_rules, warm_rules

TODAY = date(2026, 12, 28)


class ScheduleTests(unittest.TestCase):
    def test_dates_are_explicit_in_vietnam_time(self):
        metadata = warm_rules(date(2026, 12, 29), 2, 18, TODAY)[0]["custom"]["metadata"]
        self.assertEqual(metadata, {"timezone": "Asia/Ho_Chi_Minh", "start": "50 7 29-30 12 *",
                                    "end": "0 18 29-30 12 *", "desiredReplicas": "1"})

    def test_window_across_months_is_split(self):
        rules = warm_rules(date(2026, 12, 30), 4, 16, TODAY)
        self.assertEqual([rule["custom"]["metadata"]["start"] for rule in rules],
                         ["50 7 30-31 12 *", "50 7 1-2 1 *"])
        self.assertEqual(len({rule["name"] for rule in rules}), 2)

    def test_unsafe_windows_are_rejected(self):
        for start, days, end in [(TODAY, 0, 16), (TODAY, 8, 16), (TODAY, 1, 24), (date(2026, 12, 27), 1, 16),
                                 (date(2027, 3, 1), 1, 16)]:
            with self.subTest(start=start, days=days, end=end), self.assertRaises(ValueError):
                warm_rules(start, days, end, TODAY)

    def test_other_scalers_survive_and_off_removes_only_the_window(self):
        existing = [{"name": "http-scaler"}, {"name": "rabbitmq-inbox-scaler", "custom": {"auth": [{"secretRef": "x"}]}},
                    {"name": "warm-window-11"}]
        warm = warm_rules(TODAY, 1, 16, TODAY)
        self.assertEqual(merge_rules(existing, warm), existing[:2] + warm)
        self.assertEqual(merge_rules(existing, []), existing[:2])


if __name__ == "__main__":
    unittest.main()
