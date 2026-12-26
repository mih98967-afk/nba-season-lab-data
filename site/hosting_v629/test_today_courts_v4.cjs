const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const src=fs.readFileSync(__dirname+'/app.js','utf8');
const moduleCode=src.slice(src.indexOf('const TODAY_ARENA_ZONE_V4='),src.indexOf('function todayPage(){'));
const weekCode=src.slice(src.indexOf('function fantasyWeekStartV629(tick)'),src.indexOf('function marketWeeks('));
const ctx={Intl,Date,Number,Object,Array,Map,Math,MARKET_MSK:10800000,MARKET_DAY:86400000,
 publicFeedValidated:true,calendarCoverage:()=>({ok:true}),verifiedOfficialForGame:(p,g)=>g.out?{status:'out'}:null,
 learnedMean:(p,g)=>g.mu,probability:()=>.5,researchForGame:(p,g)=>g.model?{}:null,
 round:(x,n=0)=>x.toFixed(n),marketISO:t=>new Date(t+10800000).toISOString().slice(0,10),
 esc:x=>String(x)};
vm.createContext(ctx);
vm.runInContext(weekCode+moduleCode+';this.api={todayArenaDayV4,todayGameFPV4,todayPlayerWeeksV4,todayWeekRowV4,fantasyWeekStartV629}',ctx);
const a=ctx.api,tick=Date.parse('2026-12-26T18:00:00Z'),first=Date.parse('2026-12-21T12:00:00Z');
const p={id:'p',team:'LAL'},game=(id,date,opts={})=>({id,epoch:Date.parse(date),home:'LAL',away:'BOS',status:'scheduled',mu:30,model:true,...opts});
assert.equal(a.fantasyWeekStartV629(first-1),first-7*86400000);
assert.equal(a.fantasyWeekStartV629(first),first);
assert.equal(a.todayArenaDayV4(game('a','2026-12-22T03:00:00Z')).date,'2026-12-21');
assert.equal(a.todayArenaDayV4(game('a','2026-12-22T03:00:00Z')).weekday,0);
assert.equal(a.todayArenaDayV4(game('a','2026-12-22T06:00:00Z',{home:'PHX'})).date,'2026-12-21');
assert.equal(a.todayArenaDayV4(game('a','2026-12-22T06:00:00Z',{home:'BOS'})).date,'2026-12-22');
assert.equal(a.todayArenaDayV4(game('a','2026-12-22T06:00:00Z',{home:'XX'})),null);
const gs=[game('zero','2026-12-22T03:00:00Z',{status:'final'}),game('neg','2026-12-23T03:00:00Z',{status:'final'}),
 game('unknown','2026-12-24T03:00:00Z',{status:'final'}),game('out','2026-12-27T03:00:00Z',{out:true}),
 game('fallback','2026-12-27T06:00:00Z',{model:false}),game('next','2026-12-28T12:00:00Z'),
 game('after','2027-01-11T12:00:00Z')];
const actual=[{game_id:'zero',team:'LAL',played:true,fp:0},{game_id:'neg',team:'LAL',played:true,fp:-4},
 {game_id:'unknown',team:'XXX',played:true,fp:100}];
const ws=a.todayPlayerWeeksV4(p,tick,true,gs,actual);
assert.equal(ws.length,3);assert.equal(ws[0].entries.length,5);assert.equal(ws[1].entries.length,1);assert.equal(ws[2].entries.length,0);
assert.equal(ws[0].slots[0][0].fp,0);assert.equal(ws[0].slots[1][0].fp,-4);assert.equal(ws[0].slots[2][0].fp,null);
assert.equal(ws[0].slots[5].length,2);assert.equal(ws[0].slots[5][0].kind,'out');assert.equal(ws[0].slots[5][0].fp,0);
assert.equal(ws[0].slots[5][1].kind,'fallback');assert.equal(ws[0].forecast,15);assert.equal(ws[0].actual,null);assert.equal(ws[0].total,null);
assert.match(a.todayWeekRowV4(ws[0],false,tick),/>0\.0</);assert.match(a.todayWeekRowV4(ws[0],false,tick),/>-4\.0</);
assert.match(a.todayWeekRowV4(ws[0],false,tick),/>\?</);assert.match(a.todayWeekRowV4(ws[0],false,tick),/15\.0<sup>\*<\/sup>/);
assert.match(a.todayWeekRowV4(ws[0],true,tick),/today-fp-summary/);
assert.equal(a.todayGameFPV4(p,gs[3],tick,false,true,[]).fp,null);
assert.equal(a.todayGameFPV4(p,gs[0],tick,true,true,[...actual,actual[0]]).fp,null);
ctx.publicFeedValidated=false;assert.equal(a.todayGameFPV4(p,gs[0],tick,true,true,actual).fp,null);
ctx.calendarCoverage=()=>({ok:false});
assert.equal(a.todayPlayerWeeksV4(p,tick,true,gs,actual)[0].forecast,null);
console.log('PASS Today V4: arena days, Monday 15 MSK, half-open windows, double slots, exact actual 0/negative/unknown, OUT, fallback, stale and unverified gates');
