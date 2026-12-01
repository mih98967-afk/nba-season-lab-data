"""Offline test with real committed, verified NBA calendar. No paid APIs."""
import copy
import datetime as dt
import json
import unittest
from src.live_calendar_fallback import FANTASY_WEEK_METADATA, fantasy_moscow_week, verified_fallback
from src.sync import DATA

class TestCalendarFallback(unittest.TestCase):
 @classmethod
 def setUpClass(cls):
  cls.original=json.loads((DATA/'schedule.json').read_text())
  cls.now=dt.datetime.fromisoformat(cls.original["updated_at_utc"].replace("Z","+00:00"))+dt.timedelta(hours=50)
 def test_real_verified_calendar(self):
  games,q=verified_fallback(self.original,self.now)
  self.assertEqual(games,self.original['games'])
  self.assertEqual(q['games'],len(self.original['games']))
  active=sum(g['status'] not in ('canceled','cancelled') for g in games)
  self.assertEqual(q['unassigned_games'],1230-active)
  self.assertEqual(q['complete'],active==1230)
  self.assertEqual(q['teams'],30)
  self.assertEqual(q['freshness'],'stale_requires_review')
  self.assertIsNot(games[0],self.original['games'][0])
 def test_duplicate_fails(self):
  x=copy.deepcopy(self.original)
  x['games'][1]['id']=x['games'][0]['id']
  with self.assertRaises(ValueError):verified_fallback(x,self.now)
 def test_wrong_moscow_boundary_fails(self):
  x=copy.deepcopy(self.original)
  week=dt.date.fromisoformat(x['games'][0]['msk_week'])
  x['games'][0]['msk_week']=(week+dt.timedelta(days=7)).isoformat()
  with self.assertRaises(ValueError):verified_fallback(x,self.now)
 def new_schema(self):
  # Also works if a CI replay uses a pre-PR210 schedule. Independent UTC
  # calculation for the current season: Monday 12:00 UTC == 15:00 MSK.
  x=copy.deepcopy(self.original)
  x.setdefault('completeness',{}).update(FANTASY_WEEK_METADATA)
  for g in x['games']:
   shifted=dt.datetime.fromisoformat(g['utc'].replace('Z','+00:00'))-dt.timedelta(hours=12)
   g['fantasy_week_msk']=(shifted.date()-dt.timedelta(days=shifted.weekday())).isoformat()
  return x
 def test_fantasy_week_exact_boundary(self):
  for stamp,expected in (
    ('2026-11-30T11:59:59Z','2026-11-23'),
    ('2026-11-30T12:00:00Z','2026-11-30'),
    ('2027-03-15T11:59:59Z','2027-03-08'),
    ('2027-03-15T12:00:00Z','2027-03-15')):
   with self.subTest(stamp=stamp):
    moment=dt.datetime.fromisoformat(stamp.replace('Z','+00:00'))
    self.assertEqual(fantasy_moscow_week(moment),expected)
 def test_full_new_fantasy_week_schema(self):
  x=self.new_schema()
  games,_=verified_fallback(x,self.now)
  self.assertEqual(games,x['games'])
  self.assertTrue(any(g['msk_week']!=g['fantasy_week_msk'] for g in games))
 def test_legacy_schema_preserved(self):
  x=self.new_schema()
  for k in FANTASY_WEEK_METADATA:x['completeness'].pop(k)
  for g in x['games']:g.pop('fantasy_week_msk')
  games,_=verified_fallback(x,self.now)
  self.assertEqual(games,x['games'])
  self.assertTrue(all('fantasy_week_msk' not in g for g in games))
 def test_wrong_new_week_fails_even_if_legacy_correct(self):
  x=self.new_schema()
  g=next(g for g in x['games'] if g['msk_week']!=g['fantasy_week_msk'])
  g['fantasy_week_msk']=g['msk_week']
  with self.assertRaisesRegex(ValueError,'Sports.ru Monday 15:00'):verified_fallback(x,self.now)
 def test_partial_new_week_fails(self):
  x=self.new_schema();x['games'][0].pop('fantasy_week_msk')
  with self.assertRaisesRegex(ValueError,'Sports.ru Monday 15:00'):verified_fallback(x,self.now)
 def test_inconsistent_or_missing_new_metadata_fails(self):
  for key in FANTASY_WEEK_METADATA:
   for change in ('remove','wrong'):
    with self.subTest(key=key,change=change):
     x=self.new_schema()
     if change=='remove':x['completeness'].pop(key)
     else:x['completeness'][key]='incorrect'
     with self.assertRaisesRegex(ValueError,'fantasy-week metadata'):verified_fallback(x,self.now)
 def test_declared_new_schema_cannot_omit_all_row_fields(self):
  x=self.new_schema()
  for g in x['games']:g.pop('fantasy_week_msk')
  with self.assertRaisesRegex(ValueError,'Sports.ru Monday 15:00'):verified_fallback(x,self.now)
 def test_wrong_team_fails(self):
  x=copy.deepcopy(self.original);x['games'][0]['home']='XYZ'
  with self.assertRaises(ValueError):verified_fallback(x,self.now)
 def test_incomplete_fails(self):
  x=copy.deepcopy(self.original);x['games']=[]
  with self.assertRaises(ValueError):verified_fallback(x,self.now)
if __name__=='__main__':unittest.main()
