"""Strict official public NBA final-page adapter; no fabricated CDN fields.

The public HTML page has its own boxscore schema, literal comments, exact
MM:SS and separate inactive list. Cross-check the final and the multiset of
all played counting-stat lines against the independent ESPN summary.
"""
from __future__ import annotations
from collections import Counter
from html.parser import HTMLParser
import json
import math
import re
from pathlib import Path
from derive_current_supplement import STAT
from src.espn_adapter import club, pair, number
from src.official_nba_gameday_status_research import utc
from supplement_reconciliation import reconcile_official_box, reconcile_official_inactive, archive_minute_seconds

class _Next(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=False)
        self.active=False
        self.blocks=[]
    def handle_starttag(self,tag,attrs):
        if tag=='script' and dict(attrs).get('id')=='__NEXT_DATA__':
            self.active=True;self.blocks.append('')
    def handle_endtag(self,tag):
        if tag=='script':self.active=False
    def handle_data(self,data):
        if self.active:self.blocks[-1]+=data

def extract_page_props(raw):
    parser=_Next()
    parser.feed(raw.decode('utf-8'))
    if len(parser.blocks)!=1:raise ValueError('PAGE_NEXT_DATA_NOT_UNIQUE')
    props=json.loads(parser.blocks[0])['props']['pageProps']
    return props

def extract_page(raw):
    game=extract_page_props(raw)['game']
    if not isinstance(game,dict):raise ValueError('PAGE_GAME_NOT_OBJECT')
    return game

def seconds(value,allow_empty=False):
    if value=='' and allow_empty:return 0
    if not isinstance(value,str) or not re.fullmatch(r'\d{1,3}:[0-5]\d',value):
        raise ValueError('PAGE_MINUTES_NOT_EXACT_MMSS')
    m,s=map(int,value.split(':'))
    return m*60+s

def integer(value,signed=False):
    if isinstance(value,bool) or not isinstance(value,(int,float)) or not math.isfinite(value) or int(value)!=value or (value<0 and not signed):
        raise ValueError('PAGE_INVALID_COUNTING_STAT')
    return int(value)

def string(obj,key):
    val=obj[key]
    if not isinstance(val,str):raise ValueError('PAGE_INVALID_TEXT:'+key)
    return val

def identity(value):
    if isinstance(value,bool) or not re.fullmatch(r'[1-9]\d*',str(value)):
        raise ValueError('PAGE_INVALID_NUMERIC_ID')
    return str(value)

# Exact per-player counting lines, independent of provider-specific player IDs.
# This multiset verifies all played rows without any fuzzy/name-based joins.
COUNT_FIELDS=('points','field_goals_made','field_goals_attempted',
 'three_pointers_made','three_pointers_attempted','free_throws_made','free_throws_attempted',
 'rebounds_total','assists','turnovers','steals','blocks','rebounds_offensive',
 'rebounds_defensive','fouls_personal','plus_minus_points')
def signature(row):
    return tuple(int(float(row[k])) for k in COUNT_FIELDS)

def espn_signatures(payload,g):
    eid=g.get('espn_id')
    if not isinstance(eid,str) or not eid.isdigit() or g['id']!='espn_'+eid:
        raise ValueError('PAGE_ESPN_ID_NOT_EXACT')
    header=payload['header'];comp,=header['competitions']
    if str(header['id'])!=eid or str(comp['id'])!=eid or utc(comp['date'])!=utc(g['utc']):
        raise ValueError('PAGE_ESPN_FIXTURE_MISMATCH')
    state=comp['status']['type']
    if state.get('completed') is not True or state.get('state')!='post':
        raise ValueError('PAGE_ESPN_NOT_FINAL')
    scores={}
    for t in comp['competitors']:
        side=t['homeAway'];code=club(t['team']['abbreviation'])
        if side not in ('home','away') or side in scores or code!=g[side]:
            raise ValueError('PAGE_ESPN_TEAM_CONFLICT')
        scores[side]=number(t['score'])
    if set(scores)!={'home','away'} or min(scores.values())<=0 or scores['home']==scores['away']:
        raise ValueError('PAGE_ESPN_SCORE_INVALID')
    out={}
    unknown=[]
    labels_required={'MIN','PTS','FG','3PT','FT','REB','AST','TO','STL','BLK','OREB','DREB','PF','+/-'}
    seen_ids=set()
    for team in payload['boxscore']['players']:
        code=club(team['team']['abbreviation'])
        if code not in (g['home'],g['away']) or code in out:raise ValueError('PAGE_ESPN_BOX_TEAM_CONFLICT')
        counts=Counter()
        for group in team['statistics']:
            labels=group['labels']
            if not labels_required<=set(labels) or len(labels)!=len(set(labels)):
                raise ValueError('PAGE_ESPN_BOX_SCHEMA_INCOMPLETE')
            for a in group['athletes']:
                pid=str(a['athlete']['id'])
                if not pid.isdigit() or pid in seen_ids:raise ValueError('PAGE_ESPN_PLAYER_DUPLICATE')
                seen_ids.add(pid)
                if a.get('didNotPlay') is True:continue
                if a.get('didNotPlay') is not False or len(a['stats'])!=len(labels):
                    raise ValueError('PAGE_ESPN_PLAYED_ROW_INVALID')
                v=dict(zip(labels,a['stats']))
                pm=str(v['+/-'])
                if not re.fullmatch(r'[+-]?\d+',pm):raise ValueError('PAGE_ESPN_PLUS_MINUS_INVALID')
                sig=(number(v['PTS']),*pair(v['FG']),*pair(v['3PT']),*pair(v['FT']),
                     *(number(v[k]) for k in ('REB','AST','TO','STL','BLK','OREB','DREB','PF')),int(pm))
                # Actual NOP-POR 0022600309: active=false, didNotPlay=false,
                # MIN='--', all stats zero. This is NOT a confirmed played
                # row and NOT an independent DNP label. NBA keeps its own
                # literal zero-time row. Never skip a nonzero stat signature.
                if v['MIN']=='--':
                    if a.get('active') is not False or any(sig):
                        raise ValueError('PAGE_ESPN_UNCONFIRMED_MINUTES_CONFLICT')
                    unknown.append({'team':code,'espn_person_id':pid,
                                    'minutes_literal':'--','active':False,'didNotPlay':False,
                                    'all_counting_stats_zero':True,'classification':'UNKNOWN'})
                    continue
                counts[sig]+=1
        if sum(counts.values())<5:raise ValueError('PAGE_ESPN_PLAYED_POPULATION_INCOMPLETE')
        out[code]=counts
    if set(out)!={g['home'],g['away']}:raise ValueError('PAGE_ESPN_MISSING_TEAM')
    return scores,out,unknown

def archive_gap_reasons(row,game_box):
    """A score is not a complete final. Match both team totals and minute sums.

    Minute tolerance covers published second rounding; NBA OT adds 25 team
    minutes. This detects zero-point missing players as well as empty boxes.
    Later SOURCE_QA still runs unchanged and rejects inconsistent archives.
    """
    try:
        scores=[float(row[s+'_pts']) for s in ('home','away')]
        scored=all(math.isfinite(v) and v>0 and v.is_integer() for v in scores) and scores[0]!=scores[1]
    except (ValueError,TypeError):scored=False
    if not scored:return ['SCORE_ABSENT_OR_INVALID']
    reasons=[]
    if len({r['person_id'] for r in game_box})!=len(game_box):reasons.append('DUPLICATE_BOX_ID')
    mins=[]
    for i,side in enumerate(('home','away')):
        rows=[r for r in game_box if r['team_id']==row[side+'_team_id'] and r['team_tricode']==row[side+'_team_abbreviation']]
        played=[r for r in rows if archive_minute_seconds(r['minutes'])>0]
        m=sum(archive_minute_seconds(r['minutes']) for r in played)
        p=sum(float(r['points']) for r in played)
        mins.append(m)
        if len(played)<5 or not math.isfinite(p) or abs(p-scores[i])>.01:reasons.append(side.upper()+'_INCOMPLETE_PLAYER_POINTS')
    target=14400+1500*max(0,round((mins[0]-14400)/1500))
    if any(not math.isfinite(m) or abs(m-target)>20 for m in mins):reasons.append('INCOMPLETE_OR_INCONSISTENT_TEAM_MINUTES')
    return reasons

def normalize_page(game,match,g,old,espn,audit=None,pbp=None):
    gid=match['id']
    if str(game['gameId'])!=gid or game['gameStatus']!=3 or game['gameTimeUTC']!=g['utc'] or game['gameTimeUTC']!=match['utc']:
        raise ValueError('PAGE_EXACT_FINAL_FIXTURE_MISMATCH')
    if not re.fullmatch(r'00226\d{5}',gid) or old['season']!='2027' or old['game_id']!=gid or old['season_type'] not in ('regular','regular-season'):
        raise ValueError('PAGE_REGULAR_SEASON_IDENTITY_MISMATCH')
    expected_code=old['game_date'].replace('-','')+'/'+g['away']+g['home']
    if game['gameCode']!=expected_code:raise ValueError('PAGE_GAME_CODE_MISMATCH')
    period=integer(game['period'])
    if not 4<=period<=12:raise ValueError('PAGE_FINAL_PERIOD_INVALID')
    team_seconds=14400+1500*(period-4)
    independent,espn_lines,espn_unknown=espn_signatures(espn,g)
    result=[];inactive=[];box_ids={};inactive_ids=set();nba_lines={}
    schedule=dict(old)
    for side in ('home','away'):
        team=game[side+'Team']
        tid=identity(team['teamId']);code=string(team,'teamTricode')
        if tid!=old[side+'_team_id'] or tid!=identity(game[side+'TeamId']) or code!=old[side+'_team_abbreviation'] or code!=g[side]:
            raise ValueError('PAGE_EXACT_TEAM_IDENTITY_MISMATCH')
        score=integer(team['score'])
        if score!=independent[side]:raise ValueError('PAGE_INDEPENDENT_FINAL_SCORE_CONFLICT')
        archived=old[side+'_pts']
        if archived not in ('','0','0.0') and float(archived)!=score:
            raise ValueError('PAGE_ARCHIVE_FINAL_SCORE_CONFLICT')
        # Preserve original schedule metadata and any already verified score.
        if archived in ('','0','0.0'):schedule[side+'_pts']=str(score)
        won='W' if score>independent['away' if side=='home' else 'home'] else 'L'
        if old[side+'_wl'] not in ('',won):raise ValueError('PAGE_ARCHIVE_WIN_LOSS_CONFLICT')
        if not old[side+'_wl']:schedule[side+'_wl']=won
        common={'team_id':tid,'team_city':string(team,'teamCity'),'team_name':string(team,'teamName'),
                'game_id':gid,'season':'2027','season_type_id':'2'}
        players=team['players'];inactives=team['inactives']
        if not isinstance(players,list) or not 5<=len(players)<=25 or not isinstance(inactives,list) or len(inactives)>25:
            raise ValueError('PAGE_PLAYER_POPULATION_INVALID')
        total=0;mins=0;lines=Counter()
        for p in players:
            pid=identity(p['personId'])
            if pid in box_ids or pid in inactive_ids:raise ValueError('PAGE_DUPLICATE_PLAYER_ID')
            st=p['statistics'];m=seconds(st['minutes'],True)
            comment=string(p,'comment')
            if m and re.match(r'^(DNP|DND|NWT|Inactive)\b',comment,re.I):raise ValueError('PAGE_PLAYED_COMMENT_CONFLICT')
            row=dict(common,team_tricode=code,team_slug=string(team,'teamSlug'),side=side,person_id=pid,
                     first_name=string(p,'firstName'),family_name=string(p,'familyName'),name_i=string(p,'nameI'),
                     player_slug=string(p,'playerSlug'),position=string(p,'position'),comment=comment,
                     jersey_num=string(p,'jerseyNum'),minutes=st['minutes'])
            for target,src in STAT.items():
                val=st[src]
                if target.endswith('_percentage'):
                    if isinstance(val,bool) or not isinstance(val,(int,float)) or not math.isfinite(val) or not 0<=val<=1:
                        raise ValueError('PAGE_INVALID_PERCENTAGE')
                else:integer(val,signed=target=='plus_minus_points')
                row[target]=str(val)
            a={k:int(float(row[k])) for k in COUNT_FIELDS}
            if not (a['three_pointers_made']<=a['field_goals_made']<=a['field_goals_attempted']
                    and a['three_pointers_made']<=a['three_pointers_attempted']<=a['field_goals_attempted']
                    and a['free_throws_made']<=a['free_throws_attempted']
                    and a['rebounds_offensive']+a['rebounds_defensive']==a['rebounds_total']
                    and 2*a['field_goals_made']+a['three_pointers_made']+a['free_throws_made']==a['points']):
                raise ValueError('PAGE_STAT_ARITHMETIC_CONFLICT')
            if not m and any(a.values()):raise ValueError('PAGE_ZERO_MINUTES_NONZERO_STATS')
            if m:
                if m>team_seconds//5:raise ValueError('PAGE_PLAYER_MINUTES_IMPOSSIBLE')
                total+=a['points'];mins+=m;lines[signature(row)]+=1
            box_ids[pid]=(tid,m);result.append(row)
        if total!=score or abs(mins-team_seconds)>20 or abs(seconds(team['statistics']['minutes'])-team_seconds)>2:
            raise ValueError('PAGE_INCOMPLETE_TEAM_TOTALS')
        nba_lines[code]=lines
        for p in inactives:
            pid=identity(p['personId'])
            if pid in inactive_ids or (pid in box_ids and box_ids[pid]!=(tid,0)):
                raise ValueError('PAGE_INACTIVE_IDENTITY_OR_PLAYED_CONFLICT')
            inactive_ids.add(pid)
            inactive.append(dict(common,player_id=pid,first_name=string(p,'firstName'),last_name=string(p,'familyName'),
                                 jersey_num=string(p,'jerseyNum'),team_abbreviation=code))
    # A player listed inactive for the first team cannot appear for the other.
    if len(box_ids)!=len(result):raise ValueError('PAGE_DUPLICATE_FINAL_BOX')
    exact=nba_lines==espn_lines
    shot_audit=None
    if not exact:
        from public_final_shot_reconciliation import isolated_shot_rows, verify_shot_protocol, ThreePointAttemptConflict
        conflicts=isolated_shot_rows(result,nba_lines,espn_lines,espn)
        if pbp is None:raise ThreePointAttemptConflict('PAGE_INDEPENDENT_COUNTING_LINES_CONFLICT')
        shot_audit=verify_shot_protocol(game,pbp,result,espn,conflicts,g)
    if audit is not None:
        audit.update(espn_unknown_zero_stat_rows=espn_unknown,
                     unknown_assumed_DNP=False, all_positive_nba_counting_lines_matched=exact,
                     all_other_counting_lines_matched=True, shot_protocol_reconciliation=shot_audit)
    return result,inactive,schedule

def reconcile_page(gid,box,rosters,br,ir):
    new_box,bqa=reconcile_official_box(gid,box,br)
    # Existing helper verifies identity membership, not a statistical row.
    # Include explicit inactive identities for verification only, NEVER append
    # manufactured zero-stat rows to the archive for these people.
    boxids={r['person_id'] for r in br}
    identities=br+[{'game_id':gid,'person_id':r['player_id']} for r in ir if r['player_id'] not in boxids]
    new_inactive,iqa=reconcile_official_inactive(gid,box,rosters,identities,ir)
    iqa['identity_only_inactive_references_not_box_rows']=True
    exact={r['person_id']:r for r in br}
    for r in box:
        if r['game_id']==gid:
            for key in ('comment','position'):
                if r[key]!=exact[r['person_id']][key]:raise ValueError('PAGE_ARCHIVE_LITERAL_FIELD_CONFLICT:'+key)
    return new_box,new_inactive,bqa,iqa

