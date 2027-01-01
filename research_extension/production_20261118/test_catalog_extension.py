import copy
import json
import unittest
from catalog_identity import apply_catalog_extension,EXTENSION_PATH
from catalog_extension_qa import check_parity,check_coverage

class CatalogExtensionTest(unittest.TestCase):
    def setUp(self):
        self.issued="2027-01-01T18:00:00Z"
        self.new={"id":"nba_321","nba_id":"321","espn_person_id":"123","name":"New player","english":"New player","pos":"C","team":"LAL"}
        self.ext={"schema":"nba_catalog_extension_v1","observed_at_utc":"2027-01-01T17:00:00Z","players":[self.new]}
        self.old={"n1":{"id":"n1","english":"Old player","forecast":True,"start_price":1500,"team":"BOS","pos":"C"}}
        self.identity={"n1":{"nba_id":"777","confidence":"high"}}
    def test_identity_only_and_legacy_untouched(self):
        ids,catalog,q=apply_catalog_extension(self.identity,self.old,self.issued,self.ext,{"BOS","LAL"})
        self.assertEqual(catalog["n1"],self.old["n1"])
        self.assertEqual(ids["n1"],self.identity["n1"])
        self.assertEqual(catalog["nba_321"]["start_price"],None)
        self.assertFalse(catalog["nba_321"]["legacy_seed_use_allowed"])
        self.assertEqual(ids["nba_321"]["nba_id"],"321")
        self.assertEqual(q["added_players"],1)
        self.assertEqual(len(self.old),1)
    def test_bad_fields_and_collisions(self):
        for edits in ({"price":1500},{"id":"n1"},{"id":"nba_777","nba_id":"777"},{"team":"UNKNOWN"},{"pos":"SG/PF"},{"english":"Old player"}):
            bad=copy.deepcopy(self.ext);bad["players"][0].update(edits)
            with self.subTest(edits=edits),self.assertRaises(ValueError):
                apply_catalog_extension(self.identity,self.old,self.issued,bad,{"BOS","LAL"})
        bad=copy.deepcopy(self.ext);bad["observed_at_utc"]="2027-02-01T00:00:00Z"
        with self.assertRaises(ValueError):apply_catalog_extension(self.identity,self.old,self.issued,bad,{"BOS","LAL"})
        bad=copy.deepcopy(self.ext);bad["players"]*=2
        with self.assertRaises(ValueError):apply_catalog_extension(self.identity,self.old,self.issued,bad,{"BOS","LAL"})
    def rows(self):
        base={"player_id":None,"nba_id":"321","game_id":"g1","game_utc":"2027-01-02T02:00:00Z","lock_utc":"2027-01-02T01:30:00Z","team":"LAL","model_id":"long_latest","support":"exact_lead","p_play":.5,"mean_if_play":-4.,"expected_fp":-2.,"conditional_intervals":None,"unconditional_intervals":None,"official_status":None,"effective_p_play":.5,"effective_expected_fp":-2.,"eligible_for_decision":False}
        legacy=dict(base,player_id="n1",nba_id="777")
        common={"issued_at_utc":self.issued,"valid_until_utc":"2027-01-02T18:00:00Z","model_sha256":{"near":"x","long":"y"},"status":"ready","source_quality":{"fresh":True}}
        return dict(common,rows=[legacy,base]),dict(common,rows=[legacy,dict(base,player_id="nba_321",eligible_for_decision=True)])
    def test_same_input_parity_and_no_fake_zero(self):
        old,new=self.rows()
        self.assertEqual(check_parity(old,new,{"n1"},self.ext)["new_frozen_model_rows_parity"],1)
        altered=copy.deepcopy(new);altered["rows"][0]["expected_fp"]=0
        with self.assertRaises(AssertionError):check_parity(old,altered,{"n1"},self.ext)
        altered=copy.deepcopy(new);altered["rows"][1]["expected_fp"]=0
        with self.assertRaises(AssertionError):check_parity(old,altered,{"n1"},self.ext)
        games=[{"id":"g1","utc":"2027-01-02T02:00:00Z","home":"LAL","away":"BOS","status":"scheduled"},
               {"id":"g2","utc":"2027-01-05T02:00:00Z","home":"BOS","away":"LAL","status":"scheduled"}]
        cov=check_coverage(new,games,self.ext)
        self.assertEqual(cov["rolling_days"]["7"]["eligible_player_games"],1)
        self.assertEqual(cov["rolling_days"]["7"]["players_complete_nonempty"],0)
        self.assertEqual(cov["rolling_days"]["7"]["rows"][0]["unknown_game_ids"],["g2"])
    def test_canonical_extension_schema(self):
        ext=json.loads(EXTENSION_PATH.read_text())
        ids=[r["id"] for r in ext["players"]]
        self.assertEqual(len(ids),32)
        self.assertEqual(len(set(ids)),32)
        self.assertTrue(all(set(r)==set(self.new) for r in ext["players"]))
