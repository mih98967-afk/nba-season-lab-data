"""Apply the reviewed current catalog bridge without changing old forecasts."""
from __future__ import annotations
import copy
import datetime as dt
import json
from pathlib import Path
import re
from model_store import ROOT,sha256

OVERLAY_PATH=ROOT/'research_extension/position_20261118/results/CURRENT_CATALOG_IDENTITY_OVERLAY.json'


def _time(value):
    stamp=dt.datetime.fromisoformat(str(value).replace('Z','+00:00'))
    if stamp.tzinfo is None:raise ValueError('NAIVE_IDENTITY_OBSERVATION_TIME')
    return stamp.astimezone(dt.timezone.utc)


def apply_reviewed_identity(identity,catalog,issued_at,*,overlay=None,source_catalog_sha256=None):
    overlay=overlay if overlay is not None else json.loads(OVERLAY_PATH.read_text())
    if overlay.get('schema')!='nba_catalog_identity_overlay_v1':raise ValueError('INVALID_IDENTITY_OVERLAY_SCHEMA')
    if _time(overlay['observed_at_utc'])>_time(issued_at):raise ValueError('IDENTITY_EVIDENCE_NOT_YET_OBSERVED')
    # Provenance hashes raw data/catalog.json, not Hosting's larger base wrapper.
    # The exact per-player fingerprints below bind the bridge to Hosting's IDs.
    if source_catalog_sha256 is not None and overlay.get('source_sha256',{}).get('catalog')!=source_catalog_sha256:
        raise ValueError('IDENTITY_OVERLAY_CATALOG_HASH_CHANGED')
    result=copy.deepcopy(identity);seen=set()
    for cid,item in overlay['players'].items():
        player=catalog.get(cid)
        if player is None:raise ValueError('IDENTITY_OVERLAY_UNKNOWN_CATALOG_ID')
        for source,target in [('catalog_name','name'),('catalog_team','team'),('catalog_position','pos')]:
            if item.get(source)!=player.get(target):raise ValueError('IDENTITY_CATALOG_FINGERPRINT_MISMATCH:'+cid)
        nba=str(item.get('nba_id',''))
        if item.get('confidence')!='high' or not re.fullmatch(r'[1-9]\d*',nba):raise ValueError('IDENTITY_OVERLAY_UNVERIFIED_ID')
        if nba in seen:raise ValueError('IDENTITY_OVERLAY_DUPLICATE_NBA_ID')
        seen.add(nba)
        result[cid]=dict(result.get(cid,{}),nba_id=nba,confidence='high',
                         reviewed_current_identity=True,reviewed_identity_method=item.get('method'),
                         reviewed_identity_observed_at_utc=overlay['observed_at_utc'])
    return result,{'schema':overlay['schema'],'observed_at_utc':overlay['observed_at_utc'],
                   'mapped_catalog_players':len(overlay['players']),'unresolved_catalog_players':len(overlay.get('unresolved',[])),
                   'historical_vintage_verified':False,'old_frozen_forecasts_changed':False}


# Identity-only current-season additions. Historical catalog and raw identity
# source remain immutable. No private quotes, FP or owner data in this file.
EXTENSION_PATH=Path(__file__).resolve().with_name('CATALOG_EXTENSION_V1.json')


def apply_catalog_extension(identity,catalog,issued_at,extension,teams):
    if set(extension)!={'schema','observed_at_utc','players'} or extension['schema']!='nba_catalog_extension_v1':
        raise ValueError('INVALID_CATALOG_EXTENSION_SCHEMA')
    if _time(extension['observed_at_utc'])>_time(issued_at):raise ValueError('EXTENSION_NOT_YET_OBSERVED')
    rows=extension['players']
    if not isinstance(rows,list) or not 0<len(rows)<=100:raise ValueError('INVALID_EXTENSION_SIZE')
    key=lambda value:re.sub(r'[^\w]','',str(value or '').casefold(),flags=re.UNICODE)
    existing_names={key(p.get('english')) for p in catalog.values()}
    known_nba={str(p.get('nba_id')) for p in identity.values() if p.get('nba_id')}
    out=copy.deepcopy(identity);players=dict(catalog);espn=set()
    for p in rows:
        if not isinstance(p,dict) or set(p)!={'id','nba_id','name','english','team','pos','espn_person_id'}:raise ValueError('EXTENSION_NONIDENTITY_FIELDS')
        if not all(isinstance(p[field],str) and p[field].strip()==p[field] and 0<len(p[field])<=100 and not any(ord(c)<32 for c in p[field]) for field in p):raise ValueError('INVALID_EXTENSION_FIELDS')
        nba=p['nba_id'];cid=p['id'];eng=key(p['english']);eid=p['espn_person_id']
        if not re.fullmatch(r'[1-9]\d{0,11}',nba) or cid!='nba_'+nba or not re.fullmatch(r'[1-9]\d{0,11}',eid):raise ValueError('INVALID_EXTENSION_ID')
        if cid in players or cid in out or nba in known_nba or eid in espn or not eng or eng in existing_names:raise ValueError('EXTENSION_IDENTITY_COLLISION')
        if p['team'] not in teams or p['pos'] not in ('PG','SG','SF','PF','C'):raise ValueError('INVALID_EXTENSION_TEAM_POSITION')
        players[cid]={**p,'forecast':True,'legacy_seed_use_allowed':False,'catalog_extension':True,'start_price':None,'mean_if_play':None,'games':[],'history':[]}
        out[cid]={'nba_id':nba,'confidence':'high','reviewed_current_identity':True,'reviewed_identity_method':'identity_only_catalog_extension','reviewed_identity_observed_at_utc':extension['observed_at_utc']}
        known_nba.add(nba);espn.add(eid);existing_names.add(eng)
    return out,players,{'schema':extension['schema'],'observed_at_utc':extension['observed_at_utc'],'added_players':len(rows),'historical_vintage_verified':False,'legacy_seed_allowed':False}
