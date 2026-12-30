'use strict';
// Research-only: independent fixed-week comparison. No mutation, network,
// account integration, model fitting, or replacement of the frozen planner.
const DAY=86400000, HALF=1800000, HOUR=3600000, WEEK=7*DAY;
const finite=Number.isFinite;
function weekStart(t){
 if(!finite(t))return NaN;
 // Monday 15:00 MSK = Monday 12:00 UTC (Moscow UTC+3).
 const d=new Date(t-12*HOUR);
 return Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate())+12*HOUR-((d.getUTCDay()+6)%7)*DAY;
}
function weekKey(t){return new Date(weekStart(t)).toISOString().slice(0,10);}
function windows(tick){
 const first=weekStart(tick);
 if(!finite(first))return [];
 return Array.from({length:3},(_,i)=>({key:weekKey(first+i*WEEK),calendarStart:first+i*WEEK,start:Math.max(tick,first+i*WEEK),end:first+(i+1)*WEEK}));
}
const fail=(reason,extra={})=>({ready:false,reason,...extra});
function compare(o={}){
 const {tick,roster,players,games,candidates,forecast,coverage,validateDraft,priceOf,
  ownDraft=[],quotaKnown=false,available=()=>true,penalty=0,beamWidth=12,top=5,cheap=2,
  maxMoves=9,maxChecks=2400,diverse=true,moments:requestedMoments}=o;
 const spans=windows(tick),end=spans[2]?.end;
 if(!spans.length||!Array.isArray(roster)||roster.length!==10||new Set(roster).size!==10||
    !players||roster.some(id=>!players[id]?.team||!players[id]?.pos)||
    !Array.isArray(games)||!Array.isArray(candidates)||!Array.isArray(ownDraft)||(requestedMoments!==undefined&&!Array.isArray(requestedMoments))||
    [forecast,coverage,validateDraft,priceOf,available].some(f=>typeof f!=='function')||
    !finite(penalty)||penalty<0||![beamWidth,top,cheap,maxMoves,maxChecks].every(Number.isInteger)||
    beamWidth<1||top<1||cheap<0||maxMoves<0||maxMoves>9||maxChecks<1)return fail('invalid_input');
 if(!quotaKnown)return fail('current_quota_not_confirmed');
 if(spans.some(w=>coverage(w.start,w.end)?.ok!==true))return fail('incomplete_calendar');
 const relevant=games.filter(g=>finite(g?.epoch)&&g.epoch>=tick&&g.epoch<end&&!['final','canceled','cancelled'].includes(g.status))
   .sort((a,b)=>a.epoch-b.epoch||String(a.id).localeCompare(String(b.id)));
 const keys=new Set();
 for(const g of relevant){
  if(typeof g.id!=='string'||!g.id||keys.has(g.id)||!g.home||!g.away||g.home===g.away)return fail('ambiguous_game_identity');
  keys.add(g.id);
 }
 const events=new Map(),cache=new Map();
 for(const g of relevant){
  for(const team of [g.home,g.away]){
   if(!events.has(team))events.set(team,[]);
   events.get(team).push(g);
  }
 }
 function get(id,g){
  const key=id+'|'+g.id;if(cache.has(key))return cache.get(key);
  const f=forecast(id,g),v=finite(f?.fp)&&['model','fallback'].includes(f.source)?{fp:f.fp,source:f.source}:null;
  cache.set(key,v);return v;
 }
 function score(moves){
  const values=spans.map(w=>({...w,fp:0,model:0,fallback:0,missing:0,moves:0}));
  for(const t of moves){
   const w=values.find(w=>t.epoch>=w.start&&t.epoch<w.end);
   if(!w)return null;w.moves++;
  }
  const own=roster.slice(),ordered=[...moves];let k=0;
  // Ownership at lock, not at tipoff. Locks are monotone with sorted tipoffs.
  for(const g of relevant){
   while(k<ordered.length&&ordered[k].epoch<=g.epoch-HALF){
    const m=ordered[k++],idx=own.indexOf(m.out);
    if(idx<0||own.includes(m.in_))return null;own[idx]=m.in_;
   }
   const w=values.find(w=>g.epoch>=w.start&&g.epoch<w.end);
   for(const id of own){
    const p=players[id];if(!p)return null;
    if(p.team!==g.home&&p.team!==g.away)continue;
    const v=get(id,g);if(!v)w.missing++;else {w.fp+=v.fp;w[v.source]++;}
   }
  }
  for(const w of values)if(w.missing)w.fp=null;
  return {weeks:values,total:values.every(w=>finite(w.fp))?values.reduce((n,w)=>n+w.fp,0):null,
   moves:moves.length,route:moves.map(m=>({...m}))};
 }
 function checked(moves){
  const c=validateDraft(moves);
  if(c?.valid!==true||!finite(c.cash)||c.cash<0||!Array.isArray(c.roster)||c.roster.length!==10||
     new Set(c.roster).size!==10||c.roster.some(id=>!players[id])||
     !c.quotaUpperBounds?.monday15)return null;
  const upper=c.quotaUpperBounds.monday15;
  for(const w of spans){const v=upper[w.key]??0;if(!Number.isInteger(v)||v<0||v>3)return null;}
  return {cash:c.cash,roster:c.roster.slice(),upper:{...upper},warnings:[...(c.warnings||[])]};
 }
 const init=checked([]);
 if(!init||init.roster.some(id=>!roster.includes(id)))return fail('initial_state_not_validated');
 const keep=score([]);
 if(!keep||!finite(keep.total))return fail('incomplete_keep_forecast',{keep});
 const myOutside=ownDraft.filter(m=>finite(m?.epoch)&&m.epoch>=end).length;
 let ownPlan=null,ownReason=null;
 if(ownDraft.some(m=>!finite(m?.epoch)||m.epoch<tick))ownReason='invalid_or_past_draft_time';
 else{
  const prefix=ownDraft.filter(m=>m.epoch<end).map(m=>({...m})).sort((a,b)=>a.epoch-b.epoch);
  const c=checked(prefix);
  if(!c)ownReason='draft_failed_validation';
  else {ownPlan=score(prefix);if(!ownPlan||!finite(ownPlan.total))ownReason='draft_forecast_incomplete';
   if(ownPlan){ownPlan.quota=spans.map(w=>3-(c.upper[w.key]??0));ownPlan.warnings=c.warnings;}}
 }
 keep.quota=spans.map(w=>3-(init.upper[w.key]??0));keep.cash=init.cash;
 const capacity=spans.reduce((n,w)=>n+3-(init.upper[w.key]??0),0),depths=Math.min(maxMoves,capacity);
 // Explicit finite decision grid; not a claim that these are the only possible times.
 const defaultMoments=[tick,...spans.slice(1).map(w=>w.start)];
 for(let t=spans[0].calendarStart;t<end;t+=DAY)if(t>=tick)defaultMoments.push(t);
 const moments=[...new Set(requestedMoments??defaultMoments)].filter(t=>finite(t)&&t>=tick&&t<end).sort((a,b)=>a-b);
 if(!moments.length)return fail('no_decision_moments',{keep,ownPlan});
 const money=new Map(),remaining=new Map();
 const price=id=>{if(!money.has(id)){const v=priceOf(id);money.set(id,finite(v)&&v>=0?v:null);}return money.get(id);};
 function rest(id,t){
  const key=id+'|'+t;if(remaining.has(key))return remaining.get(key);
  const p=players[id];let sum=0;
  for(const g of events.get(p?.team)||[]){if(g.epoch-HALF<t)continue;const v=get(id,g);if(!v){sum=null;break;}sum+=v.fp;}
  remaining.set(key,sum);return sum;
 }
 const ids=[...new Set(candidates)].filter(id=>players[id]?.team&&players[id]?.pos&&available(id)===true&&finite(price(id)));
 const lists=new Map();
 for(const t of moments)for(const pos of new Set(roster.map(id=>players[id].pos))){
  const v=ids.filter(id=>players[id].pos===pos).map(id=>({id,fp:rest(id,t),price:price(id)})).filter(x=>finite(x.fp));
  lists.set(t+'|'+pos,[...new Set([...v.sort((a,b)=>b.fp-a.fp||a.id.localeCompare(b.id)).slice(0,top),
    ...v.sort((a,b)=>a.price-b.price||b.fp-a.fp||a.id.localeCompare(b.id)).slice(0,cheap)].map(x=>x.id))]);
 }
 const stats={proposed:0,guardRejected:0,guardChecks:0,feasible:0,beamRetained:0,budgetExhausted:false,depthsReached:0};
 const signature=moves=>moves.map(m=>m.epoch+':'+m.out+'>'+m.in_).join('|');
 const rank=(a,b)=>b.net-a.net||b.total-a.total||a.moves.length-b.moves.length||signature(a.moves).localeCompare(signature(b.moves));
 let beam=[{moves:[],state:init,total:keep.total,net:keep.total,last:tick}],best=beam[0];
 for(let depth=1;depth<=depths;depth++){
  const possible=new Map();
  for(const parent of beam)for(const t of moments){
   if(t<parent.last||(parent.state.upper[weekKey(t)]??0)>=3)continue;
   for(const out of parent.state.roster){
    const old=players[out],sell=price(out),oldFP=rest(out,t);
    if(!finite(sell)||!finite(oldFP))continue;
    // Avoid same-instant ping-pong of a newly purchased player.
    if(parent.moves.some(m=>m.epoch===t&&m.in_===out))continue;
    for(const into of lists.get(t+'|'+old.pos)||[]){
     const buy=price(into),newFP=rest(into,t);
     if(parent.state.roster.includes(into)||!finite(buy)||parent.state.cash+sell-buy<0||!finite(newFP)||
       parent.state.roster.filter(id=>id!==out&&players[id].team===players[into].team).length>=2)continue;
     const moves=[...parent.moves,{out,in_:into,epoch:t,sell,buy}],total=parent.total+newFP-oldFP;
     const node={moves,total,net:total-penalty*moves.length,last:t};
     const key=signature(moves);if(!possible.has(key)){possible.set(key,node);stats.proposed++;}
    }
   }
  }
  if(!possible.size)break;
  const budget=Math.max(1,Math.floor((maxChecks-stats.guardChecks)/(depths-depth+1)));
  let checkedNow=0;const next=[],seen=new Set();
  const ordered=[...possible.values()].sort(rank);
  const exhausted=()=>stats.guardChecks>=maxChecks||checkedNow>=budget;
  const group=n=>weekKey(n.last);
  function accept(node){
   const key=signature(node.moves);
   if(seen.has(key))return false;
   if(exhausted()){stats.budgetExhausted=true;return false;}
   seen.add(key);stats.guardChecks++;checkedNow++;
   const state=checked(node.moves);if(!state){stats.guardRejected++;return false;}
   // Feasibility BEFORE beam selection. A rejected high-score route cannot occupy a beam slot.
   const exact=score(node.moves);
   if(!exact||!finite(exact.total)||Math.abs(exact.total-node.total)>1e-6){stats.guardRejected++;return false;}
   const valid={...node,state,total:exact.total,net:exact.total-penalty*node.moves.length};
   stats.feasible++;next.push(valid);if(rank(valid,best)<0)best=valid;
   return true;
  }
  // A purely global beam can drop every early-week partial route in favor of
  // high immediate totals late in the horizon. Reserve a small quota of
  // validated nodes per last-action fantasy week, then fill globally.
  if(diverse&&beamWidth>=6){
   const perGroup=Math.max(1,Math.floor(beamWidth/6));
   for(const w of spans){
    let count=0;
    for(const node of ordered){
     if(group(node)!==w.key)continue;
     if(exhausted()){stats.budgetExhausted=true;break;}
     if(accept(node)&&++count>=perGroup)break;
    }
   }
  }
  for(const node of ordered){
   if(next.length>=beamWidth)break;
   if(exhausted()){stats.budgetExhausted=true;break;}
   accept(node);
  }
  if(!next.length)break;
  stats.depthsReached=depth;stats.beamRetained+=next.length;beam=next.sort(rank);
 }
 const bestPlan=score(best.moves);
 bestPlan.quota=spans.map(w=>3-(best.state.upper[w.key]??0));bestPlan.cash=best.state.cash;bestPlan.warnings=best.state.warnings;
 bestPlan.net=best.net;bestPlan.gain=best.total-keep.total;
 let cumOwn=0,cumBest=0;
 const comparison=spans.map((w,i)=>{
  const k=keep.weeks[i].fp,m=ownPlan?.weeks[i]?.fp??null,b=bestPlan.weeks[i].fp;
  cumOwn=finite(cumOwn)&&finite(m)?cumOwn+m-k:null;cumBest+=b-k;
  return {...w,keep:k,my:m,best:b,myGain:finite(m)?m-k:null,bestGain:b-k,cumOwn,cumBest};
 });
 return {ready:true,status:'research_only_not_deployed',tick,end,spans,keep,ownPlan,ownReason,myOutside,bestPlan,comparison,
  stats,settings:{penalty,maxMoves:depths,beamWidth,top,cheap,maxChecks,diverse,moments:moments.length},
  limits:['Bounded candidate and decision-time search; not global optimum.','FP are expected values, not Sports.ru credits or calibrated joint intervals.','Future prices, locks and remaining quota require platform verification.','No inference or transaction engine modified.']};
}
module.exports={weekStart,weekKey,windows,compare};
