"""Bounded paired re-capture of public final boxes; never accept a conflict."""
from pathlib import Path
import time

RETRY_DELAYS_SECONDS=(15,45)
RETRYABLE_CONFLICT='PAGE_INDEPENDENT_COUNTING_LINES_CONFLICT'

def capture_verified_pair(gid, direct, page_url, espn_url, fetcher, verify,
                          sources, attempts, retry_budget, sleeper=time.sleep):
    """Re-fetch both sources only on an exact counting-line conflict.

    The caller owns a shared two-retry budget for the entire daily run.
    Every capture uses distinct filenames and contributes to the availability
    bound. No schema/identity/HTTP/score error is retried or ignored.
    """
    direct=Path(direct)
    attempt=0
    while True:
        attempt+=1
        suffix='' if attempt==1 else '-retry'+str(attempt-1)
        page_path=direct/(gid+suffix+'-public.html')
        espn_path=direct/(gid+suffix+'-espn.json')
        record={'attempt':attempt,'page_file':page_path.name,'espn_file':espn_path.name}
        attempts.append(record)
        try:
            sources.append(fetcher(page_url,page_path,8_000_000))
            sources.append(fetcher(espn_url,espn_path,5_000_000))
            result=verify(page_path,espn_path)
        except Exception as exc:
            record.update(status='rejected',reason=str(exc)[:400])
            if not (isinstance(exc,ValueError) and str(exc)==RETRYABLE_CONFLICT and retry_budget):
                raise
            delay=retry_budget.pop(0)
            record['next_delay_seconds']=delay
            sleeper(delay)
        else:
            record['status']='verified'
            return result
