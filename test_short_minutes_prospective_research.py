"""Real-first-issue and no-backfill regression for prospective short minutes."""
import json
import unittest
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from hashlib import sha1
from src.sync import DATA
from src.short_minutes_prospective_research import build, validate_role
from src.short_minutes_role_bands_research import FROZEN_ROLE_REPORT
from src.conditional_minutes_fp_research import verified_history_versions
from src.rolling_decision_research import stamp

FIXED=datetime(2026,10,28,12,54,tzinfo=timezone.utc)

def load(name):
    return json.loads((DATA/name).read_text(encoding="utf8"))

class ShortMinuteIssues(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.minute=load("conditional_minutes_fp_research.json")
        # A historical replay must not load real forecasts issued AFTER FIXED.
        # Preserve every original field; restrict only the available first-issue set.
        cls.minute["issued"]=[x for x in cls.minute["issued"] if x["issued_at_utc"]<=FIXED.isoformat().replace("+00:00","Z")]
        cls.minute["issued_total"]=len(cls.minute["issued"])
        cls.shadow=load("p_play_shadow_research.json")
        cls.role=load(FROZEN_ROLE_REPORT)
    def make(self,time=FIXED,old=None,minute=None,shadow=None,role=None):
        return build(minute or self.minute,shadow or self.shadow,
                     role or self.role,time,old)
    def test_real_prelock_issues_and_immutable_join(self):
        report=self.make()
        self.assertTrue(report["issued_total"]>0)
        self.assertEqual(report["issued_total"]+report["issue_QA"]["locked_cannot_backfill"],
                         self.minute["issued_total"])
        self.assertTrue(all(row["risk_first_issued_at_utc"]<
                            row["individual_lock_utc"] for row in report["issued"]))
        self.assertTrue(all(row["outcome_at_first_issue"]=="UNKNOWN" and
                            row["model_training_negative"] is False
                            and row["adopt_on_site"] is False
                            for row in report["issued"]))
        self.assertFalse(report["quality_gate"]["unconditional_FP_allowed"])
        self.assertFalse(report["quality_gate"]["p_play_population_calibrated"])
    def test_no_backfill_even_if_some_inputs_are_known_prelock(self):
        later=datetime(2026,11,1,tzinfo=timezone.utc)
        report=self.make(time=later)
        self.assertEqual(report["issued_total"],0)
        self.assertEqual(report["issue_QA"]["locked_cannot_backfill"],
                         self.minute["issued_total"])
    def test_second_run_preserves_first_prospective_timestamps(self):
        first=self.make()
        later=self.make(time=datetime(2026,11,1,tzinfo=timezone.utc),old=first)
        self.assertEqual(first["issued"],later["issued"])
        self.assertEqual(later["issue_QA"]["already_issued"],first["issued_total"])
        self.assertEqual(later["issue_QA"]["new_genuine_prelock_issues"],0)
    def test_changed_previous_minute_prediction_fails_closed(self):
        old=self.make()
        edited=deepcopy(self.minute)
        k=old["issued"][0]
        row=next(x for x in edited["issued"] if
                 (x["game_id"],x["player_id"])==(k["game_id"],k["player_id"]))
        row["min_if_play"]+=1
        with self.assertRaises(ValueError):
            self.make(time=datetime(2026,11,1,tzinfo=timezone.utc),old=old,minute=edited)
    def test_bad_pplay_identity_or_retrained_dev_fails(self):
        p=deepcopy(self.shadow)
        key=self.minute["issued"][0]
        row=next(x for x in p["issued"] if
                 (x["game_id"],x["player_id"])==(key["game_id"],key["player_id"]))
        row["team"]="INVALID"
        with self.assertRaises(ValueError): self.make(shadow=p)
        role=deepcopy(self.role)
        role["dev_only_fit"]["group_parameters_fitted_on_dev_only"]["under_15"][
            "dev_only_smoothed_conditional_short_probability"]=1.2
        with self.assertRaises(ValueError):self.make(role=role)
    def test_history_rotation_does_not_rewrite_frozen_short_risk(self):
        first=self.make()
        newer=deepcopy(self.minute)
        original=newer["historical_source_index_version"]
        previously_registered=newer.get("historical_source_index_versions",[original])
        newer["historical_source_index_version"]="new_complete_index"
        newer["historical_source_index_versions"]=sorted(set(previously_registered)|{"new_complete_index"})
        newer_report=self.make(minute=newer)
        self.assertEqual(first["issued"],newer_report["issued"])
        self.assertEqual(first["historical_source_index_version"],
                         newer_report["historical_source_index_version"])
        later=self.make(time=datetime(2026,11,1,tzinfo=timezone.utc),
                        old=first,minute=newer)
        self.assertEqual(later["issued"],first["issued"])
        broken=deepcopy(newer)
        broken["historical_source_index_versions"]=["new_complete_index"]
        with self.assertRaises(ValueError):
            self.make(minute=broken)
        broken=deepcopy(newer)
        broken["issued"][0]["historical_source_index_version"]="fake"
        with self.assertRaises(ValueError):
            self.make(minute=broken)

    def test_real_archive_replays_with_exact_original_role_provenance(self):
        # Restore the actual historical Git blob, not a newly dated copy of
        # the fitted parameters. Exercise the entire current immutable ledger.
        raw=(DATA/FROZEN_ROLE_REPORT).read_bytes()
        git_blob=sha1(b"blob "+str(len(raw)).encode()+b"\0"+raw).hexdigest()
        self.assertEqual(git_blob,"425aff3a1a9b42a36b1ead9ec45df5a39ed97c63")
        minute=load("conditional_minutes_fp_research.json")
        old=load("short_minutes_prospective_research.json")
        self.assertIn("0d395ece015799c4",verified_history_versions(minute))
        self.assertEqual(self.role["updated_at_utc"],"2026-10-28T12:53:27Z")
        self.assertEqual(self.role["historical_index_version"],"0d395ece015799c4")
        self.assertEqual(old["development_role_parameters_first_observed_at_utc"],
                         self.role["updated_at_utc"])
        self.assertEqual(old["historical_source_index_version"],
                         self.role["historical_index_version"])
        _,seal=validate_role(self.role,minute)
        self.assertEqual(seal,"b8a50db5db8a112a2a94b77c9c4f9c2e11bfdb2c8e3a891553f11bd7c8e2dd4c")
        self.assertEqual(seal,old["dev_only_model_sha256"])
        result=build(minute,self.shadow,self.role,datetime.now(timezone.utc),old)
        self.assertEqual(result["issued"][:len(old["issued"])],old["issued"])
        self.assertEqual(result["issue_QA"]["already_issued"],len(old["issued"]))
        self.assertFalse(result["adopt_on_site"])

    def test_same_fit_changed_index_or_clock_and_valid_refit_fail_closed(self):
        old=self.make()
        minute=deepcopy(self.minute)
        new_index="synthetic_rotated_index"
        minute["historical_source_index_versions"]=sorted(
            verified_history_versions(minute)|{new_index})
        minute["historical_source_index_version"]=new_index
        role=deepcopy(self.role)
        role["historical_index_version"]=new_index
        role["updated_at_utc"]="2026-10-28T12:53:28Z"
        with self.assertRaisesRegex(ValueError,"Prior risk research parameters changed"):
            self.make(old=old,minute=minute,role=role)
        role=deepcopy(self.role)
        role["updated_at_utc"]="2026-10-28T12:53:28Z"
        with self.assertRaisesRegex(ValueError,"Prior risk research parameters changed"):
            self.make(old=old,role=role)
        role=deepcopy(self.role)
        role["dev_only_fit"]["group_parameters_fitted_on_dev_only"]["under_15"][
            "dev_only_smoothed_conditional_short_probability"]+=0.001
        with self.assertRaisesRegex(ValueError,"Prior risk research parameters changed"):
            self.make(old=old,role=role)

    def test_new_prelock_issue_uses_original_fit_after_history_rotation(self):
        old=self.make()
        minute=deepcopy(self.minute)
        shadow=deepcopy(self.shadow)
        new_index="synthetic_rotated_index"
        minute["historical_source_index_versions"]=sorted(
            verified_history_versions(minute)|{new_index})
        minute["historical_source_index_version"]=new_index
        now=FIXED+timedelta(seconds=1)
        tip=stamp(now+timedelta(hours=2))
        lock=stamp(now+timedelta(hours=1,minutes=30))
        issued=stamp(now)
        m=deepcopy(minute["issued"][0])
        p=deepcopy(next(x for x in shadow["issued"] if
                        (x["game_id"],x["player_id"])==(m["game_id"],m["player_id"])))
        m.update(game_id="synthetic_new_prelock_game",game_utc=tip,
                 individual_lock_utc=lock,issued_at_utc=issued,
                 p_play_first_issued_at_utc=issued,historical_source_index_version=new_index)
        p.update(game_id=m["game_id"],tipoff_utc=tip,individual_lock_utc=lock,
                 issued_at_utc=issued)
        minute["issued"].append(m)
        minute["issued_total"]=len(minute["issued"])
        shadow["issued"].append(p)
        result=self.make(time=now,old=old,minute=minute,shadow=shadow)
        self.assertEqual(result["issued"][:len(old["issued"])],old["issued"])
        new=[x for x in result["issued"] if x["game_id"]==m["game_id"]]
        self.assertEqual(len(new),1)
        self.assertEqual(new[0]["risk_first_issued_at_utc"],issued)
        self.assertEqual(new[0]["dev_only_model_sha256"],old["dev_only_model_sha256"])
        self.assertEqual(result["historical_source_index_version"],
                         old["historical_source_index_version"])
        self.assertEqual(result["development_role_parameters_first_observed_at_utc"],
                         old["development_role_parameters_first_observed_at_utc"])

    def test_2025_holdout_is_never_an_issuance_feature(self):
        params,_=validate_role(self.role,self.minute)
        altered=deepcopy(self.role)
        altered["holdout_exploratory"]["group_short_minutes_Brier"]=0.99
        new,_=validate_role(altered,self.minute)
        self.assertEqual(params,new)
        self.assertEqual(self.make()["issued"],self.make(role=altered)["issued"])

if __name__=="__main__":
    unittest.main()
