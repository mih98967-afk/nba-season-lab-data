"""Guard lossless serialized publication of public NBA data."""
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parent
WORKFLOWS = ROOT / ".github" / "workflows"
GROUP = "nba-season-lab-shared-write"
REQUIRED = {"nba-sync.yml", "nba-schedule.yml", "match-context-distribution.yml",
            "played-fp-shadow.yml", "official-nba-gameday-research.yml",
            "official-nba-inactive-summary.yml", "participation-evidence-ledger.yml"}


class SharedWriteQueue(unittest.TestCase):
    def test_all_shared_writers_queue_without_cancellation(self):
        found = set()
        for path in sorted(WORKFLOWS.glob("*.yml")):
            text = path.read_text()
            if GROUP not in text:
                continue
            found.add(path.name)
            with self.subTest(workflow=path.name):
                block = re.search(r"(?m)^concurrency:\n((?:[ \t]+[^\n]*\n)+)", text)
                self.assertIsNotNone(block)
                config = block.group(1)
                self.assertIn(GROUP, config)
                self.assertRegex(config, r"(?m)^  queue: max$")
                self.assertRegex(config, r"(?m)^  cancel-in-progress: false$")
                if re.search(r"(?m)^  pull_request:", text):
                    self.assertIn("github.event_name == 'pull_request'", config)
                if path.name == "match-context-distribution.yml":
                    self.assertRegex(text, r"(?m)^          ref: main$")
                else:
                    self.assertIn("ref: ${{ github.ref == 'refs/heads/main' && 'main' || github.sha }}", text)
        self.assertTrue(REQUIRED <= found)
        self.assertGreaterEqual(len(found), 31)

    def test_legacy_backfills_not_triggered_by_queue_only_patch(self):
        for name in ("nba-history.yml", "model-research.yml", "weekly-validation.yml"):
            text = (WORKFLOWS / name).read_text()
            self.assertNotIn("      - '.github/workflows/" + name + "'", text)
            self.assertIn("  workflow_dispatch:", text)

    def test_inference_publication_gates_remain_present(self):
        text = (WORKFLOWS / "match-context-distribution.yml").read_text()
        self.assertLess(text.index("verify_release.py"), text.index("git push origin HEAD:main"))
        self.assertIn("refresh_decision.py", text)
        self.assertNotIn("git pull --rebase", text)


if __name__ == "__main__":
    unittest.main()
