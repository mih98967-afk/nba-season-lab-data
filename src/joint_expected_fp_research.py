"""Read-only diagnostic of frozen p(play) x conditional FP combinations.

This is an exploratory *selected issued cohort*, not full-roster calibration,
production model comparison or observed Sports.ru account credits. A literal
independently verified ESPN DNP has zero reconstructed game contribution;
UNKNOWN is never imputed. No fitting, issuance, publishing or private data.
"""
from collections import Counter, defaultdict
from datetime import datetime, timezone
from hashlib import sha256
from math import isfinite, sqrt
from pathlib import Path
from random import Random
import argparse
import json

from src.conditional_minutes_fp_evaluation_research import (
    build as validated_conditional, index, number, STATUS,
)

BASE = "baseline_p_x_direct_fp"
VARIANTS = {
    BASE: ("baseline_p_selected_listed_proxy", "direct_fp_if_play"),
    "candidate_p_x_direct_fp": ("candidate_p_selected_listed_proxy", "direct_fp_if_play"),
    "baseline_p_x_decomposed_fp": ("baseline_p_selected_listed_proxy", "decomposed_fp_if_play"),
    "candidate_p_x_decomposed_fp": ("candidate_p_selected_listed_proxy", "decomposed_fp_if_play"),
}
FILES = ("conditional_minutes_fp_research.json", "p_play_shadow_research.json",
         "participation_cohort_research.json", "explicit_dnp_research.json", "live.json")
DRAWS, SEED = 1000, 20261129
MIN_DATES, MIN_GAMES, MIN_KNOWN = 8, 24, 100


def probability(value):
    p = number(value)
    if not 0 < p < 1:
        raise ValueError("Invalid frozen selected-cohort probability proxy")
    return p


def paired_predictions(issue, pplay):
    return {k: probability(pplay[p])*number(issue[f])
            for k, (p, f) in VARIANTS.items()}


def summary(rows):
    labels = Counter(r["outcome"] for r in rows)
    known = [r for r in rows if r["actual_reconstructed"] is not None]
    n = len(known)
    values = {}
    for model in VARIANTS:
        if not n:
            values[model] = None
            continue
        errors = [r["predictions"][model]-r["actual_reconstructed"] for r in known]
        mse = sum(x*x for x in errors)/n
        values[model] = {"n": n, "MSE": round(mse, 6),
                         "RMSE": round(sqrt(mse), 6),
                         "MAE": round(sum(abs(x) for x in errors)/n, 6),
                         "bias_prediction_minus_actual": round(sum(errors)/n, 6)}
    return {"finished_checked": len(rows), "known": n,
            "verified_played": labels["played"], "verified_explicit_DNP": labels["explicit_DNP"],
            "UNKNOWN": labels["UNKNOWN"],
            "unknown_fraction": round(labels["UNKNOWN"]/len(rows), 6) if rows else None,
            "NBA_games_with_known_outcome": len({r["game_id"] for r in known}),
            "ET_dates_with_known_outcome": len({r["et_date"] for r in known}),
            "same_known_rows_metrics": values}


def missing_mae_bounds(rows, model):
    """Sharp absolute-loss gain bounds over arbitrary real UNKNOWN outcomes.

    For any real y, |b-y|-|c-y| lies in [-|b-c|,+|b-c|].
    No assumed FP range, zero-imputation, or population extrapolation.
    """
    known_gain = radius = 0.0
    for r in rows:
        b, c = r["predictions"][BASE], r["predictions"][model]
        y = r["actual_reconstructed"]
        if y is None:
            radius += abs(b-c)
        else:
            known_gain += abs(b-y)-abs(c-y)
    if not rows:
        return None
    return [round((known_gain-radius)/len(rows), 6),
            round((known_gain+radius)/len(rows), 6)]


def clustered_gain(rows):
    known = [r for r in rows if r["actual_reconstructed"] is not None]
    by_date = defaultdict(list)
    for r in known:
        by_date[r["et_date"]].append(r)
    if (len(by_date) < MIN_DATES or len(known) < MIN_KNOWN or
            len({r["game_id"] for r in known}) < MIN_GAMES):
        return None
    groups = [by_date[d] for d in sorted(by_date)]
    candidates = [k for k in VARIANTS if k != BASE]
    # Resample complete ET dates, not individual correlated player rows.
    # Positive gain means lower loss than the named diagnostic baseline.
    totals = []
    for group in groups:
        sums = []
        for model in candidates:
            sq = ab = 0.0
            for r in group:
                y = r["actual_reconstructed"]
                b, c = r["predictions"][BASE]-y, r["predictions"][model]-y
                sq += b*b-c*c
                ab += abs(b)-abs(c)
            sums.append((sq, ab))
        totals.append((len(group), sums))
    rng = Random(SEED)
    samples = {k: [[], []] for k in candidates}
    for _ in range(DRAWS):
        picked = [totals[rng.randrange(len(totals))] for _ in totals]
        n = sum(t[0] for t in picked)
        for i,k in enumerate(candidates):
            for j in range(2):
                samples[k][j].append(sum(t[1][i][j] for t in picked)/n)
    def limits(v):
        v.sort()
        return [round(v[int(.025*(len(v)-1))],6), round(v[int(.975*(len(v)-1))],6)]
    return {"unit": "whole_NBA_ET_date", "dates": len(groups), "draws": DRAWS,
            "exploratory_not_preregistered": True,
            "selected_known_rows_only": True,
            "gain_vs_baseline_95pct": {
                k: {"MSE": limits(v[0]), "MAE": limits(v[1])} for k,v in samples.items()}}


def evaluate(minutes, pplay, cohort, explicit, live, now):
    # Reuse the existing strict first-issue, identity, source clocks, history
    # version, final game and independent literal-DNP validation; never rely
    # on an outdated aggregate JSON or on a player's absence from a boxscore.
    checked = validated_conditional(minutes, pplay, cohort, explicit, live, now)
    issued = index(minutes["issued"], "conditional_first_issue")
    shadow = index(pplay["issued"], "p_play_first_issue")
    observed = index(pplay["observations"], "p_play_postgame")
    rows = []
    keys = set()
    for source, outcome in (
        ("scored_played", "played"),
        ("explicit_DNP_not_in_conditional_metrics", "explicit_DNP"),
        ("UNKNOWN_unscored", "UNKNOWN"),
    ):
        for r in checked[source]:
            key = (r["game_id"], r["player_id"])
            if key in keys or r["outcome"] != outcome:
                raise ValueError("Conflicting validated outcomes")
            keys.add(key)
            issue, p = issued[key], shadow[key]
            o = observed.get(key)
            if outcome == "UNKNOWN":
                if o is not None:
                    raise ValueError("Unknown cannot have a verified label")
                actual = None
            else:
                if o is None:
                    raise ValueError("Missing verified postgame p_play observation")
                for field in ("baseline_p_selected_listed_proxy", "candidate_p_selected_listed_proxy"):
                    if probability(o[field]) != probability(p[field]):
                        raise ValueError("Postgame probability differs from frozen first issue")
                actual = number(r["actual_fp_reconstructed"]) if outcome == "played" else 0.0
            rows.append({
                "game_id": key[0], "player_id": key[1], "et_date": r["et_date"],
                "outcome": outcome, "actual_reconstructed": actual,
                "predictions": paired_predictions(issue, p),
                "position": r["position"], "identity": r["preissue_club_link_evidence"],
                "official_status_at_first_issue": r["official_status_first_known_asof_p_play_issue"],
            })
    total = summary(rows)
    expected = checked["summary"]
    if (total["finished_checked"] != expected["finished_checked"] or
        total["verified_played"] != expected["played"] or
        total["verified_explicit_DNP"] != expected["explicit_DNP_not_scored"] or
        total["UNKNOWN"] != expected["UNKNOWN_not_imputed"] or
        len(keys)+expected["awaiting_or_unchecked"] != len(issued)):
        raise ValueError("Selected-cohort denominators differ from validated evaluator")
    def groups(field):
        grouped = defaultdict(list)
        for r in rows:
            grouped[r[field]].append(r)
        return {k: summary(v) for k,v in sorted(grouped.items())}
    return {
        "schema_version": 1, "status": STATUS, "adopt_on_site": False,
        "updated_at_utc": now.astimezone(timezone.utc).isoformat().replace("+00:00","Z"),
        "study": "posthoc_exploratory_frozen_proxy_x_conditional_FP_factorial",
        "target": "reconstructed_Sportsru_formula_FP_in_verified_played_or_literal_ESPN_DNP_selected_opportunities",
        "probability_target_is_selected_proxy_not_population_calibrated": True,
        "conditional_and_probability_issues_may_be_at_different_prelock_times": True,
        "not_comparison_with_deployed_production_forecast": True,
        "issued_total": len(issued), "awaiting_or_unchecked": expected["awaiting_or_unchecked"],
        "frozen_conditional_issues_sha256": checked["frozen_minutes_issue_sha256"],
        "variants": {k:list(v) for k,v in VARIANTS.items()}, "baseline": BASE,
        "primary_loss": "MSE_of_mean_forecast", "secondary_losses": ["MAE","RMSE","bias"],
        "all_finished_selected": total,
        "by_outcome": groups("outcome"), "by_position": groups("position"),
        "by_preissue_identity": groups("identity"),
        "by_first_issue_official_status": groups("official_status_at_first_issue"),
        "by_ET_date": groups("et_date"),
        "known_only_ET_date_cluster_bootstrap": clustered_gain(rows),
        "sharp_MAE_gain_bounds_including_UNKNOWN_in_selected_finished": {
            k: missing_mae_bounds(rows,k) for k in VARIANTS if k != BASE},
        "unknown_MSE_bounds": "not_claimed_without_valid_target_support",
        "gates": {"population_denominator_verified":False,
                  "population_probability_calibrated":False,
                  "UNKNOWN_imputed":False,
                  "real_Sportsru_account_credits_observed":False,
                  "transfer_value_proven":False,
                  "model_selection_or_retraining_performed":False,
                  "unconditional_production_FP_allowed":False,
                  "adopt_on_site":False},
        "interpretation": [
            "Four fixed combinations on identical validated outcomes; no model selection.",
            "A literal DNP contributes zero to reconstructed game FP, not proof of personal Sports.ru credit.",
            "Known-only scores are selected-label diagnostics; UNKNOWN remains unscored.",
            "MAE bounds include arbitrary real UNKNOWN outcomes, only within this issued finished cohort.",
            "MSE targets a conditional mean; MAE alone cannot establish a better expected value.",
            "Whole-date bootstrap is exploratory, not independent validation of a chosen winner.",
            "No predictive distribution, portfolio interval, or KEEP/TRANSFER value is validated.",
        ],
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--data-root", type=Path, default=Path("data"))
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    payloads = [(args.data_root/name).read_bytes() for name in FILES]
    report = evaluate(*(json.loads(b) for b in payloads), datetime.now(timezone.utc))
    report["input_sha256"] = {name:sha256(b).hexdigest() for name,b in zip(FILES,payloads)}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False)+"\n",encoding="utf-8")
    print(json.dumps({k:report[k] for k in ("status","issued_total","awaiting_or_unchecked","all_finished_selected","sharp_MAE_gain_bounds_including_UNKNOWN_in_selected_finished","gates")},ensure_ascii=False,indent=2,allow_nan=False))


if __name__ == "__main__":
    main()
