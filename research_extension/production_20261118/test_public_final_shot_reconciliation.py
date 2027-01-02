"""Synthetic exact-event regressions; no remote access."""
import copy
import unittest
from public_final_page import normalize_page
from public_final_shot_reconciliation import ThreePointAttemptConflict
from test_public_final_page import fixture

def shot_fixture():
    g,match,old,p,e=fixture()
    for i,team in enumerate(e['boxscore']['players'],1):
        team['team']['id']=str(i*10)
        for j,a in enumerate(team['statistics'][0]['athletes'],1):
            a['athlete']['displayName']='A '+str(j)
    # Make one home row uniquely identifiable even without 3PA.
    st=p['homeTeam']['players'][0]['statistics'];st['assists']=5;st['threePointersAttempted']=1
    a=e['boxscore']['players'][0]['statistics'][0]['athletes'][0];a['stats']=list(a['stats']);a['stats'][6]='5'
    actions=[];espn_plays=[]
    def add(**kw):
        ix=len(actions)+1
        x=dict(actionId=ix,actionNumber=ix,period=1,clock='PT01M00.00S',isFieldGoal=0,actionType='',subType='',personId=0,teamId=0,teamTricode='',description='',shotResult='',scoreHome='',scoreAway='')
        x.update(kw);actions.append(x);return ix
    for period in range(1,5):
        add(actionType='period',subType='start',period=period)
        if period==1:
            for side in ['home','away']:
                team=p[side+'Team']
                for player in team['players']:
                    s=player['statistics']
                    for j in range(s['fieldGoalsAttempted']):
                        made=j<s['fieldGoalsMade'];three=player['personId']==101 and j==s['fieldGoalsMade']
                        ix=add(actionType='Made Shot' if made else 'Missed Shot',shotResult='Made' if made else 'Missed',
                               isFieldGoal=1,personId=player['personId'],teamId=team['teamId'],teamTricode=team['teamTricode'],
                               description='A 3PT Jump Shot' if three else 'A Jump Shot')
                        if player['personId']==101:
                            espn_plays.append(dict(id=g['espn_id']+str(ix),shootingPlay=True,scoringPlay=made,scoreValue=2 if made else 0,
                                participants=[{'athlete':{'id':'1001'}}],team={'id':'10'},type={'text':'Jump Shot'},period={'number':1},clock={'displayValue':'1:00'}))
        add(actionType='period',subType='end',period=period,scoreHome=str(p['homeTeam']['score']),scoreAway=str(p['awayTeam']['score']))
    e['plays']=espn_plays
    pbp={'game':copy.deepcopy(p),'playByPlay':{'gameId':p['gameId'],'actions':actions}}
    return g,match,old,p,e,pbp

class TestShotProtocol(unittest.TestCase):
    def setUp(self):self.g,self.match,self.old,self.p,self.e,self.pbp=shot_fixture()
    def normalize(self,pbp=None,audit=None):return normalize_page(self.p,self.match,self.g,self.old,self.e,audit=audit,pbp=pbp)
    def test_verified_isolated_3pa_conflict(self):
        with self.assertRaises(ThreePointAttemptConflict):self.normalize()
        audit={};rows,_,_=self.normalize(self.pbp,audit)
        self.assertEqual(rows[0]['three_pointers_attempted'],'1')
        self.assertFalse(audit['all_positive_nba_counting_lines_matched'])
        proof=audit['shot_protocol_reconciliation']
        self.assertTrue(proof['all_player_shooting_lines_reconstructed'])
        self.assertEqual(proof['discrepancies'][0]['matched_field_goal_events'],20)
        self.assertEqual(proof['discrepancies'][0]['nba_3pa'],1)
        self.assertEqual(proof['discrepancies'][0]['espn_3pa'],0)
    def test_linked_block_annotation_may_share_action_number(self):
        a=self.pbp['playByPlay']['actions']
        shot=next(x for x in a if x['isFieldGoal']==1 and x['shotResult']=='Missed')
        idx=a.index(shot)+1; annotation=copy.deepcopy(shot)
        annotation.update(isFieldGoal=0,actionType='',description='Opponent BLOCK (1 BLK)',shotResult='')
        a.insert(idx,annotation)
        for i,x in enumerate(a,1):x['actionId']=i
        self.normalize(self.pbp)
    def test_clean_does_not_require_pbp(self):
        self.e['boxscore']['players'][0]['statistics'][0]['athletes'][0]['stats'][3]='0-1'
        audit={};self.normalize(audit=audit)
        self.assertTrue(audit['all_positive_nba_counting_lines_matched'])
        self.assertIsNone(audit['shot_protocol_reconciliation'])
    def test_unrelated_counting_field_conflict_blocks(self):
        self.e['boxscore']['players'][0]['statistics'][0]['athletes'][0]['stats'][6]='6'
        with self.assertRaisesRegex(ValueError,'PAGE_INDEPENDENT_COUNTING_LINES_CONFLICT') as exc:self.normalize(self.pbp)
        self.assertNotIsInstance(exc.exception,ThreePointAttemptConflict)
    def test_wrong_name_and_ambiguous_signature_block(self):
        self.e['boxscore']['players'][0]['statistics'][0]['athletes'][0]['athlete']['displayName']='Wrong Player'
        with self.assertRaises(ValueError):self.normalize(self.pbp)
        self.setUp()
        self.p['homeTeam']['players'][0]['statistics']['assists']=2
        self.e['boxscore']['players'][0]['statistics'][0]['athletes'][0]['stats'][6]='2'
        with self.assertRaises(ValueError):self.normalize(self.pbp)
    def test_event_violations_fail_closed(self):
        for kind in ('fixture','score','missing','duplicate','classification','wrong_shooter','espn_missing','espn_clock','espn_made','espn_team'):
            with self.subTest(kind=kind):
                self.setUp();a=self.pbp['playByPlay']['actions'];shots=[x for x in a if x['isFieldGoal']]
                if kind=='fixture':self.pbp['game']['gameTimeUTC']='2026-11-29T20:31:00Z'
                elif kind=='score':a[-1]['scoreHome']='999'
                elif kind=='missing':a.pop(2)
                elif kind=='duplicate':a[2]['actionNumber']=a[1]['actionNumber']
                elif kind=='classification':next(x for x in shots if '3PT' in x['description'])['description']='A Jump Shot'
                elif kind=='wrong_shooter':shots[0]['personId']=102
                elif kind=='espn_missing':self.e['plays'].pop()
                elif kind=='espn_clock':self.e['plays'][0]['clock']['displayValue']='1:01'
                elif kind=='espn_made':self.e['plays'][0]['scoreValue']=3
                elif kind=='espn_team':self.e['plays'][0]['team']['id']='99'
                with self.assertRaises(ValueError):self.normalize(self.pbp)
if __name__=='__main__':unittest.main()
