"""Free, bounded daily source intake with a strict official-NBA lag supplement.

Historical twelve files are hash pinned and cacheable. Four current archives are
fetched once. Up to 18 recent incomplete finals use the official public NBA game
page with independent ESPN final/counting-line verification; no denied CDN retry.
"""
from __future__ import annotations
import argparse
import csv
import datetime as dt
import gzip
import hashlib
import importlib.util
import json
import os
import re
from urllib.error import HTTPError
from pathlib import Path
import shutil
import sys
import urllib.request
from urllib.parse import urlsplit
from collections import defaultdict
from model_store import HERE,ROOT,add_research_path,sha256
from export_feed import utc,iso,schedule_key,finite,effective_public_games,FINAL_STATES
add_research_path()
from collect_sources import collect

HELPER=ROOT/'research_extension/prospective_20261118'
sys.path.insert(0,str(HELPER))
from derive_current_supplement import normalize,official_schedule,fixture_match,read_csv,write_csv
from supplement_reconciliation import reconcile_official_inactive,reconcile_official_box
from public_final_page import archive_gap_reasons, extract_page, extract_page_props, normalize_page, reconcile_page
from public_final_retry import capture_verified_pair, RETRY_DELAYS_SECONDS
from public_final_shot_reconciliation import ThreePointAttemptConflict


def fetch(url,path,limit=80_000_000):
    allowed=url.startswith('https://github.com/sportsdataverse/sportsdataverse-data/releases/download/') or url.startswith('https://cdn.nba.com/static/json/')
    page=bool(re.fullmatch(r'https://www\.nba\.com/game/[a-z]{3}-vs-[a-z]{3}-00226\d{5}/(?:box-score|play-by-play)',url))
    espn=bool(re.fullmatch(r'https://site\.api\.espn\.com/apis/site/v2/sports/basketball/nba/summary\?event=\d+',url))
    if not (allowed or page or espn):raise ValueError('UNSUPPORTED_PUBLIC_SOURCE')
    req=urllib.request.Request(url,headers={'User-Agent':'NBA-Season-Lab/free-reproducible-inference','Referer':'https://www.nba.com/','Accept':'application/json,*/*'})
    started=iso(dt.datetime.now(dt.timezone.utc))
    with urllib.request.urlopen(req,timeout=45) as response:
        if (page or espn) and (urlsplit(response.geturl()).scheme!='https' or urlsplit(response.geturl()).hostname!=urlsplit(url).hostname):
            raise ValueError('PUBLIC_FINAL_SOURCE_REDIRECT_REJECTED')
        blob=response.read(limit+1)
    if len(blob)>limit:raise ValueError('SOURCE_SIZE_LIMIT')
    Path(path).write_bytes(blob)
    return {'url':url,'file':Path(path).name,'started_at_utc':started,'fetched_at_utc':iso(dt.datetime.now(dt.timezone.utc)),
            'status':'retrieved','sha256':sha256(blob),'bytes':len(blob)}


def historical_cache(cache):
    cache=Path(cache)
    preserved=Path(os.environ.get('NBA_RESEARCH_BASE',ROOT/'research_base'))/'source/upstream'
    if cache.resolve()==preserved.resolve():raise ValueError('PRESERVED_SOURCE_CACHE_CANNOT_BE_MUTATED')
    cache.mkdir(parents=True,exist_ok=True)
    pinned=json.loads((HERE/'HISTORICAL_SOURCE_MANIFEST.json').read_text())
    for item in pinned:
        path=cache/item['file']
        if not path.is_file() or sha256(path.read_bytes())!=item['sha256']:fetch(item['url'],path)
        if sha256(path.read_bytes())!=item['sha256']:raise ValueError('HISTORICAL_SOURCE_REVISION_REJECTED:'+item['file'])
        if path.suffix=='.parquet':
            import pyarrow.parquet as pq
            dest=path.with_suffix('.csv.gz')
            marker=cache/(dest.name+'.conversion.json')
            existing=json.loads(marker.read_text()) if marker.exists() else {}
            if not dest.exists() or existing.get('source_sha256')!=item['sha256'] or existing.get('derived_sha256')!=sha256(dest.read_bytes()):
                table=pq.read_table(path)
                with gzip.open(dest,'wt',newline='',encoding='utf8') as f:
                    w=csv.DictWriter(f,fieldnames=table.column_names);w.writeheader()
                    for batch in table.to_batches(max_chunksize=10000):w.writerows(batch.to_pylist())
                marker.write_text(json.dumps({'source_sha256':item['sha256'],'derived_sha256':sha256(dest.read_bytes())})+'\n')
    return cache


def archive_fixture_candidate(game,archive):
    """Select a unique regular-season NBA ID, not an official UTC assertion.

    The exact ET/home/away key comes from the independent verified public calendar.
    The returned ID must subsequently be confirmed by the official final box,
    including its own UTC timestamp, team IDs, complete players and team totals.
    """
    key=schedule_key(game)
    candidates=[r for r in archive if
                (r['game_date'][:10],r['home_team_abbreviation'],r['away_team_abbreviation'])==key
                and str(r.get('season'))=='2027' and r.get('season_type') in ('regular-season','regular')]
    if len(candidates)!=1:
        raise ValueError('SUPPLEMENT_ARCHIVE_FIXTURE_NOT_UNIQUE')
    row=candidates[0];gid=str(row['game_id'])
    if not re.fullmatch(r'00226\d{5}',gid) or sum(str(r['game_id'])==gid for r in archive)!=1:
        raise ValueError('SUPPLEMENT_ARCHIVE_GAME_ID_INVALID_OR_DUPLICATE')
    if any(not str(row.get(k,'')).isdigit() for k in ('home_team_id','away_team_id')) or row['home_team_id']==row['away_team_id']:
        raise ValueError('SUPPLEMENT_ARCHIVE_TEAM_ID_INVALID')
    return {'id':gid,'home':key[1],'away':key[2],'utc':game['utc']}


def supplemental_source(raw_current,out,snapshot,asof,fetcher=fetch):
    """Pure file derivation except injected bounded fetcher; originals unchanged."""
    raw_current,out,snapshot=map(Path,(raw_current,out,snapshot))
    current=out/'source/current'
    if current.exists():raise ValueError('DERIVED_SOURCE_DESTINATION_ALREADY_EXISTS')
    current.mkdir(parents=True)
    for path in raw_current.iterdir():
        if path.is_file():shutil.copyfile(path,current/path.name)
    live=json.loads((snapshot/'live.json').read_text())
    schedule=json.loads((snapshot/'schedule.json').read_text())
    games=effective_public_games(schedule,live)
    boxfields,box=read_csv(current/'player_boxscores_2027.csv')
    rosterfields,rosters=read_csv(current/'game_rosters_2027.csv')
    scfields,sc=read_csv(current/'nba_schedule_2027.csv.gz')
    scidx={r['game_id']:i for i,r in enumerate(sc)}
    if len(scidx)!=len(sc):raise ValueError('SUPPLEMENT_DUPLICATE_ARCHIVE_GAME_ID')
    by_game=defaultdict(list)
    for row in box:by_game[row['game_id']].append(row)
    missing=[]
    for g in games:
        if g.get('status') not in FINAL_STATES or schedule_key(g)[0]>=asof:continue
        match=archive_fixture_candidate(g,sc)
        reasons=archive_gap_reasons(sc[scidx[match['id']]],by_game[match['id']])
        if reasons:missing.append((g,match,reasons))
    if len(missing)>18:raise ValueError('OFFICIAL_SUPPLEMENT_GAME_LIMIT')
    if any((dt.date.fromisoformat(asof)-dt.date.fromisoformat(schedule_key(g)[0])).days>3 for g,_,_ in missing):
        raise ValueError('OFFICIAL_SUPPLEMENT_TOO_OLD')
    direct=out/'direct_nba';direct.mkdir()
    sources=[];added=[];newbox=[];newrosters=[]
    shot_budget=4  # at most four extra official protocols per run
    retry_budget=list(RETRY_DELAYS_SECONDS)  # shared across all games, at most two extra pairs per run
    schedule_resolution={'mode':'not_needed'}
    if missing:
        ordered=sorted(missing,key=lambda v:(v[0]['utc'],v[0]['id']))
        requests=[{'calendar_game_id':g['id'],'nba_game_id':match['id'],'game_utc':g['utc'],
                   'date_et':schedule_key(g)[0],'home':g['home'],'away':g['away'],'gap_reasons':reasons}
                  for g,match,reasons in ordered]
        (direct/'SUPPLEMENT_REQUESTS.json').write_text(json.dumps({'missing_games':requests},indent=2)+'\n')
        schedule_resolution={'mode':'unique_archive_id_verified_by_official_public_page_and_independent_ESPN',
                             'mandatory_CDN_requested':False}
        (direct/'SCHEDULE_RESOLUTION.json').write_text(json.dumps(schedule_resolution,indent=2)+'\n')
        for g,match,reasons in ordered:
            gid=match['id'];old=sc[scidx[gid]]
            eid=g.get('espn_id')
            if not isinstance(eid,str) or not eid.isdigit() or g['id']!='espn_'+eid:
                raise ValueError('SUPPLEMENT_ESPN_ID_NOT_EXACT')
            page_url='https://www.nba.com/game/'+g['away'].lower()+'-vs-'+g['home'].lower()+'-'+gid+'/box-score'
            espn_url='https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event='+eid
            attempts=[]
            try:
                independent_audit={}
                def verify(page_path,espn_path):
                    nonlocal shot_budget
                    independent_audit.clear()
                    game=extract_page(page_path.read_bytes());espn=json.loads(espn_path.read_text())
                    try:
                        return normalize_page(game,match,g,old,espn,audit=independent_audit)
                    except ThreePointAttemptConflict:
                        if shot_budget<=0:raise ValueError('PBP_RECONCILIATION_BUDGET_EXHAUSTED')
                        shot_budget-=1
                        path=direct/(page_path.name.replace('-public.html','-play-by-play.html'))
                        sources.append(fetcher(page_url.replace('/box-score','/play-by-play'),path,8_000_000))
                        return normalize_page(game,match,g,old,espn,audit=independent_audit,pbp=extract_page_props(path.read_bytes()))
                br,ir,sr=capture_verified_pair(gid,direct,page_url,espn_url,fetcher,verify,sources,attempts,retry_budget)
                new_box,new_inactive,box_reconciliation,inactive_reconciliation=reconcile_page(gid,box,rosters,br,ir)
            except Exception as exc:
                (direct/'SUPPLEMENT_FAILURE.json').write_text(json.dumps({
                    'nba_game_id':gid,'calendar_game_id':g['id'],'page_url':page_url,'espn_url':espn_url,
                    'http_status':getattr(exc,'code',None),'reason':str(exc)[:400],
                    'observed_at_utc':iso(dt.datetime.now(dt.timezone.utc)),
                    'successful_sources_before_failure':sources,'pair_attempts':attempts,
                    'no_unverified_substitution':True},indent=2)+'\n')
                raise
            newbox.extend(new_box);newrosters.extend(new_inactive);sc[scidx[gid]]=sr
            added.append({'nba_game_id':gid,'calendar_game_id':g['id'],'game_utc':g['utc'],
                          'fixture_evidence':schedule_resolution['mode'],'gap_reasons':reasons,
                          'box_rows':len(new_box),'official_box_rows':len(br),
                          'explicit_inactive_rows':len(new_inactive),'official_inactive_rows':len(ir),
                          'box_reconciliation':box_reconciliation,'inactive_reconciliation':inactive_reconciliation,
                          'independent_counting_lines_match':independent_audit['all_positive_nba_counting_lines_matched'],'independent_audit':independent_audit,'pair_attempts':attempts})
    if added:
        write_csv(current/'player_boxscores_2027.csv',boxfields,box+newbox)
        # Preserve archive bytes and source clock when all official inactive
        # player-games were already present and verified in the raw archive.
        if newrosters:
            write_csv(current/'game_rosters_2027.csv',rosterfields,rosters+newrosters)
        write_csv(current/'nba_schedule_2027.csv.gz',scfields,sc)
    raw_manifest=json.loads((raw_current/'manifest.json').read_text())
    availability=iso(max(utc(r['fetched_at_utc']) for r in raw_manifest+sources))
    manifest=[]
    for item in raw_manifest:
        path=current/item['file'];entry=dict(item,sha256=sha256(path.read_bytes()),bytes=path.stat().st_size)
        if entry['sha256']!=item['sha256']:
            entry.update(original_archive_sha256=item['sha256'],processing='Verified additive official NBA final supplement',
                         source_derivation='DERIVATION.json',fetched_at_utc=availability)
        manifest.append(entry)
    (current/'manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
    (direct/'MANIFEST.json').write_text(json.dumps({'sources':sources},indent=2)+'\n')
    provenance={'schema':'nba-current-source-additive-official-supplement-v1','source_availability_upper_bound_utc':availability,
                'built_at_utc':iso(dt.datetime.now(dt.timezone.utc)),'raw_archive_manifest_sha256':sha256((raw_current/'manifest.json').read_bytes()),
                'direct_sources':sources,'schedule_resolution':schedule_resolution,'added_games':added,'original_sources_modified':False,'UNKNOWN_is_DNP':False,
                'injury_source_unchanged':True,'injury_source_freshness_not_upgraded':True,'fit_or_tuning_performed':False,
                'normalizer_sha256':sha256((HERE/'public_final_page.py').read_bytes()),
                'legacy_normalizer_sha256':sha256((HELPER/'derive_current_supplement.py').read_bytes())}
    (out/'DERIVATION.json').write_text(json.dumps(provenance,indent=2)+'\n')
    capture={'completed_at_utc':availability,'derivation_sha256':sha256((out/'DERIVATION.json').read_bytes()),
             'availability_bound_is_latest_captured_input':True}
    (out/'CAPTURE_SUMMARY.json').write_text(json.dumps(capture,indent=2)+'\n')
    return provenance


def validate(out):
    spec=importlib.util.spec_from_file_location('daily_source_qa',HELPER/'validate_current_sources.py')
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
    module.OUT=Path(out);module.CURRENT=Path(out)/'source/current';module.main()
    qa=json.loads((Path(out)/'SOURCE_QA.json').read_text())
    if qa['status']!='INTERNAL_COHERENCE_PASS':raise ValueError('DAILY_SOURCE_COHERENCE_FAILED')
    return qa


def main():
    p=argparse.ArgumentParser();p.add_argument('--work',type=Path,required=True);p.add_argument('--cache',type=Path,required=True)
    p.add_argument('--snapshot-data',type=Path,required=True);p.add_argument('--asof-date',required=True)
    p.add_argument('--current-source',type=Path,help='Optional already captured immutable archive for a reproducible offline run')
    a=p.parse_args();a.work.mkdir(parents=True,exist_ok=True)
    historic=historical_cache(a.cache)
    raw=a.current_source or a.work/'raw_current'
    if a.current_source is None:
        manifest=collect((2027,),raw)
        # The preserved collector records the request start under fetched_at_utc.
        # Keep it as provenance, but use the actual completed batch as a
        # conservative availability bound for every newly downloaded archive.
        completed=iso(dt.datetime.now(dt.timezone.utc))
        for item in manifest:
            item['request_started_at_utc']=item.get('fetched_at_utc')
            item['fetched_at_utc']=completed
            item['availability_is_completed_batch_upper_bound']=True
        (raw/'manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
        if len(manifest)!=4 or any(r['status']!='retrieved' for r in manifest):raise ValueError('CURRENT_SOURCE_FETCH_FAILED')
    supplemental_source(raw,a.work/'derived',a.snapshot_data,a.asof_date)
    source=a.work/'derived/source';(source/'upstream').symlink_to(historic.resolve(),target_is_directory=True)
    shutil.copyfile(HERE/'HISTORICAL_SOURCE_MANIFEST.json',source/'upstream_manifest.json')
    qa=validate(a.work/'derived')
    print(json.dumps({'source':str(source),'capture':str(a.work/'derived/CAPTURE_SUMMARY.json'),
                      'source_qa':str(a.work/'derived/SOURCE_QA.json'),'latest_completed':qa['schedule']['latest_completed_date']},indent=2))


if __name__=='__main__':main()

