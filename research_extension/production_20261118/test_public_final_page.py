"""No I/O unit regressions for public-page schema and lag detection."""
import copy
import json
import unittest
from public_final_page import archive_gap_reasons,extract_page,normalize_page,reconcile_page

def fixture():
    g={'id':'espn_42','espn_id':'42','home':'CLE','away':'MIA','utc':'2026-11-29T20:30:00Z'}
    match={'id':'0022600305','utc':g['utc'],'home':'CLE','away':'MIA'}
    old={'game_id':match['id'],'game_date':'2026-11-29','season':'2027','season_type':'regular-season',
         'home_team_id':'1','away_team_id':'2','home_team_abbreviation':'CLE','away_team_abbreviation':'MIA',
         'home_pts':'100','away_pts':'90','home_wl':'W','away_wl':'L'}
    p={'gameId':match['id'],'gameStatus':3,'gameTimeUTC':g['utc'],'gameCode':'20261129/MIACLE','period':4,'homeTeamId':1,'awayTeamId':2}
    e={'header':{'id':'42','competitions':[{'id':'42','date':g['utc'],'status':{'type':{'completed':True,'state':'post'}},
        'competitors':[]}]},'boxscore':{'players':[]}}
    labels=['MIN','PTS','FG','3PT','FT','REB','AST','TO','STL','BLK','OREB','DREB','PF','+/-']
    for i,side in enumerate(('home','away'),1):
        code=g[side];score=int(old[side+'_pts']);n=score//10
        st={'minutes':'48:00','fieldGoalsMade':n,'fieldGoalsAttempted':n*2,'fieldGoalsPercentage':.5,
            'threePointersMade':0,'threePointersAttempted':0,'threePointersPercentage':0,
            'freeThrowsMade':0,'freeThrowsAttempted':0,'freeThrowsPercentage':0,'reboundsOffensive':1,
            'reboundsDefensive':2,'reboundsTotal':3,'assists':2,'steals':1,'blocks':0,'turnovers':1,
            'foulsPersonal':2,'points':2*n,'plusMinusPoints':10 if i==1 else -10}
        def player(j):
            return {'personId':i*100+j,'firstName':'A','familyName':str(j),'nameI':'A. X','playerSlug':'a-x',
                    'position':'G','comment':'','jerseyNum':'','statistics':dict(st)}
        players=[player(j) for j in range(1,6)]
        d=player(6);d['comment']="DNP - Coach's Decision";d['statistics']={k:0 for k in st};d['statistics']['minutes']='';players.append(d)
        p[side+'Team']={'teamId':i,'teamTricode':code,'teamCity':'City','teamName':'Name','teamSlug':'team',
            'score':score,'statistics':{'minutes':'240:00'},'players':players,
            'inactives':[{'personId':i*100+7,'firstName':'X','familyName':'Y','jerseyNum':'7'}]}
        e['header']['competitions'][0]['competitors'].append({'homeAway':side,'team':{'abbreviation':code},'score':str(score)})
        vals=['48',str(2*n),f'{n}-{2*n}','0-0','0-0','3','2','1','1','0','1','2','2','+10' if i==1 else '-10']
        athletes=[{'athlete':{'id':str(i*1000+j)},'didNotPlay':False,'stats':vals} for j in range(1,6)]
        athletes.append({'athlete':{'id':str(i*1000+6)},'didNotPlay':True,'stats':[]})
        e['boxscore']['players'].append({'team':{'abbreviation':code},'statistics':[{'labels':labels,'athletes':athletes}]})
    return g,match,old,p,e

class TestPublicFinal(unittest.TestCase):
    def setUp(self):self.g,self.match,self.old,self.p,self.e=fixture()
    def normal(self):return normalize_page(self.p,self.match,self.g,self.old,self.e)
    def test_complete_exact_rows_and_literal_inactive(self):
        br,ir,sr=self.normal()
        self.assertEqual(len(br),12);self.assertEqual(len(ir),2);self.assertEqual(sr,self.old)
        self.assertEqual(br[0]['minutes'],'48:00')
        self.assertEqual(br[5]['comment'],"DNP - Coach's Decision")
        self.assertEqual(br[5]['minutes'],'')
        self.assertNotIn(ir[0]['player_id'],{r['person_id'] for r in br})
        self.assertEqual(archive_gap_reasons(self.old,br),[])
        self.assertTrue(archive_gap_reasons(self.old,[]))
        self.assertTrue(archive_gap_reasons(self.old,br[1:]))
        self.assertTrue(archive_gap_reasons(dict(self.old,home_pts='',away_pts=''),br))
        self.assertEqual(reconcile_page(self.match['id'],br,ir,br,ir)[:2],([],[]))
        self.assertEqual(reconcile_page(self.match['id'],[],ir,br,ir)[:2],(br,[]))
    def test_incomplete_and_conflicting_fail_closed(self):
        for change in ('time','state','missing_stat','wrong_score','independent_row','duplicate','rounded_minutes','inactive_played','archive_score'):
            with self.subTest(change=change):
                self.setUp()
                if change=='time':self.p['gameTimeUTC']='2026-11-29T20:31:00Z'
                elif change=='state':self.p['gameStatus']=2
                elif change=='missing_stat':del self.p['homeTeam']['players'][0]['statistics']['assists']
                elif change=='wrong_score':self.p['homeTeam']['score']=99
                elif change=='independent_row':self.e['boxscore']['players'][0]['statistics'][0]['athletes'][0]['stats']=['48','20','10-20','0-0','0-0','3','9','1','1','0','1','2','2','+10']
                elif change=='duplicate':self.p['homeTeam']['players'].append(copy.deepcopy(self.p['homeTeam']['players'][0]))
                elif change=='rounded_minutes':self.p['homeTeam']['players'][0]['statistics']['minutes']='48'
                elif change=='inactive_played':self.p['homeTeam']['inactives'][0]['personId']=101
                elif change=='archive_score':self.old['home_pts']='99'
                with self.assertRaises((ValueError,KeyError)):self.normal()
    def test_exact_path_not_ambiguous_other_game_objects(self):
        html='<script id="__NEXT_DATA__">'+json.dumps({'props':{'pageProps':{'game':self.p,'other':{'gameId':self.p['gameId']}}}})+'</script>'
        self.assertEqual(extract_page(html.encode()),self.p)
        with self.assertRaises(ValueError):extract_page((html+html).encode())
    def test_observed_sdv_sixty_second_boundary_preserved(self):
        br,ir,sr=self.normal()
        archive=copy.deepcopy(br)
        archive[0]['minutes']='47:60'
        self.assertEqual(archive_gap_reasons(self.old,archive),[])
        self.assertEqual(reconcile_page(self.match['id'],archive,ir,br,ir)[:2],([],[]))
        self.assertEqual(archive[0]['minutes'],'47:60')
        archive[0]['minutes']='47:61'
        with self.assertRaises(ValueError):archive_gap_reasons(self.old,archive)
        self.p['homeTeam']['players'][0]['statistics']['minutes']='47:60'
        with self.assertRaises(ValueError):self.normal()
    def test_observed_espn_inactive_zero_placeholder_stays_unknown(self):
        # Actual 0022600309 NOP row: inactive-looking, didNotPlay false,
        # MIN '--', zero counts; NBA 0:00 with no reason. Preserve the
        # official row, exclude only this non-confirmed ESPN signature.
        p=self.p['homeTeam']['players'][5]
        p['statistics']['minutes']='0:00';p['comment']=''
        a=self.e['boxscore']['players'][0]['statistics'][0]['athletes'][5]
        a.update(active=False,didNotPlay=False,stats=['--','0','0-0','0-0','0-0','0','0','0','0','0','0','0','0','0'])
        audit={}
        br,ir,sr=normalize_page(self.p,self.match,self.g,self.old,self.e,audit=audit)
        self.assertEqual(br[5]['minutes'],'0:00')
        self.assertEqual(br[5]['comment'],'')
        self.assertNotIn(br[5]['person_id'],{x['player_id'] for x in ir})
        self.assertEqual(len(audit['espn_unknown_zero_stat_rows']),1)
        self.assertFalse(audit['unknown_assumed_DNP'])
        # A nonzero line or an active row must never be silently ignored.
        a['stats'][1]='1'
        with self.assertRaisesRegex(ValueError,'PAGE_ESPN_UNCONFIRMED_MINUTES_CONFLICT'):self.normal()
        a['stats'][1]='0';a['active']=True
        with self.assertRaisesRegex(ValueError,'PAGE_ESPN_UNCONFIRMED_MINUTES_CONFLICT'):self.normal()
        a['active']=False;a['stats'][0]='1'
        with self.assertRaisesRegex(ValueError,'PAGE_INDEPENDENT_COUNTING_LINES_CONFLICT'):self.normal()
    def test_unknown_comment_not_inferred_DNP(self):
        self.p['homeTeam']['players'][5]['comment']=''
        br,ir,sr=self.normal()
        self.assertEqual(br[5]['comment'],'')
        self.assertNotIn(br[5]['person_id'],{r['player_id'] for r in ir})

if __name__=='__main__':unittest.main()
