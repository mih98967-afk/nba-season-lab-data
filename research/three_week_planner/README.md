# Independent three-fantasy-week comparison (research only)

This experiment does not change the deployed optimizer, forecast weights, Hosting files or user state. It compares keeping the current ten-player roster, the supplied draft (if valid), and an independent route on a single fixed calendar horizon: now to the end of the third fantasy week, Monday 15:00 MSK. Games are attributed to the owner at the T−30 lock, not at tipoff. Missing forecast rows are never zero-filled. Forecast source counts distinguish model decision-qualified values from the app's fallback formula. Unknown current quota/calendar coverage stops the comparison.

The candidate search is deliberately bounded (now and daily 15:00 MSK grid; top five plus two cheaper candidates, beam width 12, up to 9 moves / current confirmed quota plus future 3+3). Existing transfer guard validates budget, position, team cap, locks, duplicate players and conservative quota bounds BEFORE routes enter the beam. A diversified beam preserves early-week paths; the optional fixed penalty is a heuristic, not a calibrated value of a transfer. No claim of exhaustive global optimum. Future prices, lineup availability, unlocks and quota resets remain assumptions; the guard may return warnings. Negative expected FP remains negative. All route gains are differences to the same frozen no-move roster, not to historical realized scores.

## Reproduce
From repository root:
```sh
node research/three_week_planner/test_three_week_planner.cjs
node research/three_week_planner/replay_release.cjs /path/to/extracted/hosting > /tmp/replay.json
```
Tests include exact one/two-move exhaustive fixture oracles and the actual transfer guard. Replay uses the public Hosting archive built at 2026-12-30 14:34 UTC from revision 734cef59c6cd00561c9faf300ebbf004b0b6dbc1; SHA256 of the zip is 6e0b781dc4f66aeb72e4204a7099bede1919cdeaed9b67f5fab742ff480bd099. No personal roster, draft, quota, credentials or prices are read; all roster/cash/quota examples are synthetic, prices estimated from public start price plus observed FP. The VM loads the released scoring code and guard with in-memory guest storage and pinned clock, not the production user's account. The JSON records inputs, route, warnings, week-level results and coverage; runtime is machine-dependent.

## Findings
- 145 scheduled games, 484 catalog players. 44 players have decision-eligible model values for every scheduled game on their team across the horizon, representing only three clubs, insufficient for a ten-player roster at max 2/club. The strict cohort is not all players with at least one eligible forecast. 449 have display-readable values across all games (including noneligible rows); 431 have complete mixed app forecasts.
- On one identical synthetic starting scenario, a global beam found 245.92 projected FP gain with 6 moves; diversified beam found 293.34 with 9. These are projected gains vs keeping that synthetic roster, not realized gains nor a comparison to the old production planner. The extra 3 moves have an opportunity cost; fixed penalty 4 did not alter the found route.
- Treat coverage as a gating issue before integrating a comparison. No promotion to production, model retraining or recommendation to execute transfers on the basis of this snapshot alone.

Next: independently audit date-level eligibility and fallback; test historical as-of starts with known actual outcomes and exact original constraints, compare against the incumbent on the same start states, quantify uncertainty and reserve value; then add read-only comparison to Today v4 with appropriate source/missing warnings. Keep the 50% predictive interval in the model/player detail, not on the first-glance court.

## Pathwise coverage experiment (2026-12-31)
The original default remains unchanged; opt into `pathwise:true`. A temporary
owner can be considered even if a later match is unsupported. A partial route
is only a search state; it is not a forecast total or a recommendation. Unknown
matches whose lock has happened cannot be repaired. An incomplete KEEP never
receives a total or gain; a complete alternative may be reported separately,
but readiness remains false. Candidate lists and beam are bounded. Exact
one/two-move fixtures include a temporary purchase/sale and an independent oracle.
`horizonWeeks:2` explicitly evaluates only the first two fantasy weeks; it does
not masquerade as a three-week result.

A necessary weekly coverage bound counts possible unchanged slots with at most
two per club, relaxing price, position, availability and candidate limits.
After at most three moves, at least seven of ten slots must be unchanged for
that week's game locks. If the relaxed upper bound is smaller, no completely
covered route exists on that fixed forecast. On the pinned 30 Dec release,
week-3 lock coverage is 6 vs 7 (ATL/LAC/PHX), so even unbounded strict search
cannot solve this horizon. Weeks 1/2 have 60 vs 7. Three synthetic rosters with
all eligible games in the first two weeks yield complete two-week paths using
six hypothetical moves, not validated Sports.ru economic decisions.

Reproduce: `node research/three_week_planner/replay_release.cjs /path/to/extracted/hosting --pathwise-audit`.
The replay uses frozen eligible rows only, exact transfer guard, synthetic
quotes and quota; no owner state. No eligibility relaxation. On archived
prelock exact 18/19-day provisional rows, conditional 80% coverage was 80.9%
(n=225 played) and 80.0% (n=240 played); just two ET dates per lead and ~32%
unknown outcomes. This exploratory evidence does not justify promotion or
a joint weekly interval. Full historical economic replay is still required.
