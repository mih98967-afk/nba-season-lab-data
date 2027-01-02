'use strict';
const assert=require('node:assert/strict');
const {windows,weekKey,compare}=require('./three_week_planner.cjs');
const guard=require('../../site/hosting_v629/transfer_guard.js');
const H=3600000,D=24*H;
const tick=Date.parse('2026-12-30T12:00:00Z'),spans=windows(tick),end=spans[2].end;
assert.deepEqual(spans.map(w=>[new Date(w.start).toISOString(),new Date(w.end).toISOString()]),[
 ['2026-12-30T12:00:00.000Z','2027-01-04T12:00:00.000Z'],
 ['2027-01-04T12:00:00.000Z','2027-01-11T12:00:00.000Z'],
 ['2027-01-11T12:00:00.000Z','2027-01-18T12:00:00.000Z']]);
assert.equal(weekKey(spans[0].end-1),'2026-12-28');assert.equal(weekKey(spans[0].end),'2027-01-04');
assert.equal(weekKey(spans[0].end),guard.weekKey(spans[0].end,15));
const positions=['PG','SG','SF','PF','C'];
const players={};const roster=[];
for(const pos of positions)for(let i=0;i<2;i++){
 const id=pos+i;roster.push(id);players[id]={id,pos,team:id,name:id};
}
for(const id of ['good','blocked','expensive','other'])players[id]={id,pos:'PG',team:id,name:id};
const games=[];const event=(id,team,epoch,status='scheduled')=>games.push({id,home:team,away:'X'+id,epoch,status});
for(const [i,w] of spans.entries()){
 event('base'+i,'PG0',w.start+2*D);
 event('good'+i,'good',w.start+2*D);
 event('other'+i,'other',w.start+3*D);
 event('blocked'+i,'blocked',w.start+2*D);
}
event('alreadylocked','SG0',tick+15*60000); // lock before now: earned by current player only
event('weekboundary','PG1',spans[0].end);
event('ignoredEnd','PG1',end); // exclusive
event('cancelled','PG1',tick+D,'cancelled');
event('outlock','blocked',tick+20*60000); // top candidate forbidden at this exact instant
const priceOf=id=>id==='expensive'?1000:10;
const initialCash=0,executed=[];
const validateDraft=moves=>guard.validate({players,roster,cash:initialCash,executed,draft:moves,games,scheduleVerified:true,nowEpoch:tick});
const forecast=(id,g)=>({fp:g.id==='alreadylocked'?-3:id==='blocked'?100:id==='good'?25:id==='other'?22:id==='PG1'?50:10,source:id==='other'?'fallback':'model'});
const options={tick,players,roster,games,candidates:['good','blocked','expensive','other'],forecast,coverage:()=>({ok:true}),validateDraft,priceOf,quotaKnown:true,
 moments:[tick],maxMoves:1,beamWidth:1,top:5,cheap:0,maxChecks:50};
const ownDraft=[{out:'PG0',in_:'other',sell:10,buy:10,epoch:tick+H}];
const r=compare({...options,ownDraft});
assert.equal(r.ready,true);
assert.equal(r.bestPlan.route[0].in_,'good','Infeasible highest-scoring candidate must not occupy sole beam slot');
assert.equal(r.bestPlan.route[0].out,'PG0');
assert(r.stats.guardRejected>=1);assert(r.stats.feasible>=1);
assert.equal(r.keep.weeks[0].fp,7,'Already-locked negative FP retained');
assert.equal(r.keep.weeks[1].fp,60,'Tipoff on exact week boundary goes into next week');
assert.equal(r.keep.weeks[2].fp,10,'Match at exclusive horizon end excluded');
assert.equal(r.bestPlan.weeks[0].fp,22);assert.equal(r.bestPlan.gain,45);
assert.equal(r.ownPlan.total,113);assert.equal(r.ownPlan.weeks[0].fallback,1);
assert.equal(r.comparison[2].cumBest,45);assert.equal(r.comparison[2].cumOwn,36);
assert.equal(r.bestPlan.quota[0],2);assert.equal(r.keep.quota[0],3);
assert.equal(compare({...options,quotaKnown:false}).reason,'current_quota_not_confirmed');
assert.equal(compare({...options,coverage:(a,b)=>({ok:b!==end})}).reason,'incomplete_calendar');
assert.equal(compare({...options,forecast:(id,g)=>g.id==='alreadylocked'?null:forecast(id,g)}).reason,'incomplete_keep_forecast');
assert.equal(compare({...options,games:[...games,games[0]]}).reason,'ambiguous_game_identity');
const unknownOwn=compare({...options,ownDraft,forecast:(id,g)=>id==='other'?null:forecast(id,g)});
assert.equal(unknownOwn.ownReason,'draft_forecast_incomplete');assert.equal(unknownOwn.ownPlan.total,null);
assert.equal(unknownOwn.comparison[2].cumOwn,null);
const invalid=compare({...options,ownDraft:[{...ownDraft[0],buy:1000}]});
assert.equal(invalid.ownReason,'draft_failed_validation');assert.equal(invalid.ownPlan,null);
assert.equal(compare({...options,ownDraft:[{...ownDraft[0],epoch:end}]}).myOutside,1);
const fullQuota=compare({...options,validateDraft:moves=>guard.validate({players,roster,cash:0,executed:[{epoch:tick-D},{epoch:tick-D+H},{epoch:tick-D+2*H}],draft:moves,games,scheduleVerified:true,nowEpoch:tick})});
assert.equal(fullQuota.bestPlan.moves,0);assert.equal(fullQuota.keep.quota[0],0);
// Same current roster, same quote and objective even if owner's draft changes.
assert.equal(compare({...options,ownDraft:[]}).bestPlan.total,r.bestPlan.total);
// No candidate forecast is not a zero-scoring candidate; KEEP survives.
assert.equal(compare({...options,forecast:(id,g)=>['good','blocked','other'].includes(id)?null:forecast(id,g)}).bestPlan.moves,0);
// Exhaustive one-move oracle for all supplied candidates/moments: validate first,
// independently score each roster at individual game lock.
let oracle=r.keep.total;
for(const into of options.candidates)for(const out of roster.filter(id=>players[id].pos==='PG')){
 const m={out,in_:into,sell:priceOf(out),buy:priceOf(into),epoch:tick};
 if(!validateDraft([m]).valid)continue;
 let total=0;
 for(const g of games.filter(g=>g.epoch>=tick&&g.epoch<end&&!['final','canceled','cancelled'].includes(g.status))){
  const owned=roster.map(id=>g.epoch-1800000>=m.epoch&&id===out?into:id);
  for(const id of owned)if([g.home,g.away].includes(players[id].team))total+=forecast(id,g).fp;
 }
 oracle=Math.max(oracle,total);
}
assert.equal(r.bestPlan.total,oracle);
console.log('PASS three-week exact windows, T−30 ownership, real guard before beam, independent alternative, quota/cash, missing/negative FP, exhaustive one-move oracle');
// Multi-move and week-reset fixture; compare a two-move bounded search to
// independent exhaustive enumeration on a tiny graph (wide enough beam).
const p2={...players,sgNew:{id:'sgNew',pos:'SG',team:'sgNew',name:'sgNew'}};
const g2=[...games,{id:'sg1',home:'sgNew',away:'T0',epoch:spans[1].start+2*D,status:'scheduled'},{id:'sg2',home:'sgNew',away:'T1',epoch:spans[2].start+2*D,status:'scheduled'}];
const f2=(id,g)=>id==='sgNew'?{fp:35,source:'model'}:forecast(id,g);
const v2=draft=>guard.validate({players:p2,roster,cash:0,executed:[],draft,games:g2,scheduleVerified:true,nowEpoch:tick});
const m2=[tick,spans[1].start];
const opts2={...options,players:p2,games:g2,forecast:f2,validateDraft:v2,candidates:['good','other','sgNew'],moments:m2,maxMoves:2,beamWidth:100,maxChecks:1000};
const z=compare(opts2);
let exhaustive=-Infinity;
function walk(moves,ids,last){
 if(!v2(moves).valid)return;
 let total=0;
 for(const g of g2.filter(g=>g.epoch>=tick&&g.epoch<end&&!['final','canceled','cancelled'].includes(g.status))){
  const owned=roster.slice();
  for(const m of moves)if(m.epoch<=g.epoch-1800000)owned[owned.indexOf(m.out)]=m.in_;
  for(const id of owned)if([g.home,g.away].includes(p2[id].team))total+=f2(id,g).fp;
 }
 exhaustive=Math.max(exhaustive,total);
 if(moves.length===2)return;
 for(const t of m2.filter(t=>t>=last))for(const out of ids)for(const into of opts2.candidates){
  if(ids.includes(into)||p2[out].pos!==p2[into].pos||moves.some(m=>m.epoch===t&&m.in_===out))continue;
  walk([...moves,{out,in_:into,epoch:t,sell:10,buy:10}],ids.map(id=>id===out?into:id),t);
 }
}
walk([],roster,tick);assert.equal(z.bestPlan.total,exhaustive);assert.equal(z.bestPlan.moves,2);
assert(z.bestPlan.route.some(m=>m.in_==='sgNew'));
console.log('PASS exhaustive two-move oracle across two fantasy weeks');

// Pathwise test: a player can be purchased for a profitable first game,
// then sold before the later unsupported game. No absent forecasts converted to 0.
const pwPlayers={...players,temp:{id:'temp',pos:'PG',team:'temp'},safe:{id:'safe',pos:'PG',team:'safe'}};
const pwGames=[
 {id:'ownEarly',home:'PG0',away:'OP1',epoch:tick+2*H,status:'scheduled'},
 {id:'tempEarly',home:'temp',away:'OP2',epoch:tick+3*H,status:'scheduled'},
 {id:'tempUnknown',home:'temp',away:'OP3',epoch:tick+5*D,status:'scheduled'},
 {id:'safeLate',home:'safe',away:'OP4',epoch:tick+6*D,status:'scheduled'},
 {id:'ownLate',home:'PG0',away:'OP5',epoch:tick+7*D,status:'scheduled'}
];
const momentsPW=[tick,tick+4*D];
const pwForecast=(id,g)=>g.id==='tempUnknown'?null:{fp:g.id==='tempEarly'?100:g.id==='safeLate'?40:5,source:'model'};
const pwValidate=draft=>guard.validate({players:pwPlayers,roster,cash:0,executed:[],draft,games:pwGames,scheduleVerified:true,nowEpoch:tick});
const pwOpts={...options,players:pwPlayers,games:pwGames,forecast:pwForecast,validateDraft:pwValidate,candidates:['temp','safe'],moments:momentsPW,maxMoves:2,beamWidth:100,maxChecks:1000,top:5,pathwise:true};
const pw=compare(pwOpts);
assert.equal(pw.ready,true);assert.equal(pw.bestPlan.total,150);
assert.deepEqual(pw.bestPlan.route.map(m=>m.in_),['temp','safe']);
assert.equal(pw.bestPlan.missing,0);assert(pw.stats.partialRetained>0);
// Independent exhaustive oracle does not score an incomplete route, even
// when it otherwise has more known FP. Guard validates each exact route.
function pathOracle(opts){
 let best=-Infinity;
 function walk(moves,owner,last){
  if(!opts.validateDraft(moves).valid)return;
  let sum=0,complete=true;
  for(const g of opts.games.filter(g=>g.epoch>=opts.tick&&g.epoch<end)){
   const own=opts.roster.slice();
   for(const m of moves)if(m.epoch<=g.epoch-1800000)own[own.indexOf(m.out)]=m.in_;
   for(const id of own)if([g.home,g.away].includes(opts.players[id].team)){
    const f=opts.forecast(id,g);if(!f||!Number.isFinite(f.fp))complete=false;else sum+=f.fp;
   }
  }
  if(complete)best=Math.max(best,sum);
  if(moves.length===opts.maxMoves)return;
  for(const t of opts.moments.filter(t=>t>=last))for(const out of owner)for(const into of opts.candidates){
   if(owner.includes(into)||opts.players[out].pos!==opts.players[into].pos||moves.some(m=>m.epoch===t&&m.in_===out))continue;
   walk([...moves,{out,in_:into,epoch:t,sell:10,buy:10}],owner.map(id=>id===out?into:id),t);
  }
 }
 walk([],opts.roster,opts.tick);return best;
}
assert.equal(pw.bestPlan.total,pathOracle(pwOpts));
const oldPw=compare({...pwOpts,pathwise:false});assert(oldPw.bestPlan.total<pw.bestPlan.total);
// Incomplete KEEP: successful complete route remains research-only and
// does not imply a gain vs KEEP. No benchmark subtraction from null.
const missKeep={...pwOpts,forecast:(id,g)=>g.id==='ownLate'?null:pwForecast(id,g)};
const repaired=compare(missKeep);assert.equal(repaired.ready,false);assert.equal(repaired.routeFound,true);
assert.equal(repaired.keep.total,null);assert.equal(repaired.bestPlan.gain,null);assert.equal(repaired.bestPlan.total,pathOracle(missKeep));
assert.equal(repaired.comparison[2].cumBest,null);
const noRoute=compare({...missKeep,maxMoves:0});assert.equal(noRoute.reason,'no_complete_route_found');assert.equal(noRoute.keep.total,null);assert(!noRoute.bestPlan);
// An already locked missing game cannot be eliminated by a transfer after lock.
const locked={...pwOpts,games:[...pwGames,{id:'pastLock',home:'SG0',away:'OP6',epoch:tick+15*60000,status:'scheduled'}],forecast:(id,g)=>g.id==='pastLock'?null:pwForecast(id,g)};
const lockedResult=compare(locked);assert.equal(lockedResult.reason,'no_complete_route_found');assert.equal(lockedResult.keep.total,null);assert(!lockedResult.bestPlan);
// No knowledge of current quota still blocks the research search.
assert.equal(compare({...pwOpts,quotaKnown:false}).reason,'current_quota_not_confirmed');
console.log('PASS pathwise temporary purchase/sale, exact oracle, incomplete KEEP, irreparable lock, and missing quota');
// Necessity proof independent of the ranking: at most 3 moves in week 3,
// hence at least 7 unchanged slots. With only 6 safe club-cap slots no
// complete strict route exists, even ignoring budget and position.
const capPlayers={...players};
const safeSet=new Set(roster.slice(0,6));
const capGames=roster.map((id,i)=>({id:'cap'+i,home:players[id].team,away:'Xcap'+i,epoch:spans[2].start+D+i*H,status:'scheduled'}));
const capForecast=(id,g)=>safeSet.has(id)?{fp:1,source:'model'}:null;
const capValidate=draft=>guard.validate({players:capPlayers,roster,cash:0,executed:[],draft,games:capGames,scheduleVerified:true,nowEpoch:tick});
// Only roster players are in the catalog. All ten teams have week-3 games.
for(const id of Object.keys(capPlayers))if(!roster.includes(id))delete capPlayers[id];
const cr=compare({...options,pathwise:true,players:capPlayers,games:capGames,candidates:roster,forecast:capForecast,validateDraft:capValidate});
assert.equal(cr.reason,'weekly_coverage_capacity_bound');
assert.equal(cr.coverageBounds[2].safeCapacity,6);assert.equal(cr.coverageBounds[2].minimumUnchanged,7);
const near=compare({...options,horizonWeeks:2,pathwise:true});
assert(near.ready);assert.equal(near.spans.length,2);assert.equal(near.end,spans[1].end);
assert.equal(near.bestPlan.weeks.length,2);assert.equal(compare({...options,horizonWeeks:0}).reason,'invalid_input');
console.log('PASS necessary weekly coverage capacity bound; explicit shorter horizon');
