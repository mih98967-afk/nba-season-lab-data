"""One bounded read-only real-source check; run on the exact PR branch."""
import argparse
import datetime as dt
import json
from pathlib import Path
from zoneinfo import ZoneInfo
from model_store import ROOT
from refresh_sources import collect,fetch,archive_fixture_candidate,read_csv,supplemental_source,validate
from public_final_page import archive_gap_reasons,extract_page,normalize_page,reconcile_page
from export_feed import effective_public_games,schedule_key,FINAL_STATES,iso

def main():
    p=argparse.ArgumentParser();p.add_argument('--work',type=Path,required=True);a=p.parse_args()
    a.work.mkdir(parents=True,exist_ok=False)
    report={'status':'BLOCKED','research_only':True,'no_publication':True,'controls':[]}
    try:
        raw=a.work/'raw_current'
        manifest=collect((2027,),raw)
        completed=iso(dt.datetime.now(dt.timezone.utc))
        for item in manifest:
            item['request_started_at_utc']=item.get('fetched_at_utc');item['fetched_at_utc']=completed
            item['availability_is_completed_batch_upper_bound']=True
        (raw/'manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
        if len(manifest)!=4 or any(r['status']!='retrieved' for r in manifest):raise ValueError('raw archive incomplete')
        _,sc=read_csv(raw/'nba_schedule_2027.csv.gz');_,box=read_csv(raw/'player_boxscores_2027.csv');_,roster=read_csv(raw/'game_rosters_2027.csv')
        games=effective_public_games(json.loads((ROOT/'data/schedule.json').read_text()),json.loads((ROOT/'data/live.json').read_text()))
        index={r['game_id']:r for r in sc}
        # Independent archived controls chosen in advance: both 28-Nov finals.
        controls=[g for g in games if g['status'] in FINAL_STATES and schedule_key(g)[0]=='2026-11-28'][:2]
        if len(controls)!=2:raise ValueError('control population incomplete')
        for g in controls:
            match=archive_fixture_candidate(g,sc);gid=match['id'];old=index[gid]
            if archive_gap_reasons(old,[r for r in box if r['game_id']==gid]):raise ValueError('control archive incomplete')
            page=a.work/(gid+'-control.html');espn=a.work/(gid+'-control-espn.json')
            src=[fetch('https://www.nba.com/game/'+g['away'].lower()+'-vs-'+g['home'].lower()+'-'+gid+'/box-score',page,8_000_000),
                 fetch('https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event='+g['espn_id'],espn,5_000_000)]
            br,ir,sr=normalize_page(extract_page(page.read_bytes()),match,g,old,json.loads(espn.read_text()))
            nb,ni,bqa,iqa=reconcile_page(gid,box,roster,br,ir)
            if nb or ni or sr!=old:raise ValueError('historical source parity not exact')
            report['controls'].append({'game_id':gid,'sources':src,'box':bqa,'inactive':iqa,'exact_archive_parity':True})
        asof=dt.datetime.now(dt.timezone.utc).astimezone(ZoneInfo('America/New_York')).date().isoformat()
        prov=supplemental_source(raw,a.work/'derived',ROOT/'data',asof)
        qa=validate(a.work/'derived')
        report.update(status='PASS',asof=asof,added_games=prov['added_games'],source_qa=qa['schedule'])
    except Exception as exc:
        report['error']=str(exc)[:500]
        raise
    finally:
        (a.work/'REPORT.json').write_text(json.dumps(report,indent=2)+'\n')
        print(json.dumps(report,indent=2))

if __name__=='__main__':main()
