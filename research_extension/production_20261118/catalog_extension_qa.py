"""Candidate-only parity and strict scheduled-game coverage. No publication."""
from __future__ import annotations

import datetime as dt
import math


UTC=dt.timezone.utc
MSK=dt.timezone(dt.timedelta(hours=3))

def clock(value):
    x=dt.datetime.fromisoformat(value.replace("Z","+00:00"))
    assert x.tzinfo is not None
    return x.astimezone(UTC)

def index(rows,ids):
    result={}
    for row in rows:
        if row["player_id"] not in ids:continue
        key=(row["player_id"],row["game_id"])
        assert key not in result,"DUPLICATE_BOUND_ROW"
        result[key]=row
    return result

def check_parity(baseline,candidate,legacy_ids,extension):
    """Compare both passes over the same frozen model, features and issue time."""
    assert baseline["issued_at_utc"]==candidate["issued_at_utc"]
    assert baseline["model_sha256"]==candidate["model_sha256"]
    a,b=index(baseline["rows"],legacy_ids),index(candidate["rows"],legacy_ids)
    assert a==b,"LEGACY_FORECAST_ROWS_CHANGED"
    new_ids={p["id"] for p in extension["players"]}
    reference={(r["nba_id"],r["game_id"]):r for r in baseline["rows"] if not r["player_id"] and r["nba_id"]}
    bound=index(candidate["rows"],new_ids)
    fields=("model_id","support","p_play","mean_if_play","expected_fp","conditional_intervals","unconditional_intervals",
            "effective_p_play","effective_expected_fp","official_status","game_utc","lock_utc")
    checked=0
    for row in bound.values():
        assert row["model_id"]!="legacy_seed_fallback","EXTENSION_LEGACY_FALLBACK"
        if row["model_id"] not in ("near_latest","long_latest"):continue
        old=reference.get((row["nba_id"],row["game_id"]))
        assert old is not None and all(old[k]==row[k] for k in fields),"EXTENSION_CHANGED_SCIENTIFIC_RESULT"
        checked+=1
    assert checked>0,"NO_MAPPED_MODEL_ROWS"
    return {"status":"PASS","identity_only":True,"same_input_and_issue":True,"legacy_catalog_ids":len(legacy_ids),
            "legacy_rows_identical":len(a),"new_catalog_ids":len(new_ids),"new_frozen_model_rows_parity":checked,
            "new_bound_rows":len(bound),"new_eligible":sum(r["eligible_for_decision"] for r in bound.values())}

def check_coverage(feed,games,extension):
    assert feed["status"]=="ready" and feed["source_quality"]["fresh"] is True
    tick=clock(feed["issued_at_utc"])
    lookup=index(feed["rows"],{p["id"] for p in extension["players"]})
    from collections import Counter
    clubs=Counter(t for g in games for t in (g["home"],g["away"]))
    complete_calendar=len(games)==1230 and len({g["id"] for g in games})==1230 and len(clubs)==30 and set(clubs.values())=={82}
    def window(start,end):
        result=[]
        for p in extension["players"]:
            future=[g for g in games if g["status"]!="final" and start<=clock(g["utc"])<end and p["team"] in (g["home"],g["away"])]
            covered=0;unknown=[]
            for g in future:
                r=lookup.get((p["id"],g["id"]))
                if r and r["eligible_for_decision"] is True and r["model_id"] in ("near_latest","long_latest") and r["nba_id"]==p["nba_id"] and r["team"]==p["team"] and clock(r["game_utc"])==clock(g["utc"]) and tick<clock(r["lock_utc"]) and all(isinstance(r[k],(float,int)) and math.isfinite(r[k]) for k in ("p_play","mean_if_play","expected_fp")):
                    covered+=1
                else:unknown.append(g["id"])
            result.append({"id":p["id"],"team":p["team"],"scheduled":len(future),"eligible":covered,"unknown_game_ids":unknown})
        return {"start_utc":start.isoformat(),"end_utc":end.isoformat(),"players":len(result),
                "players_with_games":sum(r["scheduled"]>0 for r in result),
                "players_complete_nonempty":sum(r["scheduled"]>0 and r["scheduled"]==r["eligible"] for r in result),
                "full_calendar_certified":complete_calendar,
                "scheduled_player_games":sum(r["scheduled"] for r in result),"eligible_player_games":sum(r["eligible"] for r in result),
                "rows":result}
    local=tick.astimezone(MSK)
    monday=(local-dt.timedelta(days=local.weekday())).replace(hour=15,minute=0,second=0,microsecond=0)
    if local<monday:monday-=dt.timedelta(days=7)
    end0=(monday+dt.timedelta(days=7)).astimezone(UTC)
    weeks=[window(tick,end0),window(end0,end0+dt.timedelta(days=7)),window(end0+dt.timedelta(days=7),end0+dt.timedelta(days=14))]
    return {"schema":"nba_catalog_extension_coverage_v1","issued_at_utc":feed["issued_at_utc"],"valid_until_utc":feed["valid_until_utc"],
            "rolling_days":{str(d):window(tick,tick+dt.timedelta(days=d)) for d in (7,14,21)},
            "fantasy_weeks_monday_15_msk":weeks,"fixed_three_weeks":window(tick,end0+dt.timedelta(days=14)),
            "full_calendar_certified":complete_calendar,"prices_included":False,"realized_gain_proven":False}
