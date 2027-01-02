#!/usr/bin/env python3
"""Exercise the existing Hosting site with Chromium and an isolated fake guest.

This script neither contacts Firebase nor writes an owner account. Fixture mode uses synthetic data.
Replay mode uses one hash-pinned public Cup snapshot at its historical time.
Only actual mode uses current UTC and is eligible for release. The builder
re-checks freshness independently before packaging.
"""
from __future__ import annotations

import argparse
from collections import Counter
from datetime import datetime, timedelta, timezone
from functools import partial
import hashlib
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import re
from threading import Thread
import traceback
from urllib.parse import unquote, urlparse

UTC = timezone.utc
POSITIONS = ["PG", "SG", "SF", "PF", "C"]
DATA_NAMES = ["model_forecasts_v1.json", "matchup_difficulty_v1.json", "schedule.json", "live.json"]


def stamp(value):
    return value.astimezone(UTC).isoformat(timespec="seconds").replace("+00:00", "Z")


def parse_time(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


# Main publication ceb90a26eafb310b3d55d5f8db107594e007224d.
# The archived four-file replay must exercise the Cup branch even after December.
REPLAY_DIGESTS = {
    "model_forecasts_v1.json": "a06428cfd00655f03d0baa827f793d96f551ee818b4cf492e741153b2e9e7206",
    "matchup_difficulty_v1.json": "809774e0697a268ef43a52d3e381b890434996181a487b0dd06d3bc1fc0515d5",
    "schedule.json": "df426ac65582d8f1543ae4c221f5f2565870c0d70820a54711b2927e640bfde2",
    "live.json": "3524363632bca545c62e5c405fb2785d9e445f2a854066d58bca904220915173",
}


def check_snapshot_clock(data, tick):
    forecast, difficulty, schedule, live = (data[name] for name in DATA_NAMES)
    issued = parse_time(forecast["issued_at_utc"])
    assert parse_time(forecast["source_capture_completed_at_utc"]) <= issued <= tick, "FUTURE_FORECAST_OR_CAPTURE"
    assert tick < parse_time(forecast["valid_until_utc"]), "FORECAST_EXPIRED"
    for label, value, hours in (("LIVE", live["updated_at_utc"], 24),
                                ("SCHEDULE", schedule["updated_at_utc"], 72),
                                ("DIFFICULTY", difficulty["as_of_utc"], 72)):
        assert timedelta(0) <= tick - parse_time(value) <= timedelta(hours=hours), label + "_STALE_OR_FUTURE"


def browser_inputs(mode, data_root, base):
    if mode == "fixture":
        data, tick = make_fixture(base)
        payloads = {name: encoded(value) for name, value in data.items()}
        purpose = "Synthetic UI test only"
    else:
        payloads = {name: (data_root / name).read_bytes() for name in DATA_NAMES}
        data = {name: json.loads(value) for name, value in payloads.items()}
        if mode == "replay":
            assert {k: hashlib.sha256(v).hexdigest() for k, v in payloads.items()} == REPLAY_DIGESTS, "CUP_REPLAY_HASH_MISMATCH"
            tick = parse_time("2026-11-30T16:18:01Z")
            purpose = "Historical Cup publication, UI regression only"
        else:
            assert mode == "actual"
            tick = datetime.now(UTC)
            purpose = "UTC wall clock at QA start"
    check_snapshot_clock(data, tick)
    return data, payloads, tick, purpose


def encoded(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()


def make_fixture(base):
    """A deterministic test season: synthetic IDs, results and model values."""
    tick = datetime(2026, 11, 18, 12, tzinfo=UTC)
    issued = tick - timedelta(minutes=1)
    teams = sorted(item["team"] for item in base["teams"])
    ring = list(teams)
    games = []
    for round_number in range(80):
        at = datetime(2026, 10, 20, 23, tzinfo=UTC) + timedelta(days=round_number * 2)
        for index in range(15):
            home, away = ring[index], ring[-1 - index]
            if round_number % 2:
                home, away = away, home
            tip = at + timedelta(minutes=index * 5)
            games.append({"id": f"espn_{990000000 + len(games)}", "utc": stamp(tip),
                          "epoch": int(tip.timestamp() * 1000), "home": home, "away": away,
                          "status": "final" if tip < tick else "scheduled", "source": "SYNTHETIC UI FIXTURE"})
        ring = [ring[0], ring[-1], *ring[1:-1]]
    forecasts, actuals = [], []
    for index, player in enumerate(base["players"]):
        played = next(g for g in reversed(games) if g["status"] == "final" and player["team"] in (g["home"], g["away"]))
        actuals.append({"id": player["id"], "name": player["name"], "game_id": played["id"],
                        "team": player["team"], "utc": played["utc"], "minutes": 24,
                        "fp": 20, "source": "SYNTHETIC UI FIXTURE", "box": {"pts": 14, "reb": 4, "ast": 2}})
        for game in games:
            tip = parse_time(game["utc"])
            if not tick < tip < tick + timedelta(days=28) or player["team"] not in (game["home"], game["away"]):
                continue
            mu, probability = 18.0 + index % 12, 0.82 - 0.06 * (index % 5)
            horizon = (tip.date() - tick.date()).days
            forecasts.append({"player_id": player["id"], "nba_id": str(2000000 + index),
                              "game_id": game["id"], "nba_game_id": f"00226{int(game['id'].split('_')[1]) - 990000000:05d}",
                              "team": player["team"], "opponent": game["away"] if game["home"] == player["team"] else game["home"],
                              "home": game["home"] == player["team"], "game_utc": game["utc"],
                              "lock_utc": stamp(tip - timedelta(minutes=30)), "actual_horizon_days": horizon,
                              "model_id": "near_latest" if horizon < 2 else "long_latest", "support": "exact_lead",
                              "p_play": probability, "mean_if_play": mu, "expected_fp": probability * mu,
                              "conditional_intervals": {"50": [mu - 5, mu + 5], "80": [mu - 10, mu + 10], "95": [mu - 17, mu + 17]},
                              "unconditional_intervals": {"50": [0, mu + 4], "80": [0, mu + 10], "95": [-3, mu + 17]},
                              "interval_status": "historically_calibrated_exact_lead", "eligible_for_decision": True,
                              "official_status": None, "warnings": [],
                              "reasons": ["Синтетический тест интерфейса; это не прогноз для использования.",
                                          "Фиксированные тестовые минуты и вероятность."]})
    model = {"schema_version": 1, "kind": "nba_per_game_model_forecasts", "status": "ready",
             "issued_at_utc": stamp(issued), "source_capture_completed_at_utc": stamp(issued - timedelta(minutes=1)),
             "valid_until_utc": stamp(issued + timedelta(hours=24)), "asof_date_et": "2026-11-18",
             "model_manifest_sha256": "a" * 64, "source_manifest_sha256": "b" * 64,
             "core_source_capture_completed_at_utc": stamp(issued - timedelta(minutes=1)), "source_quality": {"fresh": True},
             "model_policy": {"site_default": True, "purpose": "SYNTHETIC UI FIXTURE ONLY"}, "rows": forecasts, "windows": []}
    opponents = {}
    for index, team in enumerate(teams):
        opponents[team] = {}
        general = (index - 14.5) / 10
        for position_index, position in enumerate(["ALL", *POSITIONS]):
            extra = 0 if position == "ALL" else ((index + position_index) % 7 - 3) / 10
            total = general + extra
            opponents[team][position] = {"general_delta_fp": general, "position_extra_fp": extra,
                                        "total_delta_fp": total, "effect_interval95": [total - 0.7, total + 0.7],
                                        "weighted_player_games": 120, "effective_games": 83,
                                        "n_games": 140, "n_players": 50, "current_season_n_games": 13,
                                        "latest_game_date": "2026-11-17", "status": "descriptive_research",
                                        "predictive_validated": False}
    difficulty = {"schema": "nba_matchup_difficulty_v1", "as_of_utc": stamp(issued),
                  "latest_outcome_date": "2026-11-17", "production_forecasts_adjusted": False,
                  "opponents": opponents, "purpose": "SYNTHETIC UI FIXTURE ONLY"}
    schedule = {"schema_version": 1, "status": "verified_public_calendar_with_known_gaps", "updated_at_utc": stamp(issued),
                "fantasy_timezone": "Europe/Moscow", "completeness": {"teams": 30, "team_games_min": 80, "unassigned_or_unavailable_games": 0},
                "games": games, "purpose": "SYNTHETIC UI FIXTURE ONLY"}
    live = {"schema_version": 4, "mode": "live_sync", "updated_at_utc": stamp(issued),
            "scoreboard_checked_at_utc": stamp(issued), "games": [g for g in games if g["status"] == "final"],
            "schedule": [], "rows": actuals, "injuries": [], "unmatched": [], "warnings": ["SYNTHETIC UI FIXTURE ONLY"]}
    return dict(zip(DATA_NAMES, [model, difficulty, schedule, live])), tick


def guest_state(base, feed, tick):
    first_games = {}
    for row in sorted(feed["rows"], key=lambda item: item["game_utc"]):
        if tick < parse_time(row["game_utc"]) < tick + timedelta(days=14):
            first_games.setdefault(row["player_id"], row)
    candidates = {cid for cid, row in first_games.items() if row.get("eligible_for_decision")
                  and row.get("conditional_intervals") and row.get("model_id") in ("near_latest", "long_latest")}
    roster, clubs = [], Counter()
    for position in POSITIONS:
        choices = sorted((p for p in base["players"] if p["pos"] == position and p["id"] in candidates),
                         key=lambda p: (abs(p["start_price"] - 1500), p["id"]))
        for player in choices:
            if clubs[player["team"]] >= 2:
                continue
            roster.append(player["id"]); clubs[player["team"]] += 1
            if len(roster) == 2 * (POSITIONS.index(position) + 1):
                break
    assert len(roster) == 10, "Snapshot cannot form the synthetic 10-player QA roster"
    return {"v": 5, "initialRoster": roster, "roster": roster, "initialEpoch": 1792522800000,
            "cash": 1000, "executed": [], "prices": {}, "teamOverrides": {}, "medical": {}, "draft": [],
            "riskMode": "baseline", "modelMode": "current", "lastUpdate": None}


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--site-dir", type=Path, required=True)
    parser.add_argument("--data-root", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--mode", choices=["fixture", "replay", "actual"], required=True)
    parser.add_argument("--browser-executable", type=Path, help="Optional normally installed Chromium; no security flags are changed")
    args = parser.parse_args()
    site, data_root, output = args.site_dir.resolve(), args.data_root.resolve(), args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    report = {"schema": "nba_hosting_browser_qa_v1", "status": "FAIL", "mode": args.mode, "owner_profile": "synthetic local guest only",
              "external_network_allowed": False, "firebase_enabled": False, "screenshots": [], "checks": []}
    server = browser = page = playwright = None
    blocked_writes, blocked_external, reads, errors = [], [], [], []
    try:
        base = json.loads((site / "data/base.json").read_text())
        extension_path=Path(__file__).resolve().parents[1]/"research_extension/production_20261118/CATALOG_EXTENSION_V1.json"
        extension_raw=extension_path.read_bytes()
        extension=json.loads(extension_raw)
        additions=extension["players"]
        expected_ids={p["id"] for p in base["players"]}|{p["id"] for p in additions}
        assert len(expected_ids)==len(base["players"])+len(additions)
        data, payloads, tick, purpose = browser_inputs(args.mode, data_root, base)
        forecast, difficulty, schedule, live = (data[name] for name in DATA_NAMES)
        assert forecast["schema_version"] == 1 and forecast["kind"] == "nba_per_game_model_forecasts"
        assert forecast["status"] == "ready" and forecast["model_policy"]["site_default"] is True
        assert difficulty["schema"] == "nba_matchup_difficulty_v1" and len(difficulty["opponents"]) == 30
        assert difficulty["production_forecasts_adjusted"] is False
        assert all(set(["ALL", *POSITIONS]) <= set(row) for row in difficulty["opponents"].values())
        assert schedule["schema_version"] == 1 and 1100 <= len(schedule["games"]) <= 1230
        assert live["schema_version"] == 4 and live["mode"] == "live_sync"
        state = guest_state(base, forecast, tick)
        report.update({"clock_utc": stamp(tick), "clock_purpose": purpose,
                       "data_sha256": {k: hashlib.sha256(v).hexdigest() for k, v in payloads.items()},
                       "source_sha256": {name: hashlib.sha256((site / name).read_bytes()).hexdigest() for name in ["index.html", "styles.css", "app.js", "forecast_runtime.js", "schedule_difficulty.js", "forecast_styles.css", "sports_reference.js", "multi_planner.js"]},
                       "forecast_rows": len(forecast["rows"]), "schedule_games": len(schedule["games"]),
                       "position_ratings": sum(len(row) for row in difficulty["opponents"].values()),
                       "desktop": [1440, 1040], "mobile": [390, 844]})
        script = (site / "app.js").read_text()
        storage_key = re.search(r"const KEY='([^']+)'", script)
        assert storage_key, "Established guest storage key not found"
        server = ThreadingHTTPServer(("127.0.0.1", 0), partial(QuietHandler, directory=str(site)))
        Thread(target=server.serve_forever, daemon=True).start()

        from playwright.sync_api import sync_playwright
        playwright = sync_playwright().start()
        if playwright:
            browser = playwright.chromium.launch(headless=True, **({"executable_path": str(args.browser_executable)} if args.browser_executable else {}))
            context = browser.new_context(viewport={"width": 1440, "height": 1040}, device_scale_factor=1,
                                          timezone_id="Europe/Moscow", locale="ru-RU", service_workers="block")
            page = context.new_page()
            page.clock.set_fixed_time(tick)
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.on("dialog", lambda dialog: dialog.dismiss())

            def route_request(route):
                request, parsed = route.request, urlparse(route.request.url)
                if request.method != "GET":
                    blocked_writes.append({"method": request.method, "url": request.url}); route.abort(); return
                local = parsed.hostname in ("127.0.0.1", "localhost")
                if local and parsed.path == "/firebase-config.js":
                    route.fulfill(status=200, body="window.FIREBASE_CONFIG={}; /* isolated UI QA */", content_type="text/javascript"); return
                relative = None
                if local and parsed.path.startswith("/data/"):
                    relative = unquote(parsed.path[len("/data/"):])
                elif parsed.hostname == "raw.githubusercontent.com" and parsed.path.startswith("/mih98967-afk/nba-season-lab-data/main/data/"):
                    relative = unquote(parsed.path.split("/main/data/", 1)[1])
                if relative is not None:
                    path = (data_root / relative).resolve()
                    assert path.is_relative_to(data_root), "Unsafe data request"
                    reads.append(relative)
                    body = payloads.get(relative)
                    if body is None and args.mode == "actual" and path.is_file():
                        body = path.read_bytes()
                    if body is None and local and (site / "data" / relative).is_file():
                        body = (site / "data" / relative).read_bytes()
                    route.fulfill(status=200 if body is not None else 404, body=body or b"{}", content_type="application/json",
                                  headers={"Access-Control-Allow-Origin": "*"}); return
                if local:
                    route.continue_(); return
                blocked_external.append(request.url); route.abort()

            context.route("**/*", route_request)
            context.add_init_script("localStorage.setItem(" + json.dumps(storage_key.group(1)) + "," + json.dumps(json.dumps(state)) + ");")

            def shot(name):
                page.screenshot(path=str(output / name), full_page=True)
                report["screenshots"].append(name)

            def check_page(label):
                assert "NaN" not in page.locator("body").inner_text(), label + ": rendered NaN"
                dimensions = page.evaluate("({viewport:innerWidth,document:document.documentElement.scrollWidth})")
                assert dimensions["document"] <= dimensions["viewport"] + 2, (label, dimensions)
                report["checks"].append(label)

            page.goto(f"http://127.0.0.1:{server.server_port}/", wait_until="networkidle", timeout=60000)
            page.wait_for_function("window.PythosNBA && window.PythosNBA.modelForecasts() && window.PythosNBA.matchupDifficulty()", timeout=30000)
            actual_players=page.evaluate("window.PythosNBA.base.players.map(p=>({id:p.id,nba_id:p.nba_id,catalog_extension:!!p.catalog_extension,start_price:p.start_price,legacy_seed_use_allowed:p.legacy_seed_use_allowed}))")
            assert {p["id"] for p in actual_players}==expected_ids and len(actual_players)==len(expected_ids)
            extra={p["id"]:p for p in actual_players if p["catalog_extension"]}
            assert set(extra)=={p["id"] for p in additions}
            assert all(extra[p["id"]]["nba_id"]==p["nba_id"] and extra[p["id"]]["start_price"] is None and extra[p["id"]]["legacy_seed_use_allowed"] is False for p in additions)
            assert page.evaluate("(ids)=>ids.every(id=>Number.isNaN(window.PythosNBA.sportsPriceInfo(id).value))",list(extra))
            report["checks"].append("identity-only catalog additions, no invented price or seed")
            assert page.locator(".model-mode-bar").count() == 1
            assert "Новая модель FP и участия" in page.locator(".model-mode-bar").inner_text()
            check_page("desktop new-model default"); shot("01_today_desktop.png")
            # Real Today controls with an isolated synthetic guest. Assert no profile mutation.
            page.set_viewport_size({"width": 1366, "height": 768})
            courts = page.locator(".today-courts-v4")
            assert courts.locator(".today-surface-v4").count() == 2
            assert courts.locator(".today-player-v4").count() == 10
            assert courts.locator(".today-fp-week").count() == 30
            assert courts.locator(".today-fp-slot").count() > 0
            before_today = page.evaluate("window.PythosNBA.getState()")
            page.locator('[data-action="today-fp-week"]').click()
            assert courts.locator(".today-fp-week.today-fp-summary:not(.today-fp-labels)").count() == 30
            shot("today_v4_week_1366.png")
            page.locator('[data-action="today-fp-games"]').click()
            assert courts.locator(".today-fp-week:not(.today-fp-summary)").count() == 30
            assert page.evaluate("window.PythosNBA.getState()") == before_today
            check_page("Today V4 1366px two courts and FP modes")
            shot("today_v4_games_1366.png")

            for width, height in [(390, 844), (320, 700)]:
                page.set_viewport_size({"width": width, "height": height})
                check_page(f"Today default {width}px")
                shot(f"today_{width}.png")
            page.set_viewport_size({"width": 1440, "height": 1040})
            cup_start = datetime(2026, 12, 4, tzinfo=UTC)
            cup_end = datetime(2026, 12, 11, 12, tzinfo=UTC)
            unassigned = schedule.get("completeness", {}).get("unassigned_or_unavailable_games", 0)
            quarter = {("ATL","PHI","2026-12-04"),("DAL","SAS","2026-12-04"),
                       ("DET","BOS","2026-12-05"),("POR","MEM","2026-12-05")}
            qteams = {t for h,a,d in quarter for t in (h,a)}
            season_counts = Counter(t for g in schedule["games"] for t in (g["home"],g["away"]))
            cup_rows = [g for g in schedule["games"] if "2026-12-04" <= g.get("et_date","") <= "2026-12-10"]
            cup_counts = Counter(t for g in cup_rows for t in (g["home"],g["away"]))
            short_teams = {t for t,n in season_counts.items() if n == 81}
            certified = (1 <= unassigned <= 4 and len(schedule["games"]) == 1230-unassigned and
                         len(season_counts)==30 and len(short_teams)==2*unassigned and short_teams <= qteams and
                         all(n in (81,82) and n-cup_counts[t]==80 for t,n in season_counts.items()) and
                         {(g["home"],g["away"],g["et_date"]) for g in cup_rows if g["et_date"] <= "2026-12-05"} == quarter)
            if certified:
                cup_start = datetime(2026,12,7,5,tzinfo=UTC)
            def crosses_gap(days):
                return unassigned > 0 and tick < cup_end and tick + timedelta(days=days) > cup_start
            expected_short = next((d for d in (3, 2, 1) if not crosses_gap(d)), None) if crosses_gap(7) else None
            if expected_short:
                short_today = page.locator(".short-window-summary")
                assert short_today.count() == 1, "A fully known shorter interval must be offered"
                assert f"{expected_short*24} ч" in short_today.inner_text()
                count_text = short_today.locator("[data-short-games]").inner_text()
                fp_text = short_today.locator("[data-short-fp]").inner_text()
                short_today.locator('[data-action="verified-short-window"]').click()
                assert int(page.locator("#market-days").input_value()) == expected_short
                rows = page.locator(".market-item")
                assert rows.count() == 10, "Short roster comparison must include all ten"
                counts = [r.locator(".market-stat").nth(1).locator("b").inner_text() for r in rows.all()]
                scores = [r.locator(".market-projected b").inner_text() for r in rows.all()]
                assert all(c.isdigit() for c in counts)
                assert int(count_text) == sum(map(int, counts))
                if all(v != "н/д" for v in scores):
                    parse_fp = lambda v: float(re.sub(r"[^0-9,.-]", "", v).replace(",", "."))
                    assert fp_text != "н/д" and abs(parse_fp(fp_text) - sum(map(parse_fp, scores))) <= .56
                else:
                    assert fp_text == "н/д", "Do not total a partial short forecast"
                check_page("short Today roster and market agree"); shot("12_short_market_from_today.png")
                page.locator('#navigation [data-tab="today"]').click()
                report["checks"].append("mandatory Cup gap fallback and 10-player Today/market count and FP parity")
            if certified and not crosses_gap(7):
                week_card = page.locator('[data-today-forecast-days="7"]')
                assert week_card.get_attribute("data-partial-calendar") == "false"
                assert week_card.locator("[data-today-fp]").inner_text() != "н/д", "Complete 7-day schedule was suppressed"
                long_card = page.locator('[data-today-forecast-days="21"]')
                roster_teams = {p["team"] for p in base["players"] if p["id"] in state["roster"]}
                assert long_card.get_attribute("data-partial-calendar") == str(bool(roster_teams & short_teams and crosses_gap(21))).lower()
                week_fp_text = week_card.locator("[data-today-fp]").inner_text()
                week_count_text = week_card.locator("[data-today-games]").inner_text()
                page.locator('#navigation [data-tab="overview"]').click()
                assert page.locator('.court-player[data-player]').count()==10
                assert all(v!="н/д" for v in page.locator(".court-player-pred").evaluate_all("(els)=>els.map(e=>e.dataset.rosterForecastFp)"))
                check_page("certified seven-day roster forecasts"); shot("16_cup_roster_7d.png")
                page.locator('[data-roster-forecast-days="21"]').click()
                check_page("21-day roster explicit incomplete marker"); shot("17_cup_roster_21d.png")
                page.locator('[data-roster-forecast-days="7"]').click()
                page.locator('#navigation [data-tab="players"]').click()
                page.locator('[data-market-view="mine"]').click()
                page.select_option("#market-period","days")
                page.locator("#market-days").fill("7")
                page.locator("#market-days").press("Tab")
                counts=[r.locator(".market-stat").nth(1).locator("b").inner_text() for r in page.locator(".market-item").all()]
                scores=page.locator(".market-projected b").all_text_contents()
                assert len(counts)==10 and all(c.isdigit() for c in counts)
                assert int(week_count_text.split()[0])==sum(map(int,counts))
                parse_fp=lambda v:float(re.sub(r"[^0-9,.-]","",v).replace(",","."))
                assert all(v!="н/д" for v in scores) and abs(parse_fp(week_fp_text)-sum(map(parse_fp,scores))) <= .56
                report["checks"].append("certified 7-day window: Today, court and market numeric parity; 21-day partial marker")
                page.locator('#navigation [data-tab="today"]').click()
            # Adaptive mode: mandatory full synthetic test; actual public snapshot
            # may legitimately lack full KEEP coverage.
            if args.mode in ("fixture", "actual") and not crosses_gap(21):
                before_adaptive = page.evaluate("JSON.stringify(window.PythosNBA.getState())")
                page.locator('#navigation [data-tab="planner"]').click()
                page.select_option("#multi-days", "0")
                button = page.locator('[data-action="calculate-multi"]')
                if args.mode == "fixture":
                    assert button.is_enabled(), "Complete synthetic KEEP should permit adaptive planning"
                if not button.is_enabled():
                    assert "Рекомендации пока недоступны" in page.locator("#multi-panel").inner_text()
                    report["checks"].append("adaptive actual: guarded unavailable baseline")
                else:
                    assert "Доступный горизонт до" in page.locator("#multi-panel").inner_text()
                    page.locator('[data-action="multi-options-toggle"]').click()
                    page.select_option("#multi-moves", "1")
                    button.click(timeout=60000)
                    assert page.locator(".multi-results").count() == 1
                    page.locator(".planner-explain > summary").click()
                    assert "Прогноз KEEP всей команды" in page.locator("#multi-panel").inner_text()
                    assert "KEEP · не менять" in page.locator(".multi-results").inner_text()
                    assert page.evaluate("JSON.stringify(window.PythosNBA.getState())") == before_adaptive
                    assert page.locator("#multi-panel [data-journal-freeze]").count() > 0
                    assert all(not b.is_enabled() for b in page.locator("#multi-panel [data-journal-freeze]").all())
                    check_page(f"adaptive {args.mode} three-week planner")
                    shot(f"adaptive_{args.mode}.png")
                    report["checks"].append(f"adaptive {args.mode} KEEP and bounded comparison, no state mutation, legacy journal gated")
                page.locator('#navigation [data-tab="today"]').click()
            # PR206: exercise the real optimizer UI on certified actual Cup data.
            # A known short window must not be blocked by the league-wide gap.
            preview_available = certified and tick < cup_start - timedelta(hours=1) and crosses_gap(14)
            if args.mode == "replay":
                assert preview_available, "Pinned replay must exercise both Cup previews"
            if preview_available:
                page.locator('#navigation [data-tab="planner"]').click()
                page.select_option("#multi-days", "14")
                before_preview = page.evaluate("JSON.stringify(window.PythosNBA.getState())")
                journal_before = page.evaluate("localStorage.getItem('nba-season-lab-local-decision-journal-v1')")
                assert page.locator('[data-action="calculate-multi"]').count() == 0, "Do not show the duplicate unavailable full-period action"
                assert "Полный расчёт недоступен" in page.locator("#multi-panel").inner_text()
                assert page.locator('[data-action="cup-preview-safe"]').is_enabled()
                assert page.locator('[data-action="cup-preview-assigned"]').is_enabled()
                page.locator('[data-action="multi-options-toggle"]').click()
                page.select_option("#multi-moves", "1")
                page.locator('[data-action="cup-preview-safe"]').click(timeout=60000)
                result = page.locator('[data-cup-preview-result="safe"]')
                assert result.is_visible(), "Known Cup planning window was not calculated"
                assert result.locator('[data-cup-route="keep"]').count() == 1
                assert "Оставить состав" in result.inner_text()
                assert result.locator(".cup-preview-method").get_attribute("open") is None
                assert result.locator(".cup-keep").count() == 1
                assert page.locator('[data-action="cup-preview-safe"]').get_attribute("aria-pressed") == "true"
                check_page("certified short planning preview"); shot("18_cup_safe_preview.png")
                page.locator('[data-action="cup-preview-assigned"]').click(timeout=60000)
                partial_preview = page.locator('[data-cup-preview-result="assigned"]')
                assert partial_preview.is_visible()
                assert "не итог периода и не нижняя граница" in partial_preview.inner_text()
                assert partial_preview.locator('[data-cup-route="keep"]').count() == 1
                assert page.locator('[data-action="cup-preview-assigned"]').get_attribute("aria-pressed") == "true"
                assert partial_preview.locator(".cup-preview-method").get_attribute("open") is None
                partial_preview.locator(".cup-preview-method summary").click()
                assert partial_preview.locator(".cup-preview-method").get_attribute("open") is not None
                partial_preview.locator(".cup-preview-method summary").click()
                assert not partial_preview.locator('[data-multi-apply], [data-journal-freeze]').count()
                assert page.evaluate("JSON.stringify(window.PythosNBA.getState())") == before_preview
                assert page.evaluate("localStorage.getItem('nba-season-lab-local-decision-journal-v1')") == journal_before
                page.set_viewport_size({"width":320,"height":700})
                check_page("320px assigned preview"); shot("19_cup_assigned_preview_320.png")
                page.set_viewport_size({"width":1440,"height":1040})
                page.locator('#navigation [data-tab="today"]').click()
                report["checks"].append("Cup safe/assigned planner click, KEEP, partial label, no state/journal writes")
            journal = page.locator(".today-research-toggle")
            assert journal.count() == 1 and journal.get_attribute("open") is None
            journal.locator("summary").click()
            assert journal.get_attribute("open") is not None
            assert journal.locator(".today-evidence").count() == 1
            journal.locator("summary").click()
            report["checks"].append("optional decision evidence hidden by default, accessible on demand")
            page.locator('[data-model-choice="legacy"]').click()
            assert page.evaluate("window.PythosNBA.getState().modelMode") == "legacy"
            page.locator('[data-model-choice="research"]').click()
            assert page.evaluate("window.PythosNBA.getState().modelMode") == "research"
            report["checks"].append("actual old/new model button clicks")

            page.locator('#navigation [data-tab="calendar"]').click()
            page.locator('[data-calendar-quick="difficulty"]').click()
            page.wait_for_selector("#difficulty-position")
            assert page.locator(".difficulty-table tbody tr").count() == 10
            assert page.locator("#difficulty-position").input_value() == "ALL"
            page.locator('[data-action="difficulty-toggle-more"]').click()
            assert page.locator(".difficulty-table tbody tr").count() == 30
            page.locator('[data-action="difficulty-toggle-more"]').click()
            assert page.locator(".difficulty-table tbody tr").count() == 10
            report["checks"].append("10 compact difficulty cards, expand to all 30 and collapse")
            check_page("desktop general difficulty"); shot("02_difficulty_all_desktop.png")
            for position in POSITIONS:
                page.select_option("#difficulty-position", position)
                assert page.locator("#difficulty-position").input_value() == position
                assert page.locator(".difficulty-table tbody tr").count() == 10
            page.select_option("#difficulty-position", "PG")
            for days in [7, 14, 21, 28]:
                page.locator(f'[data-difficulty-days="{days}"]').click()
                assert page.locator(f'[data-difficulty-days="{days}"]').get_attribute("aria-pressed") == "true"
            assert page.locator("#difficulty-position").input_value() == "PG"
            shot("03_difficulty_pg_28_desktop.png")
            reveal = page.locator(".difficulty-fixtures-more").first
            assert reveal.count() > 0, "Long difficulty windows must disclose extra fixtures"
            reveal.locator("summary").click()
            assert reveal.get_attribute("open") is not None
            assert reveal.locator(".difficulty-fixture").count() > 0
            reveal.locator("summary").click()
            report["checks"].append("four fixtures by default; extra matches disclose and collapse")
            page.select_option("#difficulty-sort", "hardest")
            values = page.locator(".difficulty-table tbody td:nth-child(3) strong").all_text_contents()
            scores = [float(value.replace("\u00a0", "").replace(",", ".")) for value in values if value != "—"]
            assert scores == sorted(scores), "Hardest-first sort is not applied"
            page.check("#difficulty-owned")
            count = page.evaluate("new Set(window.PythosNBA.getState().roster.map(id => window.PythosNBA.base.players.find(p => p.id === id)?.team)).size")
            assert page.locator(".difficulty-table tbody tr").count() == count
            page.uncheck("#difficulty-owned")
            report["checks"].append("all five positions, all four horizons, hardest sort, owned-club filter")

            page.locator('#navigation [data-tab="players"]').click()
            page.locator('[data-market-view="mine"]').click()
            page.select_option("#market-period", "days")
            page.locator("#market-days").fill("5")
            page.locator("#market-days").press("Tab")
            page.locator(".market-item [data-compare]").nth(0).click()
            page.locator(".market-item [data-compare]").nth(1).click()
            page.locator('[data-action="compare"]').click()
            assert "5 дн." in page.locator("[data-compare-period]").inner_text()
            assert page.locator("[data-compare-player]").count() == 2
            assert page.locator("[data-compare-week]").count() == 6
            assert page.locator("[data-compare-coverage]").count() == 2
            check_page("desktop same custom comparison period"); shot("08_compare_desktop.png")
            page.set_viewport_size({"width": 320, "height": 700})
            check_page("320px comparison")
            assert page.locator(".modalpanel").evaluate("(e) => e.scrollWidth <= e.clientWidth + 2")
            shot("09_compare_320.png")
            short_button = page.locator('.modalpanel [data-action="verified-short-window"]')
            if expected_short and crosses_gap(5):
                assert short_button.count() == 1, 'Known short interval action must not disappear'
            if short_button.count():
                short_button.click()
                days = int(page.locator("#market-days").input_value())
                assert 1 <= days <= 3
                assert f"{days} дн." in page.locator("[data-compare-period]").inner_text()
                def check_comparison_values():
                    cards = page.locator("[data-compare-player]")
                    count = cards.count()
                    assert 2 <= count <= 4
                    numeric = 0
                    for i in range(count):
                        card = cards.nth(i)
                        pid = card.get_attribute("data-compare-player")
                        row = page.locator(".market-item").filter(has=page.locator(f'[data-player="{pid}"]'))
                        assert row.count() == 1
                        assert card.locator("[data-compare-games]").inner_text() == row.locator(".market-stat").nth(1).locator("b").inner_text()
                        assert card.locator("[data-compare-fp]").inner_text() == row.locator(".market-projected b").inner_text()
                        if card.locator("[data-compare-fp]").inner_text() != "н/д":
                            numeric += 1
                    assert numeric > 0, "Known short window should have a numeric comparison"
                check_comparison_values()
                check_page("short comparison 320px"); shot("10_compare_short_320.png")
                page.locator('[data-action="close-modal"]').click()
                page.set_viewport_size({"width": 1440, "height": 1040})
                page.locator('.market-item [data-compare]').filter(has_text="+").nth(0).click()
                page.locator('.market-item [data-compare]').filter(has_text="+").nth(0).click()
                page.locator('[data-action="compare"]').click()
                assert page.locator("[data-compare-player]").count() == 4
                check_comparison_values()
                check_page("four players short comparison"); shot("11_compare_short_desktop.png")
                report["checks"].append("explicit 1-3 day calendar window; list/modal numeric parity at 2 and 4 players")
            page.locator('[data-action="close-modal"]').click()
            page.set_viewport_size({"width": 1440, "height": 1040})
            page.select_option("#market-period", "preset")
            first = page.locator(".market-item [data-player]").first
            target_id = first.get_attribute("data-player")
            first.click()
            page.wait_for_selector(".player-model-panel .model-game-values")
            assert page.locator(".player-v629-stats > div").count() == 4
            assert page.locator(".player-next-fixture").count() == 1
            assert "Блокировка" in page.locator(".player-next-fixture").inner_text()
            model_card = page.locator(".player-model-panel .model-game").filter(has=page.locator(".model-game-values")).first
            assert model_card.locator(".model-game-values > div").count() == 3
            displayed = model_card.locator(".model-game-values b").all_text_contents()
            numbers = [float(re.sub(r"[%\s\u00a0\u202f]", "", value).replace(",", ".")) for value in displayed]
            assert abs(numbers[1] * numbers[2] / 100 - numbers[0]) <= max(0.25, abs(numbers[1]) * 0.005 + 0.1), "Displayed unconditional FP is inconsistent with conditional FP and P(play)"
            model_card.locator(".model-ranges summary").click()
            assert model_card.locator(".model-ranges tbody tr").count() == 3
            assert [row.split("%")[0] for row in model_card.locator(".model-ranges tbody tr").all_text_contents()] == ["50", "80", "95"]
            check_page("desktop three quantities and 50/80/95 ranges"); shot("04_player_ranges_desktop.png")
            dist = page.locator(".fp-distribution")
            assert not dist.locator(".fp-dist-body").is_visible(), "Distribution must not clutter initial player view"
            dist.locator("summary").click()
            assert dist.locator(".fp-dist-unconditional-50").is_visible()
            assert not dist.locator(".fp-dist-conditional-80").is_visible()
            dist.locator('input[value="80"]').check()
            assert dist.locator(".fp-dist-unconditional-80").is_visible()
            dist.locator('input[value="conditional"]').check()
            assert dist.locator(".fp-dist-conditional-80").is_visible()
            assert not dist.locator(".fp-dist-unconditional-80").is_visible()
            check_page("desktop distribution toggle"); shot("04b_player_distribution_desktop.png")
            page.locator('[data-action="close-modal"]').click()

            page.set_viewport_size({"width": 390, "height": 844})
            page.locator('#navigation [data-tab="calendar"]').click()
            page.locator('[data-calendar-quick="difficulty"]').click()
            check_page("mobile difficulty without document overflow"); shot("05_difficulty_mobile.png")
            page.locator('#navigation [data-tab="players"]').click()
            page.locator('[data-market-view="mine"]').click()
            page.locator(f'.market-item [data-player="{target_id}"]').click()
            page.locator(".model-ranges summary").first.click()
            check_page("mobile player ranges without document overflow"); shot("06_player_ranges_mobile.png")
            page.locator(".fp-distribution summary").click()
            check_page("mobile player distribution without document overflow"); shot("06b_player_distribution_mobile.png")
            page.locator('[data-action="close-modal"]').click()
            assert page.locator("#modal-root").count() == 0
            for width, height in ((1280, 800), (768, 1024), (320, 700)):
                page.set_viewport_size({"width": width, "height": height})
                page.locator('#navigation [data-tab="calendar"]').click()
                page.locator('[data-calendar-quick="difficulty"]').click()
                check_page(f"difficulty viewport {width}")
                if width == 320:
                    shot("07_difficulty_320.png")
                page.locator('[data-calendar-quick="full"]').click()
                check_page(f"full calendar viewport {width}")
                for tab in ("today", "planner", "overview", "players"):
                    page.locator(f'#navigation [data-tab="{tab}"]').click()
                    check_page(f"{tab} viewport {width}")
            page.locator('[data-market-view="mine"]').click()
            page.locator(f'.market-item [data-player="{target_id}"]').click()
            check_page("320px modal overlay")
            modal = page.locator(".modalpanel")
            assert modal.evaluate("(e) => e.scrollWidth <= e.clientWidth + 2"), "Modal content overflows horizontally"
            page.locator('[data-action="close-modal"]').click()
            report["checks"].append("five widths, all main sections, modal scroll and no document overflow")
            final_state = page.evaluate("window.PythosNBA.getState()")
            for key in ["roster", "initialRoster", "cash", "executed", "medical", "prices", "teamOverrides"]:
                assert final_state[key] == state[key], "UI changed synthetic owner data: " + key
            # Quality is a separate read-only screen, independent of current profile/forecast freshness.
            page.set_viewport_size({"width":1440,"height":1040})
            before_quality=page.evaluate("JSON.stringify(window.PythosNBA.getState())")
            page.locator("#more-menu summary").click()
            page.locator('#more-menu [data-tabto="data"]').click()
            assert page.locator(".quality-page").count()==0
            page.locator('[data-action="data-quality-open"]').click()
            assert page.locator(".quality-page").is_visible()
            assert page.locator(".quality-band-row").count()==4
            assert "Не внедрены" in page.locator(".quality-research").inner_text()
            assert "Пока не доказана" in page.locator(".quality-decision").inner_text()
            check_page("model quality desktop"); shot("16_model_quality_desktop.png")
            page.set_viewport_size({"width":320,"height":700})
            page.locator(".quality-method summary").click()
            check_page("model quality 320px"); shot("17_model_quality_320.png")
            page.locator('[data-action="data-quality-back"]').click()
            assert page.locator(".quality-page").count()==0
            assert page.evaluate("JSON.stringify(window.PythosNBA.getState())")==before_quality
            report["checks"].append("model quality dated separate screen; calibration, missing outcomes and research status; 320px; no owner changes")
            # Synthetic Sports.ru reference built exclusively from public fixture identities.
            # Never include a user export or change actual owner state.
            page.set_viewport_size({"width":1440,"height":1040})
            original_by_id = {x["id"]: x for x in base["players"]}
            runtime = page.evaluate("""() => ({players:window.PythosNBA.base.players.map(p=>({id:p.id,team:p.team})),feed:window.PythosNBA.getFeed()})""")
            finals = {g["id"]: {k:g[k] for k in ("utc","home","away")}
                      for g in runtime["feed"]["games"] if g["status"]=="final"}
            assert finals
            runtime_by_id = {p["id"]:p for p in runtime["players"]}
            stable = [pid for pid in state["roster"] if runtime_by_id[pid]["team"] == original_by_id[pid]["team"]
                      and any(runtime_by_id[pid]["team"] in (g["home"],g["away"]) for g in finals.values())]
            assert len(stable)>=2, "Reference fixture needs two stable players"
            pid, blocked_id = stable[:2]
            player = original_by_id[pid]
            game_id, game = next((gid,g) for gid,g in reversed(list(finals.items())) if player["team"] in (g["home"],g["away"]))
            def quote(id, positive):
                x=original_by_id[id]
                return {"name":x["name"],"pos":x["pos"],"base_team":x["team"],"sports_team":x["team"],
                        "start_price":x["start_price"],"price":x["start_price"]+17 if positive else 0,
                        "pts":17 if positive else 0,"status":"dated_quote" if positive else "zero_quote"}
            ref={"schema_version":4,"kind":"sportsru_reference","season":"2026/27",
                 "source_sha256":"a"*64,"nba_reference_blob":"b"*40,"observed_label":"SYNTHETIC UI QA ONLY",
                 "last_final_utc":max(g["utc"] for g in finals.values()),"final_games":finals,
                 "players":{pid:quote(pid,True),blocked_id:quote(blocked_id,False)},
                 "events":{pid:{game_id:{"utc":game["utc"],"team":player["team"],"fp":-3}}}}
            ref.update(archive_evidence={"sha256":"c"*64,"captured_at_utc":game["utc"]},
                       market_candidates={"999999999999":{"name":"QA Новый игрок","english":"QA New Player","pos":player["pos"],
                       "team":player["team"],"price":1234,"pts":10,"catalog_id":None,"identity_level":"dual_source",
                       "sequence_level":"anchor_corroborated_candidate","events":{game_id:{"utc":game["utc"],"fp":0,"archive_fp":0}}}},
                       score_review={pid:{game_id:{"espn_fp":-2,"archive_fp":-3}}})
            owner_before = page.evaluate("JSON.stringify(window.PythosNBA.getState())")
            page.locator("#sports-reference-file").set_input_files({"name":"qa_reference.json","mimeType":"application/json","buffer":encoded(ref)})
            page.wait_for_function("window.PythosNBA.getSportsReference()?.quoteCount===1")
            assert page.evaluate("(id)=>window.PythosNBA.sportsPriceInfo(id).value",pid)==player["start_price"]+17
            assert page.evaluate("(id)=>Number.isNaN(window.PythosNBA.sportsPriceInfo(id).value)",blocked_id)
            assert page.evaluate("JSON.stringify(window.PythosNBA.getState())")==owner_before
            # Explicitly reproduce legacy manual mismatch and stale-source loss of price.
            assert page.evaluate("""(id)=>{const a=window.PythosNBA, r=a.getSportsReference(), p=a.base.players.find(x=>x.id===id), q=r.players[id], f=a.getFeed();
              const old=window.NBASportsReference.price(r,p,q.price-9,NaN,f.games,true,f.rows);
              const stale=window.NBASportsReference.price(r,p,null,NaN,f.games,false,f.rows);
              const manual=window.NBASportsReference.price(r,p,{value:q.price+5,reference:r.source_sha256},NaN,f.games,true,f.rows);
              return old.value===q.price && stale.value===q.price && stale.kind==='last_known' && manual.value===q.price+5 && manual.kind==='manual' &&
                window.NBASportsReference.scenarioPrice(true,stale,null)===q.price;}""",pid)
            check_page("Sports.ru import desktop");shot("18_sports_reference_desktop.png")
            page.set_viewport_size({"width":320,"height":700})
            check_page("Sports.ru import 320px");shot("19_sports_reference_320.png")
            page.locator('#navigation [data-tab="players"]').click()
            page.locator('[data-market-view="all"]').click()
            for i in range(3):
                page.locator(f"#market-week-{i}").select_option("any")
            assert page.evaluate("window.PythosNBA.getSportsReference().candidateCount")==1
            assert page.evaluate("window.PythosNBA.base.players.length")==len(expected_ids)
            page.locator(".sports-catalog-candidates > summary").click()
            page.locator(".sports-candidate > summary").click()
            assert "QA Новый игрок" in page.locator(".sports-candidate").inner_text()
            assert page.locator(".sports-candidate button, .sports-candidate [data-player]").count()==0
            check_page("Sports.ru supplementary market 320px")
            # v5 is a synthetic local projection bound to this exact public feed; no new catalogue ID.
            if forecast.get("source_quality", {}).get("fresh") is True and forecast.get("core_source_capture_completed_at_utc"):
                evidence_keys = ("issued_at_utc", "valid_until_utc", "core_source_capture_completed_at_utc", "source_manifest_sha256", "model_manifest_sha256")
                future = next(g for g in schedule["games"] if g["status"] == "scheduled" and
                              player["team"] in (g["home"],g["away"]) and parse_time(g["utc"]) > tick + timedelta(minutes=30))
                home = future["home"] == player["team"]
                projection = json.loads(json.dumps(ref))
                projection["schema_version"] = 5
                projection["market_candidates"]["999999999999"]["pts"] = 0
                projection["candidate_forecasts"] = {"evidence": {**{k:forecast[k] for k in evidence_keys}, "full_research_sha256":"d"*64},
                    "players":{"999999999999":[{"game_id":future["id"],"game_utc":future["utc"],"lock_utc":stamp(parse_time(future["utc"])-timedelta(minutes=30)),
                        "home":home,"opponent":future["away"] if home else future["home"],"p_play":0.5,"mean_if_play":-4,"expected_fp":-2,
                        "model_id":"near_latest","support":"exact_lead","eligible_for_decision":False}]}}
                page.evaluate("(r)=>window.PythosNBA.importSportsReference(r)",projection)
                page.locator(".sports-catalog-candidates > summary").click()
                page.locator(".sports-candidate > summary").click()
                assert "Рассчитанный прогноз · только просмотр" in page.locator(".sports-candidate").inner_text()
                assert "Ож. FP" in page.locator(".sports-candidate").inner_text()
                assert page.locator(".sports-candidate button, .sports-candidate [data-player]").count()==0
                assert page.evaluate("window.PythosNBA.base.players.length")==len(expected_ids)
                check_page("Sports.ru candidate projection 320px")
                projection["candidate_forecasts"]["evidence"]["source_manifest_sha256"]="e"*64
                page.evaluate("(r)=>window.PythosNBA.importSportsReference(r)",projection)
                page.locator(".sports-catalog-candidates > summary").click()
                page.locator(".sports-candidate > summary").click()
                assert "Прогноз устарел или не совпадает" in page.locator(".sports-candidate").inner_text()
                assert "Ож. FP" not in page.locator(".sports-candidate").inner_text()
                assert page.evaluate("JSON.stringify(window.PythosNBA.getState())")==owner_before
                page.evaluate("(r)=>window.PythosNBA.importSportsReference(r)",ref)
                report["checks"].append("Sports.ru v5 synthetic projection, stale provenance hides, owner unchanged")
            # Exact local v4 -> new stable catalogue identity, no roster mutation.
            addon=next((p for p in additions if any(p["team"] in (g["home"],g["away"]) for g in finals.values())),None)
            assert addon is not None
            addon_game_id,addon_game=next((gid,g) for gid,g in finals.items() if addon["team"] in (g["home"],g["away"]))
            migrated=json.loads(json.dumps(ref))
            migrated["market_candidates"][addon["nba_id"]]={
                "name":addon["name"],"english":addon["english"],"pos":addon["pos"],"team":addon["team"],
                "price":1234,"pts":-3,"catalog_id":None,"identity_level":"dual_source",
                "sequence_level":"anchor_corroborated_candidate",
                "events":{addon_game_id:{"utc":addon_game["utc"],"fp":-3,"archive_fp":-2}}}
            page.evaluate("(r)=>window.PythosNBA.importSportsReference(r)",migrated)
            assert page.evaluate("window.PythosNBA.getSportsReference().quoteCount")==2
            assert page.evaluate("window.PythosNBA.getSportsReference().candidateCount")==1
            assert page.evaluate("(id)=>window.PythosNBA.sportsPriceInfo(id).value",addon["id"])==1234
            assert page.evaluate("([id,g])=>window.PythosNBA.getSportsReference().events[id][g].fp",[addon["id"],addon_game_id])==-3
            assert page.evaluate("JSON.stringify(window.PythosNBA.getState())")==owner_before
            # Case: a mismatched manual price must not override imported exact local quote.
            # The old actual/replay feed can still support the old catalogue; never support an extension row.
            eligible=[r for r in forecast["rows"] if r["player_id"] in extra and r["eligible_for_decision"] and parse_time(r["lock_utc"])>tick]
            matching=forecast.get("input_manifest",{}).get("catalog_extension")==hashlib.sha256(extension_raw).hexdigest()
            if matching:
                assert eligible,"No fresh supported extension rows"
                result=page.evaluate("""rows=>rows.map(r=>{
                    const game={id:r.game_id,utc:r.game_utc,home:r.home?r.team:r.opponent,away:r.home?r.opponent:r.team};
                    return window.PythosNBA.forecastForGame(r.player_id,game)?.expected_fp??null;
                })""",eligible)
                assert len(result)==len(eligible) and all(v is not None and abs(v-r["expected_fp"])<1e-7 for v,r in zip(result,eligible))
            else:
                assert not eligible
            page.evaluate("(r)=>window.PythosNBA.importSportsReference(r)",ref)
            assert page.evaluate("JSON.stringify(window.PythosNBA.getState())")==owner_before
            report["checks"].append("legacy v4 exact extension migration, dated price and negative FP; forecast provenance gate")
            page.locator('[data-market-view="mine"]').click()
            assert page.locator(".sports-catalog-candidates").count()==0
            page.locator(f'.market-item [data-player="{pid}"]').click()
            assert "Sports.ru · FP по календарной привязке" in page.locator(".modalpanel").inner_text()
            assert "ESPN: -2 · NBA архив: -3" in page.locator(".modalpanel").inner_text()
            check_page("Sports.ru player 320px")
            page.locator('[data-action="close-modal"]').click()
            page.locator("#more-menu summary").click()
            page.locator('#more-menu [data-tabto="data"]').click()
            page.locator("#sports-reference-file").set_input_files({"name":"invalid.json","mimeType":"application/json","buffer":b"{}"})
            page.wait_for_function("document.body.textContent.includes('Срез не принят')")
            assert page.evaluate("window.PythosNBA.getSportsReference().quoteCount")==1
            page.locator('[data-action="sports-reference-clear"]').click()
            assert page.evaluate("window.PythosNBA.getSportsReference()") is None
            assert page.evaluate("JSON.stringify(window.PythosNBA.getState())")==owner_before
            report["checks"].append("Sports.ru synthetic local import, quote and zero gate, player FP, invalid import atomic, 320px, no owner changes")
            # Isolated new guest, after existing-owner preservation assertions.
            high = page.evaluate("""() => {
                const players=window.PythosNBA.base.players, pos=['PG','SG','SF','PF','C'];
                const teams={}, ids=[];
                for(const p of pos){
                    const candidates=players.filter(x=>x.pos===p).sort((a,b)=>b.start_price-a.start_price);
                    for(const x of candidates){
                        if((teams[x.team]||0)>=2)continue;
                        ids.push(x.id);teams[x.team]=(teams[x.team]||0)+1;
                        if(ids.length===2*(pos.indexOf(p)+1))break;
                    }
                }
                return {ids,total:ids.reduce((n,id)=>n+players.find(p=>p.id===id).start_price,0),
                        budget:window.PythosNBA.base.budget};
            }""")
            assert len(high["ids"]) == 10 and high["total"] > high["budget"], high
            page.evaluate("window.NBA.guestReset()")
            page.locator('#navigation [data-tab="overview"]').click()
            assert page.locator("#roster-mode").input_value() == "current"
            page.select_option("#roster-mode","start")
            for i,pid in enumerate(high["ids"]):
                page.locator(f'[data-roster-index="{i}"]').select_option(pid)
            page.locator('[data-action="create-roster"]').click()
            assert page.locator("#roster-setup-error").is_visible()
            assert "Превышен стартовый бюджет" in page.locator("#roster-setup-error").inner_text()
            selected = lambda: [page.locator(f'[data-roster-index="{i}"]').input_value() for i in range(10)]
            assert selected() == high["ids"], "Budget validation erased selections"
            page.evaluate("window.NBA.view()")
            assert selected() == high["ids"], "Background rerender erased selections"
            assert not page.evaluate("window.PythosNBA.getState().roster")
            page.select_option("#roster-mode","current")
            assert selected() == high["ids"]
            assert not page.locator("#roster-setup-error").is_visible(), "Starting-budget warning leaked into current mode"
            page.locator('[data-action="create-roster"]').click()
            assert "свободную кассу" in page.locator("#roster-setup-error").inner_text()
            assert selected() == high["ids"]
            page.locator("#roster-cash").fill("1475")
            page.select_option("#roster-quota","1")
            assert not page.locator("#roster-setup-error").is_visible(), "Resolved validation remained visible"
            page.evaluate("window.NBA.view()")
            assert selected() == high["ids"] and page.locator("#roster-cash").input_value() == "1475" and page.locator("#roster-quota").input_value() == "1"
            page.evaluate("window.scrollTo(0,0)")
            check_page("current roster import 320px"); shot("13_current_roster_import_320.png")
            page.set_viewport_size({"width":1440,"height":1040})
            check_page("current roster import desktop"); shot("14_current_roster_import_desktop.png")
            page.evaluate("window.confirm=()=>true")
            page.locator('[data-action="create-roster"]').click()
            imported=page.evaluate("window.PythosNBA.getState()")
            assert imported["roster"] == high["ids"] and imported["initialRoster"] == high["ids"]
            assert imported["cash"] == 1475 and imported["openingQuota"]["remaining"] == 1
            assert imported["rosterOrigin"] == "current_snapshot" and imported["executed"] == []
            saved=page.evaluate('JSON.parse(localStorage.getItem("pythos-nba-season-v5-guest-2026"))')
            for k in ("roster","cash","openingQuota","rosterOrigin","executed","initialEpoch"):
                assert saved[k] == imported[k], "Saved local state differs: " + k
            assert abs(imported["initialEpoch"]-int(tick.timestamp()*1000)) <= 1000
            assert page.locator(".roster-snapshot-note").count() == 1
            assert "NBA FP · с переноса" in page.locator("body").inner_text()
            page.evaluate("(state)=>window.NBA.applyState(state)",imported)
            page.locator('#navigation [data-tab="overview"]').click()
            assert page.evaluate("window.PythosNBA.getState().openingQuota.remaining") == 1
            check_page("imported current roster persisted"); shot("15_current_roster_saved.png")
            report["checks"].append("over-budget current roster accepted; rejected start retains choices, mode-specific validation, cash/quota and no fake history, local storage and state roundtrip")
            assert not errors, errors
            assert not blocked_writes, blocked_writes
            report["checks"].append("no JS errors, no network writes, original guest roster/cash/history preserved")
            if args.mode == "actual":
                check_snapshot_clock(data, datetime.now(UTC))
            report["status"] = "PASS"
            browser.close(); browser = None
    except Exception as error:
        report["error"] = str(error)
        report["traceback"] = traceback.format_exc()
        if page is not None:
            try:
                page.screenshot(path=str(output / "FAILURE.png"), full_page=True)
                report["screenshots"].append("FAILURE.png")
            except Exception:
                pass
    finally:
        if browser is not None:
            try:
                browser.close()
            except Exception:
                pass
        if playwright is not None:
            playwright.stop()
        if server is not None:
            server.shutdown(); server.server_close()
        report.update({"verified_at_utc": stamp(datetime.now(UTC)), "source_reads": sorted(set(reads)), "blocked_write_requests": blocked_writes,
                       "blocked_external_reads": sorted(set(blocked_external)), "page_errors": errors})
        (output / "BROWSER_QA.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n")
        print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if report["status"] == "PASS" else 1


if __name__ == "__main__":
    raise SystemExit(main())
