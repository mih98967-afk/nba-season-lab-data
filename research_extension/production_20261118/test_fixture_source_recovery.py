"""P0 regression: observed 29-Nov calendar revision and strict source recovery."""
import json
from pathlib import Path
import unittest
from export_feed import effective_public_games, schedule_key
from refresh_sources import archive_fixture_candidate, normalize

HERE=Path(__file__).resolve().parent


def game(gid,home,away,tip,status='scheduled'):
    return {'id':gid,'home':home,'away':away,'utc':tip,'status':status}


def doc(games,clock,key='games'):
    return {key:games,'updated_at_utc':clock}


class CalendarRevisionTests(unittest.TestCase):
    def setUp(self):
        # Exact public rows in eabfe394... and frozen artifact 15313137583.
        self.new=[game('espn_401910085','ATL','IND','2026-12-03T01:00:00Z'),
                  game('espn_401910088','SAS','TOR','2026-12-03T01:00:00Z')]
        self.old=[game('espn_401910085','ATL','IND','2026-12-04T00:00:00Z'),
                  game('espn_401910088','SAS','TOR','2026-12-04T01:00:00Z')]
        self.schedule=doc(self.new,'2026-11-29T13:14:43Z')
        self.live=doc(self.old,'2026-11-27T22:44:04Z','schedule')

    def test_observed_63_rows_join_against_newer_exact_calendar(self):
        feature_counts={('2026-12-02','ATL','IND'):33,('2026-12-02','SAS','TOR'):30}
        old_keys={schedule_key(g) for g in self.old}
        self.assertEqual(sum(n for k,n in feature_counts.items() if k not in old_keys),63)
        merged=effective_public_games(self.schedule,self.live)
        self.assertEqual(merged,self.new)
        keys={schedule_key(g) for g in merged}
        self.assertEqual(sum(n for k,n in feature_counts.items() if k not in keys),0)
        self.assertEqual(self.live['schedule'],self.old)

    def test_newer_live_conflicting_clock_is_not_guessed(self):
        with self.assertRaisesRegex(ValueError,'PUBLIC_FIXTURE_CLOCK_CONFLICT'):
            effective_public_games(self.schedule,dict(self.live,updated_at_utc='2026-11-29T14:00:00Z'))

    def test_conflicting_teams_and_wrong_et_rejected(self):
        with self.assertRaisesRegex(ValueError,'PUBLIC_FIXTURE_TEAM_ID_CONFLICT'):
            effective_public_games(self.schedule,dict(self.live,schedule=[dict(self.old[0],away='BOS')]))
        with self.assertRaisesRegex(ValueError,'PUBLIC_FIXTURE_ET_DATE_CONFLICT'):
            schedule_key(dict(self.new[0],et_date='2026-12-03'))

    def test_final_status_preserved_only_at_exact_fixture(self):
        final=dict(self.new[0],status='final')
        live=doc([final],'2026-11-29T14:00:00Z','schedule')
        self.assertEqual(effective_public_games(self.schedule,live)[0]['status'],'final')
        # A newer calendar final cannot be reverted by an old live snapshot.
        self.assertEqual(effective_public_games(doc([final],'2026-11-29T13:14:43Z'),
            doc([self.new[0]],'2026-11-27T22:44:04Z','schedule'))[0]['status'],'final')
        # A live final under another provider ID must match UTC and both sides.
        self.assertEqual(effective_public_games(self.schedule,
            doc([dict(final,id='0022600336')],'2026-11-29T14:00:00Z','schedule'))[0]['status'],'final')
        with self.assertRaisesRegex(ValueError,'PUBLIC_FIXTURE_CLOCK_CONFLICT'):
            effective_public_games(self.schedule,dict(self.live,schedule=[dict(self.old[0],status='final')]))
        with self.assertRaisesRegex(ValueError,'LIVE_FINAL_WITHOUT_EXACT_PUBLIC_FIXTURE'):
            effective_public_games(self.schedule,doc([game('other','BOS','NYK','2026-12-03T01:00:00Z','final')],
                '2026-11-29T14:00:00Z','schedule'))

    def test_duplicate_ids_and_exact_fixtures_rejected(self):
        with self.assertRaisesRegex(ValueError,'DUPLICATE_PUBLIC_SCHEDULE_ID'):
            effective_public_games(doc(self.new+self.new[:1],self.schedule['updated_at_utc']),self.live)
        with self.assertRaisesRegex(ValueError,'AMBIGUOUS_EXACT_PUBLIC_FIXTURE'):
            effective_public_games(doc(self.new+[dict(self.new[0],id='other')],self.schedule['updated_at_utc']),self.live)


class OfficialFinalCrosswalkTests(unittest.TestCase):
    def setUp(self):
        # Actual preserved NBA final, archive row and verified ESPN schedule.
        self.payload=json.loads((HERE/'fixtures/official_game_0022600253.json').read_text())
        self.public=game('espn_401910002','TOR','NYK','2026-11-18T00:30:00Z','final')
        self.archive={'game_id':'0022600253','game_date':'2026-11-17','season':'2027',
                      'season_type':'regular-season','home_team_abbreviation':'TOR','away_team_abbreviation':'NYK',
                      'home_team_id':'1610612761','away_team_id':'1610612752','home_pts':'102','away_pts':'111'}

    def test_actual_official_final_parity(self):
        exact={'id':'0022600253','home':'TOR','away':'NYK','utc':'2026-11-18T00:30:00Z'}
        candidate=archive_fixture_candidate(self.public,[self.archive])
        self.assertEqual(candidate,exact)
        # Same validated normalizer, all player rows, explicit inactive rows and score.
        actual=normalize(self.payload,candidate,self.public)
        self.assertEqual(actual,normalize(self.payload,exact,self.public))
        self.assertEqual(actual[2]['home_pts'],self.archive['home_pts'])
        self.assertEqual(actual[2]['away_pts'],self.archive['away_pts'])
        self.assertEqual(actual[2]['home_team_id'],self.archive['home_team_id'])
        self.assertEqual(actual[2]['away_team_id'],self.archive['away_team_id'])

    def test_archive_candidate_is_not_fuzzy_or_guessed(self):
        for rows in ([],[self.archive,self.archive], [dict(self.archive,game_date='2026-11-18')],
                     [dict(self.archive,home_team_abbreviation='NYK',away_team_abbreviation='TOR')],
                     [dict(self.archive,game_id='0012600253')]):
            with self.subTest(rows=rows),self.assertRaises(ValueError):
                archive_fixture_candidate(self.public,rows)

    def test_box_itself_must_confirm_identity_time_and_final_state(self):
        import copy
        candidate=archive_fixture_candidate(self.public,[self.archive])
        for changes in ({'gameId':'0022600254'},{'gameTimeUTC':'2026-11-18T00:31:00Z'},{'gameStatus':2}):
            payload=copy.deepcopy(self.payload);payload['game'].update(changes)
            with self.subTest(changes=changes),self.assertRaises(ValueError):
                normalize(payload,candidate,self.public)


if __name__=='__main__':
    unittest.main()
