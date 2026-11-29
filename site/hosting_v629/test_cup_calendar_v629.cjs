'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(__dirname+'/app.js','utf8');
const get=(a,b)=>{const i=source.indexOf(a),j=source.indexOf(b,i);assert(i>=0&&j>i);return source.slice(i,j);};
const DAY=86400000,tick=Date.parse('2026-11-29T20:30:00Z'),boundary=Date.parse('2026-12-07T05:00:00Z');
const teams='ATL BOS BKN CHA CHI CLE DAL DEN DET GSW HOU IND LAC LAL MEM MIA MIL MIN NOP NYK OKC ORL PHI PHX POR SAC SAS TOR UTA WAS'.split(' ');
const qualifiers='ATL PHI DAL SAS DET BOS POR MEM'.split(' ');
const other=teams.filter(t=>!qualifiers.includes(t)),games=[];
function add(home,away,day,hour=1){
 const epoch=Date.parse(day+'T00:00:00-05:00')+hour*3600000;
 games.push({id:'fixture_'+games.length,home,away,epoch,utc:new Date(epoch).toISOString(),et_date:day,status:'scheduled'});
}
// Synthetic structural fixture only. Forty days, two games per club per day,
// deliberately not a proposed NBA schedule. Tests proof accounting, not dates.
for(let i=0;i<40;i++){
 const d=new Date(Date.parse('2026-10-20T00:00:00Z')+i*DAY).toISOString().slice(0,10);
 for(let j=0;j<teams.length;j++)add(teams[j],teams[(j+1)%teams.length],d);
}
for(const [h,a,d] of [['ATL','PHI','2026-12-04'],['DAL','SAS','2026-12-04'],['DET','BOS','2026-12-05'],['POR','MEM','2026-12-05']])add(h,a,d,19);
for(let j=0;j<other.length;j+=2){add(other[j],other[j+1],'2026-12-06',19);add(other[j+1],other[j],'2026-12-10',19);}
const calendar={status:'verified_public_calendar_with_known_gaps',updated_at_utc:'2026-11-29T13:14:43Z',regular_season_start_et:'2026-10-20',regular_season_end_et:'2027-04-11',completeness:{teams:30,scheduled_or_played_games:1226,team_games_min:81,team_games_max:82,utc_timestamps:true,unassigned_or_unavailable_games:4},games};
assert.equal(games.length,1226);
const ids=Array.from({length:10},(_,i)=>'p'+i);
const players=Object.fromEntries(ids.map((id,i)=>[id,{id,team:i===0?'SAS':other[i-1],forecast:{}}]));
const context={CALENDAR:calendar,now:()=>tick,P:players,Date,Number,Math,UI:{marketPeriod:'days',marketDays:21,window:7},normalizedGames:()=>context.CALENDAR.games,researchForGame:()=>null,learnedMean:()=>-5,probability:()=>.8};
vm.createContext(context);
vm.runInContext(get('function calendarCoverage(','function advicePreflight(')+get('function futureGames(','function prediction(')+get('function prediction(','function projectionPeriod(')+get('function displayRosterSummaryV629(','function rosterForecastDaysV629(')+get('// Player-market windows are separate','function marketNightStatus('),context);
const coverage=context.calendarCoverage,proof=context.cupAssignmentProofV629(calendar);
assert.equal(proof.unresolvedTeams.length,8);
assert.equal(coverage(tick,7).ok,true,'Seven rolling days end before earliest unresolved date');
assert.equal(coverage(tick,(boundary-tick-1)/DAY).ok,true);
assert.equal(coverage(tick,(boundary-tick+1)/DAY).ok,false);
const long=coverage(tick,21);assert.equal(long.ok,false);assert.equal(long.knownFixturesUsable,true);
assert.equal(context.readablePlayerCalendarV629(long,'SAS').partial,true);
assert.equal(context.readablePlayerCalendarV629(long,'DEN').partial,false);
assert.equal(context.readablePlayerCalendarV629(long,'NOT_A_TEAM').usable,false);
assert.equal(context.prediction('p0',tick,21).available,false,'Strict planner-style prediction never accepts partial');
const partial=context.prediction('p0',tick,21,true);assert.equal(partial.partialCalendar,true);assert.equal(partial.games,1);assert.equal(partial.fp,-4,'Negative FP subtotal must not be claimed as a lower bound');
const full=context.prediction('p1',tick,21,true);assert.equal(full.partialCalendar,false);assert.equal(full.games,2);assert.equal(full.fp,-8);
const spec=context.marketWindowSpec(tick);
assert.equal(context.marketKnownGames(players.p0,spec.start,spec.end,tick),null);
assert.equal(context.marketKnownGames(players.p1,spec.start,spec.end,tick),2);
assert.equal(context.marketPeriodRowV629(players.p0,spec,tick).partial,true);
assert.equal(context.marketPeriodRowV629(players.p0,spec,tick).count,1);
assert.equal(context.marketPeriodRowV629(players.p0,spec,tick).forecast.fp,-4);
const summary=context.displayRosterSummaryV629(ids,tick,tick+21*DAY,true);
assert.equal(summary.partial,true);assert.equal(summary.missingPlayerSlots,1);assert.equal(summary.games,19);assert.equal(summary.fp,-76);
assert.equal(context.displayRosterSummaryV629(ids,tick,tick+21*DAY,false).fp,null);
context.learnedMean=()=>NaN;assert.equal(context.displayRosterSummaryV629(ids,tick,tick+21*DAY,true).fp,null);context.learnedMean=()=>-5;
const firstKnown=games.find(g=>g.et_date==='2026-12-04'&&g.home==='DAL').epoch;
assert.equal(context.displayRosterSummaryV629(ids,tick,firstKnown,true).games,0,'Exact interval endpoint must be excluded');
const clone=x=>JSON.parse(JSON.stringify(x));
for(const mutate of [
 c=>{c.games[0].id=c.games[1].id;},
 c=>{c.games.pop();},
 c=>{c.games.find(g=>g.home==='ATL'&&g.et_date==='2026-12-04').away='BOS';},
 c=>{c.completeness.scheduled_or_played_games=1225;},
 c=>{c.games.find(g=>g.et_date==='2026-12-06').utc='bad';}
]){
 const c=clone(calendar);mutate(c);context.CALENDAR=c;
 assert.equal(context.cupAssignmentProofV629(c),null);
 assert.equal(coverage(tick,7).ok,false,'Malformed certificate must keep broad guard');
 assert.equal(context.prediction('p0',tick,21,true).available,false);
}
context.CALENDAR={...calendar,updated_at_utc:new Date(tick-73*3600000).toISOString()};
assert.equal(coverage(tick,7).ok,false);assert.equal(context.displayRosterSummaryV629(ids,tick,tick+7*DAY,true).games,null);
context.CALENDAR={...calendar,updated_at_utc:new Date(tick+1).toISOString()};assert.equal(coverage(tick,7).ok,false);
context.CALENDAR=calendar;assert.equal(coverage(tick,150).ok,false,'Outside season not readable');
const actual=JSON.parse(fs.readFileSync(path.join(__dirname,'../../data/schedule.json'),'utf8'));
if(actual.completeness?.unassigned_or_unavailable_games===4&&actual.completeness?.scheduled_or_played_games===1226){
 const actualProof=context.cupAssignmentProofV629(actual);
 assert(actualProof,'Actual 2026 post-group-stage calendar must pass structural proof');
 assert.deepEqual(Array.from(actualProof.unresolvedTeams).sort(),qualifiers.slice().sort());
}
console.log('PASS certified Cup window, scoped exact/partial counts, negative FP, stale and malformed fail-closed, endpoint exclusion');
