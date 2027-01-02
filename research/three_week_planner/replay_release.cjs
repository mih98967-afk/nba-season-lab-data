'use strict';
// Run against an extracted verified Hosting zip. Public inputs only; synthetic
// profiles are generated from the catalog, never from an owner account.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),vm=require('node:vm'),assert=require('node:assert/strict');
const {compare,windows}=require('./three_week_planner.cjs');
const folder=path.resolve(process.argv[2]||'');
if(!process.argv[2])throw Error('Usage: node replay_release.cjs <extracted Hosting dir>');
const load=f=>JSON.parse(fs.readFileSync(path.join(folder,f),'utf8'));
const manifest=load('BUNDLE_MANIFEST_v629.json');
const digest=f=>crypto.createHash('sha256').update(fs.readFileSync(path.join(folder,f))).digest('hex');
const inputFiles=['data/base.json','data/live.json','data/schedule.json','data/model_forecasts_v1.json','forecast_runtime.js','transfer_guard.js','app.js','index.html','score_audit.js','today_brief.js','advice_readiness.js','team_court.js','schedule_difficulty.js','official_status.js'];
for(const f of inputFiles)assert.equal(digest(f),manifest.files[f],f);
const base=load('data/base.json'),live=load('data/live.json'),calendar=load('data/schedule.json'),feed=load('data/model_forecasts_v1.json');
const runtime=require(path.join(folder,'forecast_runtime.js')),guard=require(path.join(folder,'transfer_guard.js'));
const tick=Date.parse(manifest.built_at_utc),spans=windows(tick),end=spans[2].end;
assert.equal(calendar.status,'verified_public_calendar_with_known_gaps');
assert.equal(calendar.completeness.unassigned_or_unavailable_games,0);
assert.equal(calendar.completeness.teams,30);
assert(Number.isFinite(tick)&&tick>=Date.parse(calendar.updated_at_utc)&&tick-Date.parse(calendar.updated_at_utc)<=72*3600000);
assert(end<=Date.parse(calendar.completeness.last_known_game_utc));
const store=runtime.prepare(feed);assert(store.ok&&runtime.freshness(store,tick).ok);
const last={},total={};
for(const r of live.rows){if(base.teams.some(t=>t.team===r.team)&&(!last[r.id]||r.utc>last[r.id].utc))last[r.id]=r;total[r.id]=(total[r.id]||0)+(Number(r.fp)||0);}
const players=Object.fromEntries(base.players.map(p=>[p.id,{...p,team:last[p.id]?.team||p.team}]));
const priceOf=id=>Math.max(0,players[id].start_price+(total[id]||0));
const map=new Map();for(const g of [...calendar.games,...(live.schedule||[]),...(live.games||[])]){
 if(!g.home||!g.away||!g.utc)continue;const epoch=Number.isFinite(g.epoch)?g.epoch:Date.parse(g.utc);
 map.set(g.home+'|'+g.away+'|'+new Date(epoch).toISOString().slice(0,10),{...g,epoch});
}
const games=[...map.values()].sort((a,b)=>a.epoch-b.epoch),future=games.filter(g=>g.epoch>=tick&&g.epoch<end&&!['final','canceled','cancelled'].includes(g.status));
// Load the released app's actual scoring and fallback functions at the pinned
// clock, with a synthetic in-memory guest; no filesystem, network or cloud writes.
const html=fs.readFileSync(path.join(folder,'index.html'),'utf8');
const embedded=id=>html.match(new RegExp('<script[^>]*id="'+id+'"[^>]*>([\\s\\S]*?)<\\/script>'))?.[1]||'';
const keys=new Map(),view={innerHTML:''};
keys.set('nba-season-lab-verified-calendar-v1',JSON.stringify(calendar));
const document={getElementById(id){if(id.startsWith('bootstrap-'))return {textContent:embedded(id)};
 if(id==='root')return view;if(id==='source-status')return {textContent:''};
 if(id==='navigation')return {addEventListener(){}};return null;},querySelectorAll(){return [];},querySelector(){return {remove(){}}},addEventListener(){}};
const mod=f=>require(path.join(folder,f));
const window={NBATransferGuard:guard,NBAScoreAudit:mod('score_audit.js'),NBATodayBrief:mod('today_brief.js'),
 NBAAdviceReadiness:mod('advice_readiness.js'),NBATeamCourtLayout:mod('team_court.js'),NBAForecastRuntime:runtime,
 NBAScheduleDifficulty:mod('schedule_difficulty.js'),NBAOfficialStatus:mod('official_status.js'),scrollTo(){}};
class FixedDate extends Date{constructor(...args){super(...(args.length?args:[tick]));}static now(){return tick;}}
const ctx={window,document,localStorage:{getItem:k=>keys.get(k)||null,setItem(k,v){keys.set(k,v)},removeItem:k=>keys.delete(k)},
 location:{protocol:'file:'},Date:FixedDate,Intl,Math,Number,String,Array,Map,Set,JSON,console,setTimeout(){},setInterval(){},clearTimeout(){},fetch(){throw Error('Unexpected network')}};
vm.runInNewContext(fs.readFileSync(path.join(folder,'app.js'),'utf8'),ctx,{timeout:10000,filename:'app.js'});
const app=window.PythosNBA;
app.updateFeed(live);assert.equal(app.setModelForecasts(feed),true);
for(const p of app.base.players)assert.equal(p.team,players[p.id]?.team,'App club parity '+p.id);
const fcCache=new Map();
function productionForecast(id,g){
 const key=id+'|'+g.id;if(fcCache.has(key))return fcCache.get(key);
 const p=players[id],r=runtime.usable(store,p,g,tick,true);
 const mu=app.estimate(id,g),q=app.pPlay(id,g);
 const v=Number.isFinite(mu)&&Number.isFinite(q)?{fp:mu*q,source:r?'model':'fallback'}:null;
 fcCache.set(key,v);return v;
}
const strictForecast=(id,g)=>{const v=productionForecast(id,g);return v?.source==='model'?v:null;};
const supported=forecast=>Object.keys(players).filter(id=>{
 const gs=future.filter(g=>[g.home,g.away].includes(players[id].team));
 return gs.length>0&&gs.every(g=>forecast(id,g));
});
const strictCandidates=supported(strictForecast),mixedCandidates=supported(productionForecast);
const displayOnlyCandidateCount=Object.keys(players).filter(id=>{
 const p=players[id],gs=future.filter(g=>[g.home,g.away].includes(p.team));
 return gs.length>0&&gs.every(g=>runtime.usable(store,p,g,tick,false));
}).length;
function syntheticRoster(percentile,candidates){
 const ids=[],teams={};
 for(const pos of base.positions){
  const group=candidates.filter(id=>players[id].pos===pos).sort((a,b)=>priceOf(a)-priceOf(b)||a.localeCompare(b));
  const start=Math.floor(group.length*percentile),ordered=[...group.slice(start),...group.slice(0,start)];
  for(const id of ordered){const team=players[id].team;if((teams[team]||0)>=2)continue;ids.push(id);teams[team]=(teams[team]||0)+1;if(ids.filter(id=>players[id].pos===pos).length===2)break;}
 }
 if(ids.length===10)return ids;
 // Exact fallback for the smaller strict cohort. A team cap may make a
 // complete 10-player roster impossible even if each position has players.
 const groups=base.positions.map(pos=>candidates.filter(id=>players[id].pos===pos));
 if(new Set(candidates.map(id=>players[id].team)).size<5||groups.some(g=>g.length<2))return null;
 const picked=[],counts={};
 function walk(k){
  if(k===groups.length)return [...picked];
  const group=groups[k];
  for(let i=0;i<group.length;i++)for(let j=i+1;j<group.length;j++){
   const a=group[i],b=group[j],ta=players[a].team,tb=players[b].team;
   counts[ta]=(counts[ta]||0)+1;counts[tb]=(counts[tb]||0)+1;
   if(counts[ta]<=2&&counts[tb]<=2){picked.push(a,b);const r=walk(k+1);if(r)return r;picked.pop();picked.pop();}
   counts[ta]--;counts[tb]--;
  }
  return null;
 }
 return walk(0);
}

if(process.argv.includes('--pathwise-audit')){
 const nearEligible=Object.keys(players).filter(id=>{
  const gs=future.filter(g=>[g.home,g.away].includes(players[id].team)&&g.epoch<spans[1].end);
  return gs.length>0&&gs.every(g=>strictForecast(id,g));
 });
 const anyEligible=Object.keys(players).filter(id=>future.some(g=>[g.home,g.away].includes(players[id].team)&&strictForecast(id,g)));
 const results=[];
 for(const percentile of [.25,.55,.75]){
  const roster=syntheticRoster(percentile,nearEligible);assert(roster);
  const cash=500,executed=[];
  const validateDraft=draft=>guard.validate({players,roster,cash,executed,draft,games,scheduleVerified:true,nowEpoch:tick});
  const opts={tick,players,roster,games,candidates:anyEligible,forecast:strictForecast,coverage:(a,b)=>({ok:a>=tick&&b<=end&&b>a}),validateDraft,priceOf,quotaKnown:true,ownDraft:[],diverse:true,beamWidth:12,maxChecks:2400,maxMoves:9,pathwise:true};
  const r=compare(opts);if(r.bestPlan){
   assert(validateDraft(r.bestPlan.route).valid);assert.equal(r.bestPlan.missing,0);
   assert(r.bestPlan.weeks.every(w=>w.missing===0&&w.fallback===0));
   if(r.keep.total===null)assert.equal(r.bestPlan.gain,null);
  }
  const near=compare({...opts,horizonWeeks:2,maxMoves:6});
  assert(near.ready&&near.bestPlan&&near.bestPlan.missing===0&&near.bestPlan.weeks.every(w=>w.fallback===0));
  assert(validateDraft(near.bestPlan.route).valid);
  results.push({percentile,synthetic_roster:roster,estimated_cash:cash,ready:r.ready,reason:r.reason,keep:r.keep,bestPlan:r.bestPlan??null,stats:r.stats??null,coverageBounds:r.coverageBounds??null,impossibleWeek:r.impossibleWeek??null,comparison:r.comparison??null,twoWeek:{keep:near.keep.total,best:near.bestPlan.total,gain:near.bestPlan.gain,moves:near.bestPlan.moves,weekly:near.comparison,route:near.bestPlan.route,stats:near.stats}});
  console.error('strict pathwise',percentile,r.reason||'complete comparison',r.bestPlan?.total??'no complete route',r.stats);
 }
 console.log(JSON.stringify({status:'research_only_not_deployed',source_revision:manifest.source_revision,source_built_at_utc:manifest.built_at_utc,near_two_week_eligible:nearEligible.length,any_eligible:anyEligible.length,all_horizon_eligible:strictCandidates.length,scope:'strict eligible rows only; synthetic current roster and estimated quotes; no realized FP; weekly coverage capacity certificate proves impossibility where returned; otherwise bounded search is not a proof',results},null,2));
 process.exit(0);
}
const scenarios=[
 {name:'mixed_mid_global_beam',scope:'mixed',percentile:.55,cash:500,used:0,penalty:0,diverse:false},
 {name:'mixed_mid_diverse_beam',scope:'mixed',percentile:.55,cash:500,used:0,penalty:0,diverse:true},
 {name:'mixed_mid_reserve_4',scope:'mixed',percentile:.55,cash:500,used:0,penalty:4,diverse:true},
 {name:'mixed_mid_two_used',scope:'mixed',percentile:.55,cash:500,used:2,penalty:0,diverse:true},
 {name:'mixed_high_limited_cash',scope:'mixed',percentile:.75,cash:100,used:1,penalty:0,diverse:true},
 {name:'strict_decision_eligible',scope:'strict',percentile:.55,cash:500,used:0,penalty:0,diverse:true}
];
const results=[];
for(const spec of scenarios){
 const candidates=spec.scope==='strict'?strictCandidates:mixedCandidates,forecast=spec.scope==='strict'?strictForecast:productionForecast;
 const roster=syntheticRoster(spec.percentile,candidates);
 if(!roster){results.push({...spec,status:'no_valid_roster_in_scope',candidate_count:candidates.length,club_count:new Set(candidates.map(id=>players[id].team)).size});console.error(spec.name,'no valid roster');continue;}
 const executed=Array.from({length:spec.used},(_,i)=>({epoch:spans[0].calendarStart+3600000*(i+1)}));
 assert(executed.every(x=>x.epoch<=tick));
 const validateDraft=draft=>guard.validate({players,roster,cash:spec.cash,executed,draft,games,scheduleVerified:true,nowEpoch:tick});
 const start=performance.now();
 const r=compare({tick,players,roster,games,candidates,forecast,coverage:(a,b)=>({ok:a>=tick&&b<=end&&b>a}),validateDraft,
   priceOf,quotaKnown:true,ownDraft:[],penalty:spec.penalty,diverse:spec.diverse,beamWidth:12,maxChecks:2400,maxMoves:9});
 assert(r.ready,r.reason);
 assert(validateDraft(r.bestPlan.route).valid);
 assert(r.bestPlan.route.every(m=>m.epoch>=tick&&m.epoch<end));
 assert(Math.abs(r.bestPlan.total-r.keep.total-r.bestPlan.gain)<1e-7);
 assert(Math.abs(r.comparison[2].cumBest-r.bestPlan.gain)<1e-7);
 assert(r.bestPlan.quota.every(x=>x>=0&&x<=3));
 assert(r.bestPlan.total>=r.keep.total-1e-7);
 const report={...spec,synthetic_roster:roster,estimated_keep_total:r.keep.total,best_expected_total:r.bestPlan.total,
   gain:r.bestPlan.gain,heuristic_net_gain:r.bestPlan.net-r.keep.total,moves:r.bestPlan.moves,
   quota_remaining:r.bestPlan.quota,estimated_final_cash:r.bestPlan.cash,forecast_coverage:{keep:r.keep.weeks.map(w=>({model:w.model,fallback:w.fallback})),best:r.bestPlan.weeks.map(w=>({model:w.model,fallback:w.fallback}))},guard_warnings:r.bestPlan.warnings,weekly:r.comparison.map(x=>({start:new Date(x.start).toISOString(),end:new Date(x.end).toISOString(),keep:x.keep,best:x.best,bestGain:x.bestGain,cumBest:x.cumBest})),
   search:r.stats,settings:r.settings,route:r.bestPlan.route,runtime_ms:Math.round(performance.now()-start)};
 results.push(report);console.error(spec.name, 'gain',report.gain.toFixed(2),'moves',report.moves,'checks',r.stats.guardChecks,'ms',report.runtime_ms);
}
console.log(JSON.stringify({schema_version:1,status:'research_only_not_deployed',source_revision:manifest.source_revision,source_built_at_utc:manifest.built_at_utc,
 input_sha256:Object.fromEntries(inputFiles.map(f=>[f,digest(f)])),
 window:{start:new Date(tick).toISOString(),end:new Date(end).toISOString(),weeks:spans.map(w=>({start:new Date(w.start).toISOString(),end:new Date(w.end).toISOString()}))},
 strict_decision_eligible_all_games_candidates:strictCandidates.length,mixed_all_games_candidates:mixedCandidates.length,display_readable_all_games_candidates_including_noneligible:displayOnlyCandidateCount,public_catalog:base.players.length,relevant_games:future.length,synthetic_scenarios:results,
 limits:['Synthetic rosters/cash/quotas; estimated prices per start_price + observed NBA FP, not Sports.ru quotes.','Strict scope requires decision-eligible model for every scheduled match; mixed scope uses the released app\'s default forecast and fallback formulas, with source counts. No owner status override or detached official report.','Projected FP gains are not future realized FP, no claim of superiority to old optimizer or true global optimum.','All routes pass the existing guard, but future price, unlock and quota reset are scenario assumptions.','Actual economic effect, adaptive reserve, emergency replan and prospective acceptance remain unvalidated.']},null,2));
