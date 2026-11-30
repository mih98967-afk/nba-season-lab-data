"""One-off, read-only source incident audit. Never a production input or publisher."""
from __future__ import annotations

import argparse
from collections import Counter
import datetime as dt
from hashlib import sha256
from html.parser import HTMLParser
import json
import math
from pathlib import Path
import re
import sys
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "research_extension/production_20261118"))
sys.path.insert(0, str(ROOT / "research/match_context"))
from refresh_sources import archive_fixture_candidate, normalize, read_csv, fetch
from export_feed import effective_public_games, schedule_key, FINAL_STATES
from supplement_reconciliation import reconcile_official_box, reconcile_official_inactive, _minute_seconds
from src.espn_adapter import club, number
from src.official_nba_gameday_status_research import utc

DAY = "2026-11-29"
MAX_GAMES = 18
ARCHIVES = {
    "player_boxscores_2027.csv": "nba_stats_player_boxscores",
    "nba_schedule_2027.csv.gz": "nba_stats_schedules",
    "game_rosters_2027.csv": "nba_stats_game_rosters",
}
GAME_FIELDS = {"gameId", "gameTimeUTC", "gameStatus", "homeTeam", "awayTeam"}
SAFE = {"www.nba.com", "site.api.espn.com"}

def now():
    return dt.datetime.now(dt.timezone.utc).isoformat()

def capture(url, out, limit):
    host = urlsplit(url).hostname
    if host not in SAFE or urlsplit(url).scheme != "https":
        raise ValueError("unsupported public page")
    result = {"url": url, "started_at_utc": now()}
    try:
        with urlopen(Request(url, headers={"User-Agent": "NBA-Season-Lab/noncommercial-source-audit"}), timeout=20) as response:
            final = urlsplit(response.geturl())
            if final.scheme != "https" or final.hostname != host:
                raise ValueError("unexpected redirect host")
            raw = response.read(limit + 1)
        if len(raw) > limit:
            raise ValueError("size limit")
        result.update(status="retrieved", sha256=sha256(raw).hexdigest(), bytes=len(raw))
        # Public-only artifact; preserve exact source bytes, not headers/cookies.
        out.write_bytes(raw)
        return result, raw
    except HTTPError as exc:
        result.update(status="unavailable", http_status=exc.code)
    except Exception as exc:
        result.update(status="unavailable", reason=str(exc)[:200])
    finally:
        result["completed_at_utc"] = now()
    return result, None

class NextData(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=False)
        self.active = False
        self.blocks = []
    def handle_starttag(self, tag, attrs):
        if tag == "script" and dict(attrs).get("id") == "__NEXT_DATA__":
            self.active = True
            self.blocks.append("")
    def handle_endtag(self, tag):
        if tag == "script":
            self.active = False
    def handle_data(self, data):
        if self.active:
            self.blocks[-1] += data

def embedded_game(raw, gid):
    """Only exact published objects. No alias mapping, no manufactured fields."""
    parser = NextData()
    parser.feed(raw.decode("utf-8"))
    if len(parser.blocks) != 1:
        raise ValueError("no unique public NEXT_DATA object")
    root = json.loads(parser.blocks[0])
    stack = [root]
    candidates = {}
    layouts = []
    visited = 0
    while stack:
        obj = stack.pop()
        visited += 1
        if visited > 300_000:
            raise ValueError("embedded traversal limit")
        if isinstance(obj, dict):
            if str(obj.get("gameId")) == gid:
                layouts.append(sorted(obj))
                if GAME_FIELDS <= obj.keys():
                    digest = sha256(json.dumps(obj, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
                    candidates[digest] = obj
            stack.extend(v for v in obj.values() if isinstance(v, (dict, list)))
        elif isinstance(obj, list):
            stack.extend(v for v in obj if isinstance(v, (dict, list)))
    if len(candidates) != 1:
        raise ValueError("no unique full final object; same-id key layouts: " + str(layouts[:4])[:600])
    return {"game": next(iter(candidates.values()))}

def archive_game_report(game, row, box, roster):
    gid = row["game_id"]
    rec = {"nba_game_id": gid, "calendar_game_id": game["id"], "game_utc": game["utc"],
           "away": game["away"], "home": game["home"], "teams": {}}
    try:
        scores = {s: int(float(row[s + "_pts"])) for s in ("home", "away")}
        scored = scores["home"] != scores["away"] and all(v > 0 for v in scores.values())
    except (TypeError, ValueError, OverflowError):
        scores, scored = None, False
    rec["archive_scores"] = scores
    rec["scored_archive"] = scored
    matching = [x for x in box if x["game_id"] == gid]
    inactive = [x for x in roster if x["game_id"] == gid]
    rec["box_rows"], rec["inactive_rows"] = len(matching), len(inactive)
    coherent = scored and len({x["person_id"] for x in matching}) == len(matching)
    for side in ("home", "away"):
        team = game[side]
        stats = [x for x in matching if x["team_tricode"] == team and _minute_seconds(x.get("minutes")) > 0]
        pts = sum(float(x["points"]) for x in stats)
        minutes = sum(_minute_seconds(x["minutes"]) for x in stats)/60
        rec["teams"][side] = {"played_rows": len(stats), "points": pts, "minutes": minutes}
        coherent = coherent and len(stats) >= 5 and abs(pts - scores[side]) <= .01 and minutes >= 235
    rec["coherent_archive_score_box"] = bool(coherent)
    return rec

def espn_final(raw, game):
    payload = json.loads(raw)
    header = payload["header"]
    comp, = header["competitions"]
    if str(header.get("id")) != game["espn_id"] or str(comp.get("id")) != game["espn_id"]:
        raise ValueError("ESPN game ID mismatch")
    if utc(comp["date"]) != utc(game["utc"]):
        raise ValueError("ESPN UTC mismatch")
    state = comp["status"]["type"]
    if state.get("completed") is not True or state.get("state") != "post":
        raise ValueError("ESPN not final")
    scores = {}
    for c in comp["competitors"]:
        side = c["homeAway"]
        if side not in ("home", "away") or side in scores or club(c["team"]["abbreviation"]) != game[side]:
            raise ValueError("ESPN team identity conflict")
        scores[side] = number(c["score"])
    if set(scores) != {"home", "away"} or scores["home"] == scores["away"]:
        raise ValueError("ESPN final score missing")
    coverage = []
    for team in payload.get("boxscore", {}).get("players", []):
        for group in team.get("statistics", []):
            labels = group.get("labels") or group.get("names") or group.get("keys") or []
            minutes = []
            dnp = 0
            for row in group.get("athletes", []):
                if row.get("didNotPlay") is True:
                    dnp += 1
                elif "MIN" in labels and len(row.get("stats", [])) == len(labels):
                    minutes.append(str(row["stats"][labels.index("MIN")]))
            coverage.append({"team": club(team.get("team", {}).get("abbreviation")),
                             "labels": labels, "explicit_did_not_play_rows": dnp,
                             "played_minute_formats": dict(Counter("seconds" if ":" in x else "other" for x in minutes)),
                             "athletes": len(group.get("athletes", []))})
    return scores, coverage

def main():
    p = argparse.ArgumentParser()
    p.add_argument("--out", type=Path, required=True)
    a = p.parse_args()
    out = a.out
    out.mkdir(parents=True, exist_ok=False)
    report = {"schema": "p0-public-final-source-probe-v1", "started_at_utc": now(),
              "date_et": DAY, "research_only": True, "production_data_changed": False,
              "fitting_performed": False, "UNKNOWN_is_DNP": False, "sources": [],
              "archive_games": [], "candidate_games": [], "decision": "INCOMPLETE_EVIDENCE"}
    try:
        for name, tag in ARCHIVES.items():
            url = "https://github.com/sportsdataverse/sportsdataverse-data/releases/download/" + tag + "/" + name
            report["sources"].append(fetch(url, out / name))
        _, sc = read_csv(out / "nba_schedule_2027.csv.gz")
        _, box = read_csv(out / "player_boxscores_2027.csv")
        _, roster = read_csv(out / "game_rosters_2027.csv")
        live = json.loads((ROOT / "data/live.json").read_text())
        schedule = json.loads((ROOT / "data/schedule.json").read_text())
        games = sorted((g for g in effective_public_games(schedule, live)
                        if g.get("status") in FINAL_STATES and schedule_key(g)[0] == DAY),
                       key=lambda g: (g["utc"], g["id"]))
        if not 0 < len(games) <= MAX_GAMES:
            raise ValueError("episode scope")
        index = {r["game_id"]: r for r in sc}
        if len(index) != len(sc):
            raise ValueError("duplicate archive IDs")
        unresolved = []
        for g in games:
            match = archive_fixture_candidate(g, sc)
            rec = archive_game_report(g, index[match["id"]], box, roster)
            report["archive_games"].append(rec)
            if not rec["coherent_archive_score_box"]:
                unresolved.append((g, match))
        if not unresolved:
            report["decision"] = "ARCHIVE_SCORE_BOX_COMPLETE_NEEDS_NORMAL_INFERENCE"
            return
        # One bounded attempt per distinct public URL. Stop on the first
        # unsupported or incomplete official payload. Never retry the denied CDN.
        for g, match in unresolved:
            gid = match["id"]
            item = {"nba_game_id": gid, "calendar_game_id": g["id"], "candidate_validated": False}
            report["candidate_games"].append(item)
            e = g.get("espn_id", "")
            if not re.fullmatch(r"[0-9]+", e) or g["id"] != "espn_" + e:
                raise ValueError("ESPN ID invalid")
            es, eraw = capture("https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event=" + e,
                               out / (gid + "-espn.json"), 5_000_000)
            report["sources"].append(es)
            if eraw is None:
                item["reason"] = "independent ESPN final unavailable"
                break
            try:
                scores, coverage = espn_final(eraw, g)
                item.update(espn_final_scores=scores, espn_box_schema=coverage)
            except Exception as exc:
                item["reason"] = str(exc)[:750]
                break
            # Public game page, distinct from denied machine-data endpoint.
            # Its existence is not proof that it exposes sufficient data.
            if not all(re.fullmatch(r"[A-Z]{3}", g[s]) for s in ("home", "away")):
                raise ValueError("invalid club code")
            url = "https://www.nba.com/game/" + g["away"].lower() + "-vs-" + g["home"].lower() + "-" + gid + "/box-score"
            src, raw = capture(url, out / (gid + "-nba-public.html"), 8_000_000)
            report["sources"].append(src)
            if raw is None:
                item["reason"] = "official public page unavailable"
                break
            try:
                payload = embedded_game(raw, gid)
                br, ir, sr = normalize(payload, match, g)
                old = index[gid]
                for field in ("game_date", "home_team_id", "away_team_id",
                              "home_team_abbreviation", "away_team_abbreviation"):
                    if sr[field] != old[field]:
                        raise ValueError("archive identity conflict: " + field)
                for side in ("home", "away"):
                    if int(sr[side + "_pts"]) != scores[side]:
                        raise ValueError("independent final score conflict")
                    if old[side + "_pts"] not in ("", "0", "0.0") and float(old[side + "_pts"]) != scores[side]:
                        raise ValueError("archive final score conflict")
                new_box, bqa = reconcile_official_box(gid, box, br)
                new_inactive, iqa = reconcile_official_inactive(gid, box, roster, br, ir)
                (out / (gid + "-exact-game.json")).write_text(json.dumps(payload, ensure_ascii=False, indent=2))
                item.update(candidate_validated=True, official_rows=len(br), inactive_rows=len(ir),
                            box_reconciliation=bqa, inactive_reconciliation=iqa)
            except Exception as exc:
                item["reason"] = str(exc)[:750]
                break
        if len(report["candidate_games"]) == len(unresolved) and all(x["candidate_validated"] for x in report["candidate_games"]):
            report["decision"] = "EXACT_PUBLIC_PAGE_CANDIDATES_PASS_REQUIRES_HISTORICAL_PARITY_AND_FULL_QA"
        else:
            report["decision"] = "NO_COMPLETE_VERIFIED_RECOVERY_SOURCE"
    except Exception as exc:
        report["error"] = str(exc)[:750]
    finally:
        report["completed_at_utc"] = now()
        (out / "REPORT.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
        print(json.dumps(report, ensure_ascii=False, indent=2))
if __name__ == "__main__":
    main()
