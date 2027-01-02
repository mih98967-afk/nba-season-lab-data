/* NBA Season Lab v6.2 - multi-slot, multi-week transfer decision assistant.
 * Pure, bounded beam-search; never accesses Firestore/Sports.ru or mutates inputs.
 * Prices at future dates and availability are scenarios, not facts.
 */
(function(root,factory){
 'use strict';
 const api=factory();
 if(typeof module==='object'&&module.exports)module.exports=api;
 root.NBAMultiPlanner=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 const DAY=86400000,HOUR=3600000;
 const fail=reason=>({ready:false,reason,routes:[],tested:0,eligible:0});
 const finite=x=>typeof x==='number'&&Number.isFinite(x);
 function mondayStart(epoch){
   if(!finite(epoch))return NaN;
   const d=new Date(epoch+3*HOUR);
   if(!finite(d.getTime()))return NaN;
   const day=(d.getUTCDay()+6)%7;
   d.setUTCHours(0,0,0,0);
   d.setUTCDate(d.getUTCDate()-day);
   return d.getTime()-3*HOUR;
 }
 function weekKey(epoch){
   const m=mondayStart(epoch-15*HOUR);
   return finite(m)?new Date(m+3*HOUR).toISOString().slice(0,10):null;
 }
 // Use the same Moscow reset as the quota guard. A shortened window is
 // selected on the KEEP baseline only, never because a route scores better.
 function selectHorizon(start,coverage,projectKeep,maxWeeks=3){
   if(!finite(start)||!Number.isInteger(maxWeeks)||maxWeeks<1||maxWeeks>3||
      typeof coverage!=='function'||typeof projectKeep!=='function')return null;
   const weekStart=mondayStart(start-15*HOUR)+15*HOUR;
   const rejected=[];
   for(let weeks=maxWeeks;weeks>=1;weeks--){
     const end=weekStart+weeks*7*DAY,days=(end-start)/DAY;
     if(!(days>0))continue;
     const check=coverage(start,days);
     if(!check?.ok){rejected.push({weeks,reason:check?.reason||'Календарь неполный'});continue;}
     if(!finite(projectKeep(start,end))){rejected.push({weeks,reason:'Нет полного прогноза KEEP'});continue;}
     return {start,end,days,weeks,maxWeeks,rejected};
   }
   return {start,end:null,days:null,weeks:0,maxWeeks,rejected};
 }
 function decisionMoments(start,end){
   const moments=new Set([start]);
   // Coarse decision points intentionally bound computation; not an exhaustive schedule search.
   for(const days of [2,4,7,10,14,17,21]){
     const d=new Date(start+days*DAY+3*HOUR);
     d.setUTCHours(15,0,0,0);
     const at=d.getTime()-3*HOUR;
     if(at>start+DAY&&at<end-DAY)moments.add(at);
   }
   // Preserve all primary weekly resets inside the horizon, including today.
   const resets=[];
   for(let at=mondayStart(start-15*HOUR)+7*DAY+15*HOUR;at<end;at+=7*DAY)
     if(at>start)resets.push(at);
   const mandatory=new Set([start,...resets]);
   return [...mandatory,...[...moments].filter(at=>!mandatory.has(at)).sort((a,b)=>a-b).slice(0,Math.max(0,10-mandatory.size))].sort((a,b)=>a-b);
 }
 function plan(options){
   const o=options||{};
   const {players,roster,candidates,existingDraft=[],nowEpoch,whenEpoch,
     horizonDays=21,horizonEnd=null,opportunityPenalty=4,maxMoves=3,
     priceOf,validateDraft,coverage,scorePlayer,project,
     isCandidateAvailable=()=>true,focusIds=[],maxRoutes=5}=o;
   const end=horizonEnd===null?whenEpoch+horizonDays*DAY:horizonEnd;
   const aligned=horizonEnd!==null&&finite(whenEpoch)&&finite(end)&&
     [1,2,3].some(w=>end===mondayStart(whenEpoch-15*HOUR)+15*HOUR+w*7*DAY)&&
     horizonDays===(end-whenEpoch)/DAY;
   if(!(horizonEnd===null?[7,14,21,28].includes(horizonDays):aligned)||![0,4,8].includes(opportunityPenalty)||
      ![1,2,3,4].includes(maxMoves))
     return fail('Горизонт: 7/14/21/28 дней; резерв: 0/4/8 FP; максимум новых ходов: 1–4');
   if(!finite(nowEpoch)||!finite(whenEpoch)||whenEpoch<nowEpoch-60000)
     return fail('Укажите актуальный момент начала анализа');
   if(!Array.isArray(roster)||roster.length!==10||new Set(roster).size!==10||!players||
      roster.some(id=>!players[id]))return fail('Для сравнения нужен корректный состав из 10 игроков');
   if(!Array.isArray(candidates)||!Array.isArray(existingDraft)||
      [priceOf,validateDraft,coverage,scorePlayer,project].some(x=>typeof x!=='function'))
     return fail('Не хватает данных о календаре, ценах или проверке состава');
   if(existingDraft.some(x=>!finite(x?.epoch)||x.epoch>whenEpoch))
     return fail('Сначала завершите хронологию существующего черновика; новые шаги должны быть позже');
   const covered=coverage(whenEpoch,horizonDays);
   if(!covered?.ok)return fail('Неполный календарь: '+(covered?.reason||'нет подтверждения'));
   const current=validateDraft(existingDraft);
   if(!current?.valid||!Array.isArray(current.roster)||current.roster.length!==10||
      !finite(current.cash)||current.cash<0)return fail('Текущий черновик некорректен');
   const starting=current.roster;
   const attention=new Set(focusIds.length?focusIds:starting);
   if(![...attention].some(id=>starting.includes(id)))return fail('Нет выбранных слотов для сравнения');
   const base=project(existingDraft,whenEpoch,end);
   if(!finite(base))return fail('Нет прогноза KEEP для всего выбранного периода');
   const moments=decisionMoments(whenEpoch,end);
   const scoreCache=new Map(),priceCache=new Map();
   function val(id,a,b=end){
     if(b<=a)return 0;
     const key=id+'|'+a+'|'+b;
     if(!scoreCache.has(key)){
       const raw=scorePlayer(id,a,b);
       // Missing forecast is not zero expected FP.
       scoreCache.set(key,finite(raw)?raw:NaN);
     }
     const number=scoreCache.get(key);
     return finite(number)?number:NaN;
   }
   function price(id){
     if(!priceCache.has(id)){
       const raw=priceOf(id);
       priceCache.set(id,raw==null||raw===''?NaN:Number(raw));
     }
     const p=priceCache.get(id);
     return finite(p)&&p>=0?p:NaN;
   }
   const catalog=[];
   for(const p of candidates){
     if(!p?.id||!players[p.id]||!players[p.id].forecast||!isCandidateAvailable(p.id))continue;
     if(!finite(price(p.id)))continue;
     catalog.push(p.id);
   }
   const positionLists=new Map();
   for(let k=0;k<moments.length;k++){
     for(const pos of ['PG','SG','SF','PF','C']){
       const matches=catalog.filter(id=>players[id].pos===pos);
       const scored=matches.map(id=>({id,score:val(id,moments[k]),price:price(id)}))
         .filter(x=>finite(x.score));
       const top=[...scored].sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id)).slice(0,7);
       const cheap=[...scored].sort((a,b)=>a.price-b.price||a.id.localeCompare(b.id)).slice(0,3);
       positionLists.set(k+'|'+pos,[...new Set([...top,...cheap].map(x=>x.id))]);
     }
   }
   const quota={...(current.used||{})};
   const origin=new Map(starting.map(id=>[id,id]));
   const starter={moves:[],roster:[...starting],origins:origin,cash:current.cash,
     weekCounts:quota,lastTimeIndex:0,approx:0,net:0,touched:[]};
   const allStates=[];
   let tested=0,eligible=0;
   function expanded(parent){
     const children=[];
     for(let k=parent.lastTimeIndex;k<moments.length;k++){
       const stamp=moments[k],week=weekKey(stamp);
       // Primary Mon 15:00 cap: prune definitely exhausted weeks before beam selection.
       // The final guard still checks uncertain history, prices and locks.
       if((parent.weekCounts[week]||0)>=3)continue;
       for(const out of parent.roster){
         const root=parent.origins.get(out);
         if(!attention.has(root))continue;
         const old=players[out],sell=price(out);
         if(!old||!finite(sell))continue;
         const oldScore=val(out,stamp);
         if(!finite(oldScore))continue;
         for(const into of positionLists.get(k+'|'+old.pos)||[]){
           if(parent.roster.includes(into))continue;
           const buy=price(into);
           if(!finite(buy)||parent.cash+sell-buy < -0.00001)continue;
           if(parent.roster.filter(id=>id!==out&&players[id].team===players[into].team).length>=2)continue;
           const lastSame=parent.moves.findLast(m=>m.root===root);
           if(lastSame&&lastSame.epoch===stamp)continue; // no same-slot ping-pong at one instant
           const delta=val(into,stamp)-oldScore;
           if(!finite(delta))continue;
           tested++;
           const roster2=[...parent.roster];roster2[roster2.indexOf(out)]=into;
           const origins2=new Map(parent.origins);origins2.delete(out);origins2.set(into,root);
           const weekly={...parent.weekCounts,[week]:(parent.weekCounts[week]||0)+1};
           const t={out,in_:into,epoch:stamp,sell,buy,root};
           const moves=[...parent.moves,t];
           const approx=parent.approx+delta;
           children.push({moves,roster:roster2,origins:origins2,
             cash:parent.cash+sell-buy,weekCounts:weekly,lastTimeIndex:k,
             approx,net:approx-opportunityPenalty*moves.length,
             touched:[...new Set([...parent.touched,root])]});
         }
       }
     }
     return children;
   }
   let beam=[starter];
   for(let depth=1;depth<=maxMoves;depth++){
     const next=beam.flatMap(expanded);
     if(!next.length)break;
     // Deterministic diversity: limit near-duplicates with the same origin+first time.
     next.sort((a,b)=>b.net-a.net||b.approx-a.approx||a.moves.length-b.moves.length||
       a.moves.map(m=>m.in_).join(',').localeCompare(b.moves.map(m=>m.in_).join(',')));
     const chosen=[],counts=new Map();
     for(const node of next){
       const key=node.moves[0].root+'|'+node.moves[0].epoch+'|'+node.moves.length;
       const seen=counts.get(key)||0;
       if(seen>=7)continue;
       counts.set(key,seen+1);
       chosen.push(node);
       if(chosen.length>=34)break;
     }
     allStates.push(...chosen);
     beam=chosen;
   }
   const valid=[];
   // Rerun authoritative guard before claiming eligibility. This catches
   // 30-minute locks, real confirmed transfers and all quota/roster conditions.
   // At most 34 retained nodes per depth (<=136); check ALL against the guard.
   const sorted=[...allStates].sort((a,b)=>b.net-a.net);
   for(const state of sorted){
     const moves=state.moves.map(({root,...m})=>m);
     const checked=validateDraft([...existingDraft,...moves]);
     if(!checked?.valid)continue;
     const projected=project([...existingDraft,...moves],whenEpoch,end);
     if(!finite(projected))continue;
     eligible++;
     const gain=projected-base;
     const net=gain-opportunityPenalty*moves.length;
     const categories=state.touched.length>1?'multi_slot':
       moves.length>1?'same_slot_chain':
       moves[0].epoch===whenEpoch?'now':'later';
     valid.push({kind:categories,moves,gain,net,
       usedByWeek:checked.used||{},
       alternateQuotaWeeks:checked.alternateQuotaWeeks||null,
       quotaResetVerified:checked.quotaResetVerified===true,
       cash:checked.cash,touched:state.touched.length,
       warnings:checked.warnings||[]});
   }
   valid.sort((a,b)=>b.net-a.net||b.gain-a.gain||a.moves.length-b.moves.length);
   const keep={kind:'keep',moves:[],gain:0,net:0,cash:current.cash,
     touched:0,usedByWeek:current.used||{},
     alternateQuotaWeeks:current.alternateQuotaWeeks||null,
     quotaResetVerified:current.quotaResetVerified===true,
     warnings:current.warnings||[]};
   const chosen=[];
   const seenSignature=new Set();
   function push(route){
     if(!route||chosen.length>=maxRoutes-1)return;
     const signature=route.moves.map(m=>m.out+'>'+m.in_+'@'+m.epoch).join('|');
     if(seenSignature.has(signature))return;
     seenSignature.add(signature);chosen.push(route);
   }
   // Show the trade-off between 1, 2 and 3+ moves, not four nearly
   // identical permutations of a greedy three-move recommendation.
   // Always reserve space for KEEP, strongest route, NOW and LATER where valid.
   push(valid[0]);
   push(valid.find(r=>r.moves.length===1&&r.kind==='now'));
   push(valid.find(r=>r.moves.length===1&&r.kind==='later'));
   for(const kind of ['multi_slot','same_slot_chain'])push(valid.find(r=>r.kind===kind));
   for(const count of [1,2,3,4])push(valid.find(r=>r.moves.length===count));
   for(const r of valid)push(r);
   const routes=[keep,...chosen].sort((a,b)=>b.net-a.net||a.moves.length-b.moves.length);
   const withWeeks=routes.map(route=>{
     const weeks=[];
     for(let t=whenEpoch;t<end;){
       // Half-open primary Sports.ru gameweek: Monday 15:00 MSK.
       const end15=mondayStart(t-15*HOUR)+7*DAY+15*HOUR;
       const b=Math.min(end,end15);
       if(b<=t)throw Error('Немонотонная московская неделя');
       const prev=project(existingDraft,t,b);
       const current=project([...existingDraft,...route.moves],t,b);
       const key15=weekKey(t);
       const used15=route.usedByWeek?.[key15];
       weeks.push({week:key15,startEpoch:t,endEpoch:b,
         gain:finite(prev)&&finite(current)?current-prev:null,
         used:finite(used15)?used15:null,
         quotaResetVerified:route.quotaResetVerified===true});
       t=b;
     }
     let samePairNow=null;
     if(route.kind==='later'&&route.moves.length===1){
       // Compare exactly the SAME pair on same horizon with same assumed
       // prices. The only difference is execution time, NOT observed gains.
       const alternative={...route.moves[0],epoch:whenEpoch};
       const check=validateDraft([...existingDraft,alternative]);
       if(!check?.valid){
         samePairNow={status:'not_comparable',
           reason:'Немедленная замена не проходит проверку состава, квоты или блокировки'};
       }else{
         const immediate=project([...existingDraft,alternative],whenEpoch,end);
         samePairNow=finite(immediate)
           ? {status:'comparable_scenario',
              gainNowFP:immediate-base,
              waitMinusNowFP:route.gain-(immediate-base),
              identicalPair:true,futurePricesAssumedUnchanged:true,
              resultIsConditionalForecastNotMeasuredBenefit:true}
           : {status:'not_comparable',
              reason:'Для этой пары нет прогноза немедленной замены'};
       }
     }
     return {...route,weeks,...(samePairNow?{samePairNow}:{})};
   });
   return {ready:true,start:whenEpoch,end,horizonDays,maxMoves,
     opportunityPenalty,baseline:base,moments:moments.length,
     tested,eligible,routes:withWeeks,
     coverage:covered.reason,kind:'bounded_scenario_not_validated',
     quotaResetVerified:false,
     disclaimer:'Игровая неделя: Пн 15:00 МСК; фактический остаток замен необходимо сверить на Sports.ru. Планы ограничены выбранными моментами и кандидатами. Сравнение сейчас/позже использует одинаковые гипотетические будущие цены и текущий прогноз, а не доказанную выгоду. Участие и разблокировка не гарантированы. Перед ходом проверьте реальный лимит Sports.ru. Резерв FP за ход — эвристика, не штраф Sports.ru.'};
 }
 return {plan,selectHorizon,decisionMoments,mondayStart,weekKey};
});
