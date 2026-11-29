"""Growing real-data regression: preserve frozen OUT evidence across inactive retries."""
import json
import unittest
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from src.sync import DATA
from src.official_nba_inactive_summary_research import (
    plan_requests, reconcile, known_game_ids, same_prior_case, UNKNOWN, MAX_GAMES,
)
NOW = datetime(2026, 10, 28, 10, tzinfo=timezone.utc)
def get(filename):
    return json.loads((DATA / filename).read_text(encoding="utf8"))

class Catchup(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.nba=get("official_nba_gameday_status_research.json")
        cls.espn=get("official_out_boxscore_evidence_research.json")
        cls.live=get("live.json")
        cls.old=get("official_nba_inactive_summary_research.json")
        # Use a time AFTER the latest finished game in the current upstream cohort.
        # The archive grows independently of the older inactive research snapshot.
        latest_game=max(datetime.fromisoformat(row["game_utc"].replace("Z","+00:00"))
                        for row in cls.nba["records"])
        old_update=datetime.fromisoformat(cls.old["updated_at_utc"].replace("Z","+00:00"))
        cls.test_now=max(NOW,latest_game+timedelta(minutes=1),
                         old_update+timedelta(minutes=1))
    def test_only_new_games_requested_and_failure_preserves_outcomes(self):
        # Simulate a recent retry for the historical subset. Otherwise a
        # real archive older than 24 hours rightly becomes due for retry.
        recent_old=deepcopy(self.old)
        fresh_attempt=(self.test_now-timedelta(minutes=1)).strftime("%Y-%m-%dT%H:%M:%SZ")
        recent_old["source_attempted_utc_by_game"]={
            gid:fresh_attempt for gid in known_game_ids(recent_old["records"])}
        req,defer,pending=plan_requests(self.nba,recent_old,self.test_now)
        old_games=known_game_ids(recent_old["records"])
        all_games=known_game_ids(self.nba["records"])
        # The current live research snapshot may lack a historical crosswalk
        # or contain new rows for an old game. Only an exact existing row can
        # be reused; do not demand the changing snapshots have identical IDs.
        before={(r["game_id"],r["player_id"]):r for r in self.old["records"]}
        covered={gid for gid in all_games & old_games
                 if all(same_prior_case(before.get((r["game_id"],r["player_id"])),r)
                        for r in self.nba["records"] if r.get("nba_game_id")==gid)}
        self.assertEqual(set(defer),covered)
        self.assertEqual(set(req)|set(pending),all_games-covered)
        self.assertEqual(len(req),min(18,len(all_games-covered)))
        self.assertFalse(set(req)&set(pending))
        result=reconcile(self.nba,self.espn,self.live,{}, {gid:"TimeoutError" for gid in req},
                         self.test_now,recent_old,attempted_game_ids=req,deferred_game_ids=defer,pending_game_ids=pending)
        self.assertEqual(result["original_queue_count"],len(self.nba["records"]))
        self.assertEqual(result["source_attempts_this_run"],len(req))
        self.assertEqual(result["source_retry_deferred_games"],len(defer))
        before={(r["game_id"],r["player_id"]):r for r in self.old["records"]}
        after={(r["game_id"],r["player_id"]):r for r in result["records"]}
        upstream={(r["game_id"],r["player_id"]):r for r in self.nba["records"]}
        for k,v in before.items():
            current=upstream[k]
            if v.get("nba_game_id") in set(defer) and same_prior_case(v,current) and v["outcome"]==UNKNOWN:
                self.assertEqual(after[k],v)
            elif current.get("nba_game_id") is None and v.get("nba_game_id") is not None and v["outcome"]==UNKNOWN:
                self.assertEqual(after[k]["outcome"],UNKNOWN)
                self.assertIsNone(after[k]["nba_game_id"])
                self.assertEqual(after[k]["prior_unknown_evidence"]["nba_game_id"],v["nba_game_id"])
            elif v["outcome"]==UNKNOWN:
                self.assertEqual(after[k]["outcome"],UNKNOWN)
        self.assertEqual(result["unresolved_unknown"],
                         sum(r["outcome"]==UNKNOWN for r in after.values()))
        self.assertTrue(all(r["model_training_negative"] is False
                            for r in after.values()))
    def test_future_finished_game_cannot_be_backdated(self):
        last=max(self.nba["records"],key=lambda x:x["game_utc"])
        premature=datetime.fromisoformat(last["game_utc"].replace("Z","+00:00"))-timedelta(seconds=1)
        games=known_game_ids(self.nba["records"])
        # Keep the entire identity cohort, but only a bounded source batch.
        # Include the future fixture in attempted if it has a known NBA ID.
        ordered=sorted(games,key=lambda gid:(gid!=last.get("nba_game_id"),gid))
        req=ordered[:MAX_GAMES]
        pending=ordered[MAX_GAMES:]
        self.assertLessEqual(len(req),MAX_GAMES)
        self.assertEqual(set(req)|set(pending),games)
        self.assertFalse(set(req)&set(pending))
        errors={gid:"TimeoutError" for gid in req}
        # Establish that exactly this fixture/partition is valid after tipoff;
        # the earlier clock must then fail the specific chronology guard.
        valid=reconcile(self.nba,self.espn,self.live,{},dict(errors),
                        self.test_now,attempted_game_ids=req,
                        deferred_game_ids=[],pending_game_ids=pending)
        self.assertEqual(valid["original_queue_count"],len(self.nba["records"]))
        with self.assertRaisesRegex(ValueError,"Unsafe or mismatched game/OUT evidence"):
            reconcile(self.nba,self.espn,self.live,{},dict(errors),premature,
                      attempted_game_ids=req,deferred_game_ids=[],pending_game_ids=pending)

    def test_source_backlog_exceeds_18_without_invented_labels(self):
        data=deepcopy(self.nba)
        base=data["records"][0]
        for i in range(20):
            row=deepcopy(base)
            row["nba_game_id"]="00226%05d"%(3000+i)
            row["player_id"]="synthetic_%02d"%i
            row["game_id"]="synthetic_game_%02d"%i
            data["records"].append(row)
        req,defer,pending=plan_requests(data,{},self.test_now)
        self.assertEqual(len(req),18)
        self.assertEqual(len(defer),0)
        self.assertEqual(len(req)+len(pending),
                         len(known_game_ids(data["records"])))
        self.assertGreater(len(pending),0)
        self.assertEqual(len(set(req)&set(pending)),0)
        # Pending games may not masquerade as fetched sources.
        with self.assertRaisesRegex(ValueError,"partition"):
            reconcile(self.nba,self.espn,self.live,{}, {},self.test_now,
                      deepcopy(self.old),attempted_game_ids=[],
                      deferred_game_ids=[],pending_game_ids=[])
    def test_reconcile_rejects_over_cap_even_with_complete_partition(self):
        from test_official_nba_inactive_summary_research import input_reports
        nba,first,live=deepcopy(input_reports())
        base,proof,game=nba["records"][0],first["records"][0],live["games"][0]
        for i in range(MAX_GAMES):
            gid="00226%05d"%(3000+i)
            espn_id="synthetic_game_%02d"%i
            nba["records"].append(dict(base,nba_game_id=gid,game_id=espn_id))
            first["records"].append(dict(proof,game_id=espn_id))
            live["games"].append(dict(game,id=espn_id))
        all_ids=sorted(known_game_ids(nba["records"]))
        self.assertEqual(len(all_ids),MAX_GAMES+1)
        req=all_ids[:MAX_GAMES]
        ok=reconcile(nba,first,live,{}, {gid:"TimeoutError" for gid in req},
                     self.test_now,attempted_game_ids=req,deferred_game_ids=[],
                     pending_game_ids=all_ids[MAX_GAMES:])
        self.assertEqual(ok["unresolved_unknown"],len(all_ids))
        self.assertTrue(all(r["model_training_negative"] is False for r in ok["records"]))
        with self.assertRaisesRegex(ValueError,"Invalid source attempted/deferred/pending partition"):
            reconcile(nba,first,live,{}, {gid:"TimeoutError" for gid in all_ids},
                      self.test_now,attempted_game_ids=all_ids,deferred_game_ids=[],
                      pending_game_ids=[])

    def test_invalid_batch_limit_fails_closed(self):
        for cap in (0,19,-1,True):
            with self.assertRaises(ValueError):
                plan_requests(self.nba,self.old,self.test_now,max_requests=cap)

    def test_future_provenance_rejected(self):
        old=deepcopy(self.old)
        old["source_attempted_utc_by_game"]={
            sorted(known_game_ids(self.old["records"]))[0]:"2030-01-01T00:00:00Z"}
        with self.assertRaises(ValueError):plan_requests(self.nba,old,NOW)
    def test_retry_after_24_hours_without_backdating(self):
        req,defer,pending=plan_requests(self.nba,self.old,self.test_now+timedelta(days=2))
        self.assertFalse(defer)
        self.assertEqual(len(req)+len(pending),len(known_game_ids(self.nba["records"])))
    def test_new_player_in_recently_attempted_game_is_not_deferred(self):
        from test_official_nba_inactive_summary_research import input_reports,GID
        nba,first,live=input_reports()
        now=datetime(2026,10,27,10,tzinfo=timezone.utc)
        old=reconcile(nba,first,live,{}, {GID:"TimeoutError"},now)
        nba["records"].append(dict(nba["records"][0],player_id="new-player"))
        first["records"].append(dict(first["records"][0],player_id="new-player"))
        req,defer,pending=plan_requests(nba,old,now)
        self.assertEqual((req,defer,pending),([GID],[],[]))
        result=reconcile(nba,first,live,{}, {GID:"TimeoutError"},now,old,req,defer,pending)
        self.assertEqual(result["original_queue_count"],2)
        self.assertEqual(result["unresolved_unknown"],2)
        self.assertTrue(all(r["model_training_negative"] is False for r in result["records"]))

    def test_new_game_cannot_be_deferred_without_prior(self):
        # Use a synthetic *older* saved snapshot. The real research archive
        # eventually catches up to all games; no test may require it to stay
        # perpetually at 23/27 cases.
        games=known_game_ids(self.nba["records"])
        self.assertTrue(games)
        unseen=sorted(games)[-1]
        earlier=deepcopy(self.old)
        earlier["records"]=[
            r for r in earlier["records"] if r.get("nba_game_id")!=unseen]
        earlier["source_attempted_utc_by_game"]={
            k:v for k,v in earlier.get("source_attempted_utc_by_game",{}).items()
            if k!=unseen}
        self.assertNotIn(unseen,known_game_ids(earlier["records"]))
        with self.assertRaisesRegex(ValueError,"Invalid source attempted/deferred/pending partition"):
            reconcile(self.nba,self.espn,self.live,{}, {},self.test_now,earlier,
                      attempted_game_ids=[],deferred_game_ids=list(games))
if __name__=="__main__":unittest.main()
