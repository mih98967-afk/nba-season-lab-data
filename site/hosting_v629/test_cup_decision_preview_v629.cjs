'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const app=fs.readFileSync(__dirname+'/app.js','utf8');
const a=app.indexOf('function cupPreviewSpecV629('),b=app.indexOf('function cupPreviewPanelV629(',a);
assert(a>0&&b>a);
const context={};vm.createContext(context);vm.runInContext(app.slice(a,b),context);
const DAY=86400000,start=Date.parse('2026-11-30T13:00:00Z'),gapStart=Date.parse('2026-12-07T05:00:00Z'),gapEnd=Date.parse('2026-12-11T12:00:00Z');
const cover=(a,d)=>a+d*DAY<=gapStart?{ok:true}:{ok:false,knownFixturesUsable:true,unresolvedTeams:['SAS'],gapStart,gapEnd};
const safe=context.cupPreviewSpecV629(start,7,'safe',cover),assigned=context.cupPreviewSpecV629(start,14,'assigned',cover);
assert.equal(safe.end,gapStart);assert.equal(assigned.end,start+14*DAY);
assert.equal(context.cupPreviewSpecV629(start,7,'safe',()=>({ok:false})),null);
assert.equal(context.cupPreviewSpecV629(start,7,'assigned',()=>({ok:false,knownFixturesUsable:false})),null);
assert.equal(context.cupPreviewSpecV629(gapStart,7,'safe',cover),null);
const players={a:{team:'DEN'},b:{team:'SAS'},c:{team:'LAL'}};
const move={out:'a',in_:'b',epoch:start},other={out:'a',in_:'c',epoch:start};
assert.equal(context.cupPreviewMoveAllowedV629(move,safe,players),true);
assert.equal(context.cupPreviewMoveAllowedV629({...move,epoch:gapStart},safe,players),false);
assert.equal(context.cupPreviewMoveAllowedV629({...move,epoch:gapStart-1},assigned,players),false);
assert.equal(context.cupPreviewMoveAllowedV629({...move,epoch:gapEnd+12*3600000},assigned,players),true);
assert.equal(context.cupPreviewDeltaCoveredV629([move],safe,players),true);
assert.equal(context.cupPreviewDeltaCoveredV629([move],assigned,players),false);
assert.equal(context.cupPreviewDeltaCoveredV629([other],assigned,players),true);
let calls=0;
const engine={plan(o){calls++;assert.equal(o.horizonDays,7);assert.equal(o.coverage(start,7).ok,true);
 assert.equal(o.project([],start,start+7*DAY),-5);
 assert(Number.isNaN(o.scorePlayer('a',gapStart,gapStart+DAY)));
 assert.equal(o.validateDraft([{...other,epoch:gapStart}]).valid,false);
 return {ready:true,baseline:-5,tested:1,eligible:1,routes:[{kind:'now',moves:[move],gain:3,net:-1,cash:20}]};}};
const out=context.cupPreviewSearchV629({spec:safe,engine,roster:[],players,candidates:[],draft:[],tick:start,priceOf:()=>10,
 validateDraft:()=>({valid:true}),scorePlayer:(id,a,b)=>{assert(b<=gapStart);return 1;},project:(moves,a,b,partial)=>{assert(b<=gapStart);assert.equal(partial,false);return -5;},available:()=>true,focusIds:[],maxMoves:3,penalty:4});
assert.equal(calls,1);assert.equal(out.routes[0].deltaCovered,true);assert.equal(out.baseline,-5);assert.equal(out.end,undefined);assert.equal(out.horizonDays,undefined);
assert(app.includes('UI.cupPreview={spec,result,at:tick'));assert(!app.includes('UI.multiResult=UI.cupPreview'));
// Exercise the real immutable optimizer and transfer guard with an explicit
// synthetic ten-player roster, a beneficial immediate swap, and an uncertain club.
const engineReal=require('./multi_planner.js'),guard=require('./transfer_guard.js');
const pos=['PG','SG','SF','PF','C'],clubs=['DEN','LAL','BKN','CHA','CHI','CLE','GSW','HOU','IND','LAC'];
const roster=clubs.map((team,i)=>'r'+i);
const pp=Object.fromEntries(roster.map((id,i)=>[id,{id,team:clubs[i],pos:pos[Math.floor(i/2)],forecast:{}}]));
pp.x={id:'x',team:'SAS',pos:'PG',forecast:{}};pp.y={id:'y',team:'MIN',pos:'PG',forecast:{}};
const events=[{epoch:start+DAY,home:'DEN',away:'LAL'},{epoch:start+2*DAY,home:'SAS',away:'MIN'},{epoch:gapStart,home:'SAS',away:'MIN'}];
const owned=(moves,g)=>{let ids=roster.slice();for(const m of moves)if(m.epoch<=g.epoch-1800000){let i=ids.indexOf(m.out);if(i>=0)ids[i]=m.in_;}return ids;};
const value=(id,g)=>id==='x'?25:id==='y'?15:5;
const club=(id,g)=>[g.home,g.away].includes(pp[id].team);
const project=(moves,a,b)=>events.filter(g=>a<=g.epoch&&g.epoch<b).reduce((sum,g)=>sum+owned(moves,g).filter(id=>club(id,g)).reduce((v,id)=>v+value(id,g),0),0);
const scorePlayer=(id,a,b)=>events.filter(g=>a<=g.epoch&&g.epoch<b&&club(id,g)).reduce((s,g)=>s+value(id,g),0);
const sourceState=JSON.stringify({pp,roster,events});
const args={engine:engineReal,roster,players:pp,candidates:[pp.x,pp.y],draft:[],tick:start,priceOf:()=>100,
 validateDraft:moves=>guard.validate({players:pp,roster,cash:100,executed:[],draft:moves,games:events,nowEpoch:start,scheduleVerified:true}),
 scorePlayer,project,available:()=>true,focusIds:['r0'],maxMoves:1,penalty:0};
const exact=context.cupPreviewSearchV629({...args,spec:safe});
assert(exact.ready&&exact.eligible>0&&exact.routes.some(r=>r.kind==='now'&&r.moves[0]?.in_==='x'&&r.gain===20));
assert.equal(exact.baseline,10);
assert(exact.routes.every(r=>r.moves.every(m=>m.epoch<gapStart)));
const long=context.cupPreviewSearchV629({...args,spec:assigned});
assert(long.ready&&long.routes.some(r=>r.moves.some(m=>m.in_==='x')&&!r.deltaCovered));
assert.equal(JSON.stringify({pp,roster,events}),sourceState);
console.log('PASS certified Cup preview cutoff, real optimizer/guard, uncertainty lock guard, negative subtotal, read-only route isolation');

const htmlEscape=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const renderOpts={dateText:n=>new Date(n).toISOString(),round:(n,d=0)=>Number(n.toFixed(d)),esc:htmlEscape,modelFresh:false};
const model={spec:assigned,result:{ready:true,baseline:-5,tested:7,routes:[
 {kind:'now',gain:16,net:8,cash:100,moves:[other,{...other,epoch:start+DAY}],deltaCovered:false},
 {kind:'later',gain:-2,net:-6,cash:95,moves:[move],deltaCovered:true},
 {kind:'keep',gain:0,net:0,cash:90,moves:[],deltaCovered:true}
]}};
const snapshot=JSON.stringify(model);
const display=context.renderCupPreviewResultV629(model,{a:{name:'<unsafe>'},b:{name:'B'},c:{name:'C'}},renderOpts);
assert.equal(JSON.stringify(model),snapshot);
assert.equal((display.match(/data-cup-route="keep"/g)||[]).length,1);
assert(display.indexOf('Оставить состав')<display.indexOf('Заменить сейчас'));
assert.match(display,/-5 FP/);
assert.match(display,/\+16 FP/);
assert.match(display,/FP\/замена <b>\+8 FP/);
assert.match(display,/-2 FP/);
assert.match(display,/не итог периода и не нижняя граница/);
assert.match(display,/Прирост может измениться/);
assert.equal((display.match(/cup-route-coverage/g)||[]).length,1);
assert.match(display,/Резервные оценки/);
assert.match(display,/&lt;unsafe&gt;/);
assert.doesNotMatch(display,/<unsafe>|data-multi-apply|data-journal-freeze|NaN|undefined/);
const safeDisplay=context.renderCupPreviewResultV629({...model,spec:safe},{}, {...renderOpts,modelFresh:true});
assert.doesNotMatch(safeDisplay,/не итог периода|Прирост может измениться/);
assert.match(safeDisplay,/Матчевые и резервные оценки/);
const keepOnly=context.renderCupPreviewResultV629({...model,result:{...model.result,routes:[model.result.routes[2]]}},{},renderOpts);
assert.match(keepOnly,/Нет сопоставимых замен/);
console.log('PASS compact Cup presentation, shared KEEP baseline, signed per-move gain, reserve, uncertainty, no state mutation');
