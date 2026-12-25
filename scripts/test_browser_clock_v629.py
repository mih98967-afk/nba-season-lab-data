"""Clock and isolation guards for the three v6.29 browser jobs."""
import json
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from scripts.test_hosting_v629_browser import DATA_NAMES, browser_inputs, check_snapshot_clock


class BrowserClockTests(unittest.TestCase):
    def setUp(self):
        self.now = datetime(2026, 12, 3, 12, tzinfo=timezone.utc)
        self.forecast = {"source_capture_completed_at_utc": self.at(-2),
                         "issued_at_utc": self.at(-1), "valid_until_utc": self.at(23)}
        self.data = dict(zip(DATA_NAMES, [self.forecast, {"as_of_utc": self.at(0)},
                                         {"updated_at_utc": self.at(-72)}, {"updated_at_utc": self.at(-24)}]))

    def at(self, hours):
        return (self.now + timedelta(hours=hours)).isoformat()

    def test_closed_age_limits_and_open_forecast_expiry(self):
        check_snapshot_clock(self.data, self.now)
        self.forecast["valid_until_utc"] = self.at(0)
        with self.assertRaisesRegex(AssertionError, "FORECAST_EXPIRED"):
            check_snapshot_clock(self.data, self.now)

    def test_mixed_refresh_cannot_revive_expired_forecast(self):
        self.data["live.json"]["updated_at_utc"] = self.at(24)
        self.data["schedule.json"]["updated_at_utc"] = self.at(24)
        with self.assertRaisesRegex(AssertionError, "FORECAST_EXPIRED"):
            check_snapshot_clock(self.data, self.now + timedelta(hours=24))

    def test_stale_and_future_input_rejected_independently(self):
        for filename, field, limit in (("live.json", "updated_at_utc", 24),
                                       ("schedule.json", "updated_at_utc", 72),
                                       ("matchup_difficulty_v1.json", "as_of_utc", 72)):
            for age in (-limit - 1, 1):
                with self.subTest(filename=filename, hours=age):
                    self.data[filename][field] = self.at(age)
                    with self.assertRaisesRegex(AssertionError, "STALE_OR_FUTURE"):
                        check_snapshot_clock(self.data, self.now)
                    self.data[filename][field] = self.at(0)

    def test_future_forecast_or_capture_after_issuance(self):
        for field in ("source_capture_completed_at_utc", "issued_at_utc"):
            saved = self.forecast[field]
            self.forecast[field] = self.at(0 if field.startswith("source") else 1)
            with self.assertRaisesRegex(AssertionError, "FUTURE_FORECAST_OR_CAPTURE"):
                check_snapshot_clock(self.data, self.now)
            self.forecast[field] = saved

    def test_replay_rejects_unpinned_bytes(self):
        with tempfile.TemporaryDirectory() as folder:
            for key, value in self.data.items():
                (Path(folder) / key).write_text(json.dumps(value))
            with self.assertRaisesRegex(AssertionError, "CUP_REPLAY_HASH_MISMATCH"):
                browser_inputs("replay", Path(folder), {})
