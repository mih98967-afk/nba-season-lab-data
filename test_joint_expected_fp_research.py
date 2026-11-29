import json
import unittest
from datetime import datetime, timezone
from src.sync import DATA
from src.joint_expected_fp_research import (
    evaluate, summary, paired_predictions, missing_mae_bounds, clustered_gain,
    BASE, VARIANTS, FILES,
)

ALT = "candidate_p_x_decomposed_fp"


class JointFPResearch(unittest.TestCase):
    def row(self, y, outcome, b=10, c=8, game="g", day="2026-11-29"):
        return {"actual_reconstructed":y, "outcome":outcome,
                "game_id":game,"et_date":day,
                "predictions":{k:b if k==BASE else c for k in VARIANTS}}

    def test_factorial_and_negative_FP(self):
        pred=paired_predictions({"direct_fp_if_play":-4,"decomposed_fp_if_play":10},
             {"baseline_p_selected_listed_proxy":.5,"candidate_p_selected_listed_proxy":.8})
        self.assertEqual(pred[BASE],-2)
        self.assertEqual(pred[ALT],8)
        self.assertEqual(pred["baseline_p_x_decomposed_fp"],5)
        for bad in (-1,0,1,True,float("nan")):
            with self.assertRaises(ValueError):
                paired_predictions({"direct_fp_if_play":4,"decomposed_fp_if_play":10},
                    {"baseline_p_selected_listed_proxy":bad,"candidate_p_selected_listed_proxy":.8})

    def test_unknown_not_zero_and_literal_dnp_included(self):
        rows=[self.row(9,"played"),self.row(0,"explicit_DNP"),self.row(None,"UNKNOWN")]
        s=summary(rows)
        self.assertEqual(s["known"],2)
        self.assertEqual(s["UNKNOWN"],1)
        self.assertEqual(s["same_known_rows_metrics"][BASE]["MSE"],50.5)
        self.assertEqual(s["same_known_rows_metrics"][ALT]["MSE"],32.5)
        self.assertEqual(missing_mae_bounds(rows,ALT),[0,1.333333])
        self.assertIsNone(clustered_gain(rows))
        self.assertIsNone(summary([self.row(None,"UNKNOWN")])["same_known_rows_metrics"][BASE])

    def test_unknown_bound_covers_positive_negative_and_extreme_values(self):
        for y in (-100000,-12,0,9,10000):
            rows=[self.row(-3,"played"),self.row(None,"UNKNOWN")]
            lower,upper=missing_mae_bounds(rows,ALT)
            actual=sum(abs(r["predictions"][BASE]-v)-abs(r["predictions"][ALT]-v)
                       for r,v in zip(rows,(-3,y)))/2
            self.assertLessEqual(lower,actual+1e-6)
            self.assertGreaterEqual(upper,actual-1e-6)

    def test_whole_date_bootstrap_reproducible(self):
        rows=[self.row(8,"played",game=f"{d}-{i//5}",day=f"2026-11-{d+1:02d}")
              for d in range(8) for i in range(15)]
        ci=clustered_gain(rows)
        self.assertEqual(ci,clustered_gain(rows))
        self.assertEqual(ci["dates"],8)
        self.assertEqual(ci["gain_vs_baseline_95pct"][ALT]["MSE"],[4,4])
        self.assertIsNone(clustered_gain(rows[:105]))

    def test_actual_validated_archive(self):
        data=[json.loads((DATA/name).read_text(encoding="utf-8")) for name in FILES]
        result=evaluate(*data,datetime.now(timezone.utc))
        s=result["all_finished_selected"]
        self.assertEqual(s["finished_checked"]+result["awaiting_or_unchecked"],result["issued_total"])
        self.assertEqual(s["known"],s["verified_played"]+s["verified_explicit_DNP"])
        self.assertEqual(s["known"]+s["UNKNOWN"],s["finished_checked"])
        self.assertGreater(s["known"],0)
        self.assertTrue(all(v["n"]==s["known"] for v in s["same_known_rows_metrics"].values()))
        self.assertFalse(result["adopt_on_site"])
        self.assertFalse(result["gates"]["unconditional_production_FP_allowed"])


if __name__=="__main__":
    unittest.main()
