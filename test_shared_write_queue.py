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

    def test_nonpublishing_upstream_events_do_not_take_writer_queue(self):
        guarded = ("p-play-shadow.yml", "p-play-selection-bias.yml", "official-out-boxscore-evidence.yml", "official-nba-gameday-research.yml", "official-nba-inactive-summary.yml", "participation-evidence-ledger.yml", "historical-prior-prospective.yml", "p-play-precommitted-evaluation.yml", "participation-coverage.yml", "prelock-roster-opportunities.yml", "historical-minutes-interval-coverage.yml")
        for name in guarded:
            with self.subTest(workflow=name):
                source = (WORKFLOWS / name).read_text()
                group = re.search(r"(?m)^  group: (.*)$", source).group(1)
                self.assertIn("github.event_name == 'workflow_run'", group)
                for check in ("conclusion != 'success'", "head_branch != 'main'",
                              "head_repository.full_name != github.repository",
                              "event == 'pull_request'"):
                    self.assertIn(check, group)
                self.assertIn("format('nba-nonpublishing-{0}', github.run_id)", group)
                self.assertTrue(group.endswith("|| 'nba-season-lab-shared-write' }}"))
                job = re.search(r"(?m)^jobs:\n  [a-z_-]+:\n    if: (.*)$", source)
                self.assertIsNotNone(job)
                self.assertIn("github.event_name != 'workflow_run' || (", job.group(1))
                for check in ("conclusion == 'success'", "head_branch == 'main'",
                              "head_repository.full_name == github.repository",
                              "event != 'pull_request'"):
                    self.assertIn(check, job.group(1))
                push = re.search(r"(?ms)^  push:\n(.*?)(?=^  [a-z_]+:)", source)
                self.assertIsNotNone(push)
                self.assertNotIn(".github/workflows/" + name, push.group(1))
                self.assertIn("src/", push.group(1))
                # Historical holdout audit was intentionally event/manual-only;
                # preserve that cadence rather than adding a new cron.
                if name == "historical-minutes-interval-coverage.yml":
                    self.assertNotIn("  schedule:", source)
                    self.assertIn("workflows: [\'NBA conditional minutes FP research\']", source)
                else:
                    self.assertIn("  schedule:", source)
                self.assertIn("  workflow_dispatch:", source)
                self.assertIn(".github/workflows/" + name, source)

    def test_readonly_catalog_diagnostic_cannot_fan_out_to_writer(self):
        catalog = (WORKFLOWS / "catalog-pit-research.yml").read_text()
        self.assertIn("contents: read", catalog)
        self.assertIn("run(evaluate_only=True)", catalog)
        self.assertNotIn("git push", catalog)
        shadow = (WORKFLOWS / "p-play-shadow.yml").read_text()
        triggers = re.search(r"(?m)^    workflows: (.*)$", shadow).group(1)
        self.assertNotIn("NBA prospective catalog PIT research", triggers)
        for producer in ("NBA explicit DNP isolated research",
                         "NBA ESPN team roster PIT research", "NBA participation cohort QA"):
            self.assertIn(producer, triggers)
        live = (WORKFLOWS / "nba-sync.yml").read_text()
        self.assertIn("run(capture_only=True)", live)
        self.assertIn("python -m src.p_play_shadow_research", live)
        self.assertIn("data/catalog_pit/*.json", live)
        self.assertIn("data/p_play_shadow_research.json", live)
        self.assertIn("17 */2 * * *", live)

    def test_inference_publication_gates_remain_present(self):
        text = (WORKFLOWS / "match-context-distribution.yml").read_text()
        self.assertLess(text.index("verify_release.py"), text.index("git push origin HEAD:main"))
        self.assertIn("refresh_decision.py", text)
        self.assertNotIn("git pull --rebase", text)


if __name__ == "__main__":
    unittest.main()
