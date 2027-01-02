"""Strict three-point-attempt classification reconciliation, no stat editing.

Use only when each other independent counting line matches, the discrepant
row is uniquely identified on both providers, and the same official final's
complete event protocol reconstructs every player's shooting line. For each
discrepant player, independently match every field-goal event in ESPN by
event number, period, clock and outcome. Keep the original NBA row as-is.
"""
from collections import Counter
from decimal import Decimal
import re
import unicodedata
from public_final_page import signature, seconds, identity, integer, COUNT_FIELDS
from src.espn_adapter import club, number, pair

class ThreePointAttemptConflict(ValueError): pass

def reject(reason='PAGE_INDEPENDENT_COUNTING_LINES_CONFLICT'):
    raise ValueError(reason)

I=COUNT_FIELDS.index('three_pointers_attempted')
def without_3pa(sig):return sig[:I]+sig[I+1:]
def names(s):return unicodedata.normalize('NFKC',s).casefold().strip()

def isolated_shot_rows(rows,nba_lines,espn_lines,espn):
    if set(nba_lines)!=set(espn_lines):reject()
    conflicts=[]
    for code,nba in nba_lines.items():
        other=espn_lines[code]
        if nba==other:continue
        a,b=list((nba-other).elements()),list((other-nba).elements())
        # Only an isolated one-attempt classification; all other stats exact.
        if len(a)!=1 or len(b)!=1 or without_3pa(a[0])!=without_3pa(b[0]) or abs(a[0][I]-b[0][I])!=1:reject()
        if not all(s[3]<=s[I]<=s[2] for s in [a[0],b[0]]):reject()
        key=without_3pa(a[0])
        if sum(v for k,v in nba.items() if without_3pa(k)==key)!=1 or sum(v for k,v in other.items() if without_3pa(k)==key)!=1:reject()
        ar=[r for r in rows if r['team_tricode']==code and seconds(r['minutes'],True)>0 and signature(r)==a[0]]
        if len(ar)!=1:reject()
        row=ar[0];matches=[]
        for team in espn['boxscore']['players']:
            if club(team['team']['abbreviation'])!=code:continue
            team_id=identity(team['team']['id'])
            for group in team['statistics']:
                for athlete in group['athletes']:
                    if athlete.get('didNotPlay') is not False:continue
                    v=dict(zip(group['labels'],athlete['stats']))
                    if v['MIN']=='--':continue
                    sig=(number(v['PTS']),*pair(v['FG']),*pair(v['3PT']),*pair(v['FT']),
                         *(number(v[k]) for k in ('REB','AST','TO','STL','BLK','OREB','DREB','PF')),int(v['+/-']))
                    if sig==b[0]:
                        matches.append((athlete['athlete'],team_id))
        if len(matches)!=1:reject()
        athlete,team_id=matches[0]
        if names(athlete['displayName'])!=names(row['first_name']+' '+row['family_name']):reject()
        conflicts.append(dict(team=code,nba_id=row['person_id'],espn_id=identity(athlete['id']),espn_team_id=team_id,
                              nba_3pa=a[0][I],espn_3pa=b[0][I],fgm=a[0][1],fga=a[0][2]))
    if not conflicts:reject()
    return conflicts

def nba_clock(x):
    m=re.fullmatch(r'PT(\d{2})M(\d{2}\.\d{2})S',x)
    if not m or Decimal(m[2])>=60:reject('PBP_CLOCK_INVALID')
    return Decimal(m[1])*60+Decimal(m[2])
def espn_clock(x):
    if re.fullmatch(r'\d{1,2}:\d{2}(?:\.\d+)?',x):
        m,s=x.split(':')
        if Decimal(s)>=60:reject('PBP_ESPN_CLOCK_INVALID')
        return Decimal(m)*60+Decimal(s)
    if re.fullmatch(r'\d{1,2}(?:\.\d+)?',x) and Decimal(x)<60:return Decimal(x)
    reject('PBP_ESPN_CLOCK_INVALID')

def verify_shot_protocol(game,props,rows,espn,conflicts,g):
    p=props['game'];pb=props['playByPlay'];gid=str(game['gameId'])
    if any(p.get(k)!=game.get(k) for k in ('gameId','gameCode','gameStatus','gameTimeUTC','period','homeTeamId','awayTeamId')) or pb.get('gameId')!=gid:
        reject('PBP_EXACT_FIXTURE_MISMATCH')
    for side in ('home','away'):
        if any(p[side+'Team'].get(k)!=game[side+'Team'].get(k) for k in ('teamId','teamTricode','score')):reject('PBP_EXACT_TEAM_SCORE_MISMATCH')
    # Verify complete shooting reconstruction on both teams.
    played={str(r['person_id']):r for r in rows if seconds(r['minutes'],True)>0}
    all_rows={str(r['person_id']):r for r in rows}
    for side in ('home','away'):
        box={str(x['personId']):x for x in p[side+'Team']['players']}
        orig={str(x['personId']):x for x in game[side+'Team']['players']}
        if set(box)!=set(orig) or len(box)!=len(p[side+'Team']['players']):reject('PBP_BOX_POPULATION_MISMATCH')
        for i,x in box.items():
            if any(x['statistics'].get(k)!=orig[i]['statistics'].get(k) for k in ('minutes','fieldGoalsMade','fieldGoalsAttempted','threePointersMade','threePointersAttempted')):
                reject('PBP_BOX_SHOOTING_MISMATCH')
    actions=pb['actions'];period=integer(game['period'])
    if not isinstance(actions,list) or not 100<=len(actions)<=2000:reject('PBP_ACTIONS_INCOMPLETE')
    # NBA links a block/steal annotation to the same actionNumber as
    # the primary miss/turnover. actionId remains unique; shooting event
    # numbers (the independent ESPN join key) must be unique themselves.
    shot_numbers=[integer(x['actionNumber']) for x in actions if x['isFieldGoal']==1]
    if len(set(shot_numbers))!=len(shot_numbers) or len({integer(x['actionId']) for x in actions})!=len(actions):
        reject('PBP_DUPLICATE_EVENT')
    if [integer(x['actionId']) for x in actions]!=list(range(1,len(actions)+1)):reject('PBP_EVENT_SEQUENCE_INCOMPLETE')
    edges=[(integer(x['period']),x['subType']) for x in actions if x['actionType']=='period']
    if edges!=[(i,k) for i in range(1,period+1) for k in ('start','end')]:reject('PBP_PERIODS_INCOMPLETE')
    last=actions[-1]
    if last['actionType']!='period' or last['subType']!='end' or str(last['scoreHome'])!=str(game['homeTeam']['score']) or str(last['scoreAway'])!=str(game['awayTeam']['score']):
        reject('PBP_FINAL_SCORE_MISMATCH')
    counts={i:[0,0,0,0] for i in all_rows};events={}
    for x in actions:
        isfg=integer(x['isFieldGoal'])
        if isfg not in (0,1):reject('PBP_FIELD_GOAL_FLAG_INVALID')
        if not isfg:
            if x['actionType'] in ('Made Shot','Missed Shot'):reject('PBP_FIELD_GOAL_FLAG_CONFLICT')
            continue
        i=identity(x['personId'])
        if i not in played or identity(x['teamId'])!=played[i]['team_id'] or x['teamTricode']!=played[i]['team_tricode']:reject('PBP_SHOOTER_IDENTITY_MISMATCH')
        made=x['shotResult']=='Made'
        if (x['actionType'],x['shotResult']) not in (('Made Shot','Made'),('Missed Shot','Missed')):reject('PBP_SHOT_RESULT_INVALID')
        desc=x['description']
        if not isinstance(desc,str) or not desc:reject('PBP_SHOT_DESCRIPTION_INVALID')
        three=bool(re.search(r'\b3PT\b',desc.split('(')[0]))
        v=counts[i];v[0]+=1;v[1]+=made;v[2]+=three;v[3]+=made and three
        event=integer(x['actionNumber']);q=integer(x['period']);clock=nba_clock(x['clock'])
        if not 1<=q<=period or not 0<=clock<= (720 if q<=4 else 300):reject('PBP_SHOT_TIME_INVALID')
        events.setdefault(i,{})[event]=(q,clock,made,3 if three else 2)
    for i,r in all_rows.items():
        expected=[int(float(r[k])) for k in ('field_goals_attempted','field_goals_made','three_pointers_attempted','three_pointers_made')]
        if counts[i]!=expected:reject('PBP_SHOOTING_RECONSTRUCTION_CONFLICT')
    # ESPN's own individual play events corroborate all attempts and makes;
    # a missed shot's 2/3 classification alone may differ.
    for c in conflicts:
        official=events[c['nba_id']];other={};eid=g['espn_id']
        for x in espn['plays']:
            if x.get('shootingPlay') is not True:continue
            parts=x.get('participants') or []
            if not parts or str(parts[0].get('athlete',{}).get('id'))!=c['espn_id']:continue
            if x['type']['text'].startswith('Free Throw'):continue
            event_id=str(x['id'])
            if not event_id.startswith(eid) or not event_id[len(eid):].isdigit():reject('PBP_ESPN_EVENT_ID_INVALID')
            event=int(event_id[len(eid):]);made=x['scoringPlay']
            if event in other or type(made) is not bool or str(x['team']['id'])!=c['espn_team_id']:reject('PBP_ESPN_SHOT_IDENTITY_MISMATCH')
            q=integer(x['period']['number']);clock=espn_clock(x['clock']['displayValue']);value=integer(x['scoreValue'])
            if event not in official:reject('PBP_ESPN_EVENT_MISSING')
            nq,nclock,nmade,nvalue=official[event]
            if (q,clock,made)!=(nq,nclock,nmade) or value!=(nvalue if made else 0):reject('PBP_ESPN_SHOT_EVENT_CONFLICT')
            other[event]=True
        if set(other)!=set(official) or len(other)!=c['fga']:reject('PBP_ESPN_SHOT_POPULATION_MISMATCH')
        c['matched_field_goal_events']=len(other)
        c['official_three_point_event_numbers']=[k for k,v in official.items() if v[3]==3]
    return {'mode':'official_complete_play_by_play_plus_independent_event_identity','game_id':gid,'actions':len(actions),
            'all_player_shooting_lines_reconstructed':True,'all_other_independent_counting_fields_match':True,
            'discrepancies':conflicts,'raw_nba_rows_unchanged':True}
