'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(__dirname+'/app.js','utf8');
const get=(a,b)=>{const i=source.indexOf(a),j=source.indexOf(b,i);assert(i>=0&&j>i);return source.slice(i,j);};
const tick=Date.parse('2026-11-29T17:30:00Z'),day=86400000;
const UI={marketPeriod:'dates',window:7,marketFrom:'2026-11-30',marketTo:'2026-12-02'};
const P={a:{id:'a',team:'BOS'},b:{id:'b',team:'NYK'},c:{id:'c',team:'MIA'}};
const games=[
 {id:'one',home:'BOS',away:'NYK',epoch:Date.parse('2026-12-01T00:00:00Z'),status:'scheduled'},
 {id:'edge',home:'BOS',away:'MIA',epoch:Date.parse('2026-12-02T21:00:00Z'),status:'scheduled'},
 {id:'next',home:'BOS',away:'NYK',epoch:Date.parse('2026-12-06T23:00:00Z'),status:'scheduled'}
];
let calls=[];
const ctx={UI,P,now:()=>tick,Date,Number,Math,Map,Set,
 normalizedGames:()=>games,
 calendarCoverage:(s,d)=>({ok:true,reason:'known'}),
 prediction:(id,start,days)=>{calls.push({id,start,days});return {available:true,fp:12,games:1,modelGames:1,fallbackGames:0};}};
vm.createContext(ctx);
vm.runInContext(get('// Player-market windows are separate','function marketNightStatus(')+get('function forecastCoverageLabelV629(','function compareModal('),ctx);
const run=(ids=['a','b'])=>ctx.marketComparisonV629(ids,tick);
let x=run();assert.equal(x.rows.length,2);assert.equal(x.spec.label,'2026-11-30 — 2026-12-02');
assert.equal(x.rows[0].games,1);assert.equal(x.rows[0].forecast.fp,12);
assert.equal(calls[0].start,Date.parse('2026-11-29T21:00:00Z'));
assert.equal(calls[0].start+calls[0].days*day,Date.parse('2026-12-02T21:00:00Z')-1);
assert.equal(ctx.forecastCoverageLabelV629(x.rows[0].forecast),'1/1 модель · 0 резерв');
assert.equal(ctx.forecastCoverageLabelV629({available:true,fp:0,games:0,modelGames:0,fallbackGames:0}),'нет матчей');
assert.equal(ctx.forecastCoverageLabelV629({available:true,fp:NaN,games:1,modelGames:0,fallbackGames:1}),'покрытие н/д');
ctx.calendarCoverage=()=>({ok:false,reason:'NBA Cup'});
x=run();assert.equal(x.rows[0].games,null);assert.equal(x.rows[0].forecast.available,false);assert.equal(x.rows[0].weekly[1],null);
ctx.calendarCoverage=()=>({ok:true});ctx.prediction=()=>({available:true,fp:12,games:2,modelGames:2,fallbackGames:0});
x=run();assert.equal(x.rows[0].forecast.available,false,'Count mismatch must not display FP');
UI.marketTo='2026-10-01';x=run();assert.equal(x.spec.ok,false);assert.equal(x.rows[0].games,null);
const cal={CALENDAR:{status:'verified_public_calendar_with_known_gaps',updated_at_utc:new Date(tick+1).toISOString(),completeness:{}},now:()=>tick,Date,Number};
vm.createContext(cal);vm.runInContext(get('function calendarCoverage(','function advicePreflight('),cal);
assert.equal(cal.calendarCoverage(tick,3).ok,false);cal.CALENDAR.updated_at_utc=new Date(tick).toISOString();assert.equal(cal.calendarCoverage(tick,3).ok,true);
cal.CALENDAR.completeness.unassigned_or_unavailable_games=4;assert.equal(cal.calendarCoverage(tick,3).ok,true);assert.equal(cal.calendarCoverage(tick,14).ok,false);
const coverage={};vm.createContext(coverage);vm.runInContext(get('function todayForecastCoverageV628(','function todayPage('),coverage);
const roster=Array.from({length:10},(_,i)=>'p'+i),players=Object.fromEntries(roster.map(id=>[id,{id,team:'BOS'}]));
let v=coverage.todayForecastCoverageV628(roster,players,[{id:'g',epoch:tick+3600000,home:'BOS',away:'NYK',status:'scheduled'}],tick,7,p=>p.id==='p0',[],p=>p.id==='p1');
assert.equal(v.total,10);assert.equal(v.modelled,1);assert.equal(v.fallback,1);assert.equal(v.missing,8);
assert.match(source,/marketComparisonV629\(UI.compare,tick\)/);
assert.match(source,/player-v629-stats/);
console.log('PASS v6.29 same selected market dates, three weeks, future calendar guard, model/fallback/missing distinction');

// Short horizon must fail closed on stale/invalid calendars and never bridge Cup.
assert.equal(cal.verifiedShortDaysV629(tick),3);
assert.equal(cal.verifiedShortDaysV629(Date.parse('2026-12-02T12:00:00Z')),1);
assert.equal(cal.verifiedShortDaysV629(Date.parse('2026-12-03T12:00:00Z')),null);
cal.CALENDAR.updated_at_utc=new Date(tick-73*3600000).toISOString();assert.equal(cal.verifiedShortDaysV629(tick),null);
cal.CALENDAR.updated_at_utc=new Date(tick+1).toISOString();assert.equal(cal.verifiedShortDaysV629(tick),null);
assert.match(source,/data-action="verified-short-window"/);
assert.match(source,/result\.horizonDays===7/);
assert.match(source,/forecast\.games===count/);
const impactContext={now:()=>tick,Number,Math,round:(n)=>String(n),dateText:ms=>new Date(ms).toISOString(),esc:String};vm.createContext(impactContext);vm.runInContext(get('function decisionImpactV629(','function explainMultiHtml('),impactContext);
assert.equal(impactContext.decisionImpactV629({ready:false},{moves:[{}]}),'');
assert.equal(impactContext.decisionImpactV629({ready:true},{moves:[{}]}),'','Incomplete explanation must not crash or show invented totals');
const verifiedImpact={ready:true,playersIn:[{intoGames:3}],playersOut:[{outGames:1}],expectedIncomingFP:30,foregoneOutgoingFP:12,gainFP:18,changedGames:[{epoch:tick+3600000,details:[{sign:1}]}]};
const laterRoute={kind:'later',moves:[{}],gain:18,samePairNow:{status:'comparable_scenario',identicalPair:true,futurePricesAssumedUnchanged:true,gainNowFP:10}};
assert.equal(impactContext.decisionImpactV629({...verifiedImpact,gainFP:17},laterRoute),'');
assert.equal(impactContext.decisionImpactV629({...verifiedImpact,playersIn:[{intoGames:NaN}]},laterRoute),'');
assert.doesNotMatch(impactContext.decisionImpactV629(verifiedImpact,{...laterRoute,moves:[{},{}]}),/NOW <b>/);
assert.doesNotMatch(impactContext.decisionImpactV629(verifiedImpact,{...laterRoute,samePairNow:{...laterRoute.samePairNow,futurePricesAssumedUnchanged:false}}),/NOW <b>/);
const impactHtml=impactContext.decisionImpactV629(verifiedImpact,laterRoute);
assert.match(impactHtml,/3 игр/);assert.match(impactHtml,/1 игр/);assert.match(impactHtml,/NOW <b>\+10 FP/);assert.match(impactHtml,/LATER <b>\+18 FP/);assert.match(impactHtml,/KEEP <b>0 FP/);assert.match(impactHtml,/T−30/);
console.log('PASS v6.29 verified short window and reconciled decision presentation');

const shortCtx={Number,Set,P:Object.fromEntries(roster.map(id=>[id,{id}])),
 calendarCoverage:()=>({ok:true}),marketKnownGames:(p,start,end)=>p?1:null,
 prediction:(id,start,days)=>({available:true,fp:12,games:1,modelGames:1,fallbackGames:0})};
vm.createContext(shortCtx);vm.runInContext(get('function shortWindowSummaryV629(','function shortWindowButtonV629('),shortCtx);
let shortResult=shortCtx.shortWindowSummaryV629(roster,tick,3,true);
assert.equal(shortResult.count,10);assert.equal(shortResult.fp,120);assert.equal(shortResult.coverage.model,10);
shortCtx.prediction=(id,start,days)=>({available:true,fp:12,games:id==='p0'?2:1,modelGames:1,fallbackGames:0});
shortResult=shortCtx.shortWindowSummaryV629(roster,tick,3,true);
assert.equal(shortResult.fp,null);assert.equal(shortResult.count,10);assert.equal(shortResult.coverage.unavailable,1);
assert.equal(shortCtx.shortWindowSummaryV629(roster,tick,3,false).fp,null);
assert.equal(shortCtx.shortWindowSummaryV629(roster.slice(1),tick,3,true).count,null);
shortCtx.calendarCoverage=()=>({ok:false});
assert.equal(shortCtx.shortWindowSummaryV629(roster,tick,3,true).count,null);
console.log('PASS v6.29 short roster summary is reconciled per player; no partial FP total');
