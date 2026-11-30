"""Run exact frozen inference on already verified source capture, without publishing.

No re-fetch of current finals. No fitting or injury-CDN retry. Optional fresh
official extension is intentionally not exercised in this base-model dry run.
"""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys

from model_store import HERE,ROOT
from refresh_sources import historical_cache

def main():
    p=argparse.ArgumentParser()
    p.add_argument('--work',type=Path,required=True)
    p.add_argument('--history-cache',type=Path,required=True)
    a=p.parse_args()
    work=a.work.resolve()
    source=work/'derived/source'
    report={'status':'BLOCKED','candidate_only':True,'publication_performed':False,
            'optional_fresh_official_extension_exercised':False,'fit_performed':False}
    out=work/'candidate'
    out.mkdir(exist_ok=False)
    inputs=[ROOT/'data/model_forecasts_v1.json',ROOT/'data/matchup_difficulty_v1.json']
    before={str(p.relative_to(ROOT)):hashlib.sha256(p.read_bytes()).hexdigest() for p in inputs}
    link=source/'upstream'
    try:
        intake=json.loads((work/'REPORT.json').read_text())
        if intake.get('status')!='PASS':raise ValueError('SOURCE_RECOVERY_NOT_PASSED')
        cache=historical_cache(a.history_cache.resolve())
        link.symlink_to(cache.resolve(),target_is_directory=True)
        shutil.copyfile(HERE/'HISTORICAL_SOURCE_MANIFEST.json',source/'upstream_manifest.json')
        def run(script,*args):
            subprocess.run([sys.executable,str(script),*map(str,args)],cwd=ROOT,check=True)
        base=ROOT/'site/hosting_v620/data/base.json'
        data=ROOT/'data'
        feed=out/'model_forecasts_v1.json'
        inference=out/'inference'
        run(HERE/'export_feed.py','--source',source,'--capture',work/'derived/CAPTURE_SUMMARY.json',
            '--source-qa',work/'derived/SOURCE_QA.json','--snapshot-data',data,'--base',base,
            '--asof-date',intake['asof'],'--out',feed,'--work',inference,
            '--bucket-report',HERE/'BUCKET_ELIGIBILITY.json','--site-gate',HERE/'SITE_DEFAULT_GATE.json')
        run(ROOT/'research_extension/position_20261118/build_difficulty.py','--future-frame',inference/'future_features.pkl',
            '--source',source,'--asof-date',intake['asof'],'--work',out/'difficulty-work',
            '--output',out/'matchup_difficulty_v1.json')
        run(HERE/'verify_release.py','--feed',feed,'--research-feed',inference/'full_research_forecasts.json',
            '--features',inference/'future_features.pkl','--snapshot-data',data,'--base',base,
            '--out',inference/'RELEASE_QA.json')
        release=json.loads((inference/'RELEASE_QA.json').read_text())
        if release.get('status')!='PASS':raise ValueError('FROZEN_RELEASE_PARITY_FAILED')
        prediction=json.loads(feed.read_text())
        difficulty=json.loads((out/'matchup_difficulty_v1.json').read_text())
        report.update(status='PASS',asof_date_et=prediction['asof_date_et'],
                      issued_at_utc=prediction['issued_at_utc'],valid_until_utc=prediction['valid_until_utc'],
                      forecast_coverage=prediction['coverage'],source_schedule=intake['source_qa'],
                      difficulty_latest_outcome=difficulty['latest_outcome_date'],
                      feed_sha256=hashlib.sha256(feed.read_bytes()).hexdigest(),
                      release_qa=release)
    except Exception as exc:
        report['error']=str(exc)[:500]
        raise
    finally:
        # Never upload the large historical cache via the artifact symlink.
        if link.is_symlink():link.unlink()
        after={str(p.relative_to(ROOT)):hashlib.sha256(p.read_bytes()).hexdigest() for p in inputs}
        report['tracked_public_feeds_unchanged']=before==after
        if before!=after:report['status']='FAIL_PUBLIC_FEEDS_CHANGED'
        (out/'CANDIDATE_REPORT.json').write_text(json.dumps(report,indent=2)+'\n')
        print(json.dumps(report,indent=2))
        if before!=after:raise ValueError('DRY_RUN_CHANGED_PUBLIC_FEEDS')

if __name__=='__main__':main()
