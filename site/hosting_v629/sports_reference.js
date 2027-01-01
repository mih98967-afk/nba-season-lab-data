(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;root.NBASportsReference=api;})(typeof globalThis!=='undefined'?globalThis:this,function(){
'use strict';
const KEY='nba-season-lab-local-sports-reference-v3';
const obj=x=>x&&typeof x==='object'&&!Array.isArray(x);
const iso=x=>typeof x==='string'&&/^202[67]-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(x)&&Number.isFinite(Date.parse(x))&&new Date(Date.parse(x)).toISOString().replace('.000','')===x;
const integer=(x,min,max)=>Number.isSafeInteger(x)&&x>=min&&x<=max;
const safeKey=x=>typeof x==='string'&&/^[a-zA-Z0-9_-]{1,80}$/.test(x)&&!['__proto__','constructor','prototype'].includes(x);
const hash=(x,n)=>typeof x==='string'&&new RegExp('^[a-f0-9]{'+n+'}$').test(x);
const fail=()=>{throw Error('Некорректный или несовместимый срез Sports.ru');};
const textValue=(x,max)=>typeof x==='string'&&x.trim()===x&&x.length>0&&x.length<=max&&!/[\u0000-\u001f\u007f]/.test(x);
const nameKey=x=>String(x||'').normalize('NFKD').toLocaleLowerCase('en-US').replace(/[^\p{L}\p{N}]/gu,'');
const fpValue=x=>x===null||integer(x,-200,250);
const archiveClock=x=>typeof x==='string'&&/^202[67]-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/.test(x)&&Number.isFinite(Date.parse(x));
const auditLabel=a=>a?`ESPN: ${a.espn_fp===null?'н/д':a.espn_fp} · NBA архив: ${a.archive_fp===null?'н/д':a.archive_fp}`:'';
function candidateFp(ref,c,g){const e=c?.events?.[g?.id],f=ref?.final_games?.[g?.id];return e&&f&&g.status==='final'&&g.utc===f.utc&&g.home===f.home&&g.away===f.away?e:null;}

// Migrate a validated v4/v5 browser-local candidate into a new identity-only
// catalog row. No prices or FP leave the browser; no owner state is altered.
function migrateCandidates(raw,catalog,originalTeams){
 const additions=catalog.filter(p=>p.catalog_extension),eligible=additions.filter(p=>raw?.market_candidates?.[p.nba_id]);
 if(!eligible.length)return raw;
 // Independently validate the old payload before interpreting any candidate fields.
 const legacy=catalog.filter(p=>!p.catalog_extension);
 const prior=validate(raw,legacy,originalTeams),next=JSON.parse(JSON.stringify(prior));
 for(const p of eligible){
  const c=prior.market_candidates[p.nba_id];
  if(!c||c.catalog_id!==null||c.identity_level!=='dual_source'||c.sequence_level!=='anchor_corroborated_candidate'||c.name!==p.name||c.english!==p.english||c.pos!==p.pos||c.team!==originalTeams[p.id]||next.players[p.id])fail();
  const seed=c.price-c.pts,events=Object.entries(c.events);if(!integer(seed,1,20000)||!events.length||events.reduce((sum,[,e])=>sum+e.fp,0)!==c.pts)fail();
  next.players[p.id]={name:p.name,pos:p.pos,base_team:originalTeams[p.id],sports_team:c.team,start_price:seed,price:c.price,pts:c.pts,status:'dated_quote'};
  next.events[p.id]=Object.fromEntries(events.map(([gid,e])=>[gid,{utc:e.utc,team:c.team,fp:e.fp}]));
  const reviews=events.filter(([,e])=>e.archive_fp!==e.fp);if(reviews.length)next.score_review[p.id]=Object.fromEntries(reviews.map(([gid,e])=>[gid,{espn_fp:null,archive_fp:e.archive_fp}]));
  delete next.market_candidates[p.nba_id];if(next.candidate_forecasts)delete next.candidate_forecasts.players[p.nba_id];
 }
 return next;
}
function validate(raw,catalog,originalTeams){
 raw=migrateCandidates(raw,catalog,originalTeams);
 if(!obj(raw)||![3,4,5].includes(raw.schema_version)||raw.kind!=='sportsru_reference'||raw.season!=='2026/27'||!hash(raw.source_sha256,64)||!hash(raw.nba_reference_blob,40)||
  typeof raw.observed_label!=='string'||!raw.observed_label.trim()||raw.observed_label.length>160||!iso(raw.last_final_utc)||!obj(raw.players)||!obj(raw.events)||!obj(raw.final_games))fail();
 const byId=new Map(catalog.map(p=>[p.id,p]));if(byId.size!==catalog.length)fail();
 const knownTeams=new Set(Object.values(originalTeams));const players=Object.create(null),events=Object.create(null),finalGames=Object.create(null);let quoteCount=0,eventCount=0;
 const finals=Object.entries(raw.final_games);
 if(!finals.length||finals.length>1230)fail();
 let last='';
 for(const [gid,g] of finals){
  if(!safeKey(gid)||!obj(g)||!iso(g.utc)||!knownTeams.has(g.home)||!knownTeams.has(g.away)||g.home===g.away)fail();
  finalGames[gid]=Object.freeze({utc:g.utc,home:g.home,away:g.away});if(g.utc>last)last=g.utc;
 }
 if(last!==raw.last_final_utc)fail();
 for(const [id,q] of Object.entries(raw.players)){
  const p=byId.get(id);if(!safeKey(id)||!p||!obj(q)||q.name!==p.name||q.pos!==p.pos||q.base_team!==originalTeams[id]||(p.catalog_extension?(!integer(q.start_price,1,20000)||q.status!=='dated_quote'||q.sports_team!==originalTeams[id]):q.start_price!==p.start_price)||
   !knownTeams.has(q.sports_team)||!integer(q.price,0,20000)||!integer(q.pts,-10000,20000)||!['dated_quote','team_conflict','zero_quote'].includes(q.status)||
   (q.status==='zero_quote')!==(q.price===0)||(q.price>0&&q.price!==q.start_price+q.pts))fail();
  players[id]=Object.freeze({name:q.name,pos:q.pos,base_team:q.base_team,start_price:q.start_price,sports_team:q.sports_team,price:q.price,pts:q.pts,status:q.status});
  if(q.status==='dated_quote')quoteCount++;
 }
 if(!quoteCount)fail();
 for(const [id,byGame] of Object.entries(raw.events)){
  const q=players[id];if(!q||q.status!=='dated_quote'||!obj(byGame))fail();
  const v=Object.create(null);
  for(const [gid,e] of Object.entries(byGame)){
   const g=finalGames[gid];if(!safeKey(gid)||!obj(e)||!g||e.utc!==g.utc||e.team!==q.sports_team||(e.team!==g.home&&e.team!==g.away)||!integer(e.fp,-200,250))fail();
   v[gid]=Object.freeze({utc:e.utc,team:e.team,fp:e.fp});eventCount++;
   if(eventCount>50000)fail();
  }events[id]=Object.freeze(v);
 }
 for(const [id,q] of Object.entries(players))if(byId.get(id)?.catalog_extension){
  const es=Object.values(events[id]||{});if(!es.length||es.reduce((sum,e)=>sum+e.fp,0)!==q.pts)fail();
 }
 const candidates=Object.create(null),scoreReview=Object.create(null);let candidateEventCount=0,reviewCount=0;
 let evidence=null;
 if(raw.schema_version>=4){
  if(!obj(raw.archive_evidence)||!hash(raw.archive_evidence.sha256,64)||!archiveClock(raw.archive_evidence.captured_at_utc)||!obj(raw.market_candidates)||!obj(raw.score_review)||Object.keys(raw.market_candidates).length>250)fail();
  evidence=Object.freeze({sha256:raw.archive_evidence.sha256,captured_at_utc:raw.archive_evidence.captured_at_utc});
  const names=new Set(),linked=new Set(),baseEnglish=new Set(catalog.map(p=>nameKey(p.english)).filter(Boolean));
  for(const [nba,c] of Object.entries(raw.market_candidates)){
   if(!/^[1-9]\d{0,11}$/.test(nba)||!obj(c)||!textValue(c.name,80)||!textValue(c.english,100)||!['PG','SG','SF','PF','C'].includes(c.pos)||!knownTeams.has(c.team)||!integer(c.price,1,20000)||!integer(c.pts,-10000,20000)||!['dual_source','historical_only'].includes(c.identity_level)||!['anchor_corroborated_candidate','historical_team_transition_or_unknown','sequence_length_conflict','weak_or_unanchored_candidate','sequence_total_conflict'].includes(c.sequence_level)||!obj(c.events))fail();
   const key=nameKey(c.name)+'|'+c.pos,eng=nameKey(c.english);if(!eng||names.has(key)||names.has('eng:'+eng)||baseEnglish.has(eng))fail();names.add(key);names.add('eng:'+eng);
   const cid=c.catalog_id;
   if(cid!==null){const b=byId.get(cid);if(!safeKey(cid)||!b||players[cid]||linked.has(cid)||b.pos!==c.pos)fail();linked.add(cid);}
   const ev=Object.create(null);
   for(const [gid,e] of Object.entries(c.events)){
    const g=finalGames[gid];if(c.sequence_level!=='anchor_corroborated_candidate'||!g||!obj(e)||e.utc!==g.utc||(c.team!==g.home&&c.team!==g.away)||!integer(e.fp,-200,250)||!fpValue(e.archive_fp))fail();
    ev[gid]=Object.freeze({utc:e.utc,fp:e.fp,archive_fp:e.archive_fp});if(++candidateEventCount>15000)fail();
   }
   candidates[nba]=Object.freeze({nba_id:nba,name:c.name,english:c.english,pos:c.pos,team:c.team,price:c.price,pts:c.pts,catalog_id:cid,identity_level:c.identity_level,sequence_level:c.sequence_level,events:Object.freeze(ev)});
  }
  for(const [id,rows] of Object.entries(raw.score_review)){
   if(!events[id]||!obj(rows))fail();const out=Object.create(null);
   for(const [gid,a] of Object.entries(rows)){
    if(!events[id][gid]||!obj(a)||!fpValue(a.espn_fp)||!fpValue(a.archive_fp))fail();
    out[gid]=Object.freeze({espn_fp:a.espn_fp,archive_fp:a.archive_fp});if(++reviewCount>eventCount)fail();
   }scoreReview[id]=Object.freeze(out);
  }
 }
 let projection=null;
 if(raw.schema_version===5){
  const f=raw.candidate_forecasts, e=f?.evidence;
  if(!obj(f)||!obj(e)||!obj(f.players)||!archiveClock(e.issued_at_utc)||!archiveClock(e.valid_until_utc)||!archiveClock(e.core_source_capture_completed_at_utc)||
    !hash(e.source_manifest_sha256,64)||!hash(e.model_manifest_sha256,64)||!hash(e.full_research_sha256,64)||
    Date.parse(e.core_source_capture_completed_at_utc)>Date.parse(e.issued_at_utc)||
    Date.parse(e.valid_until_utc)-Date.parse(e.issued_at_utc)!==86400000||Object.keys(f.players).length>250)fail();
  const out=Object.create(null);let count=0;
  for(const [id,rows] of Object.entries(f.players)){
   const c=candidates[id];if(!c||c.catalog_id!==null||c.identity_level!=='dual_source'||c.sequence_level!=='anchor_corroborated_candidate'||!Array.isArray(rows)||!rows.length||rows.length>35)fail();
   const seen=new Set();out[id]=Object.freeze(rows.map(r=>{
    if(!obj(r)||!safeKey(r.game_id)||seen.has(r.game_id)||!iso(r.game_utc)||!iso(r.lock_utc)||Date.parse(r.game_utc)-Date.parse(r.lock_utc)!==1800000||Date.parse(r.lock_utc)<=Date.parse(e.issued_at_utc)||!knownTeams.has(r.opponent)||r.opponent===c.team||typeof r.home!=='boolean'||
      !Number.isFinite(r.p_play)||r.p_play<0||r.p_play>1||!Number.isFinite(r.mean_if_play)||!Number.isFinite(r.expected_fp)||Math.abs(r.expected_fp-r.p_play*r.mean_if_play)>1e-6||
      !['near_latest','long_latest'].includes(r.model_id)||!['exact_lead','audited_lead_bucket','provisional_lead_bucket'].includes(r.support)||r.eligible_for_decision!==false)fail();
    seen.add(r.game_id);if(++count>5000)fail();
    return Object.freeze({game_id:r.game_id,game_utc:r.game_utc,lock_utc:r.lock_utc,opponent:r.opponent,home:r.home,p_play:r.p_play,mean_if_play:r.mean_if_play,expected_fp:r.expected_fp,model_id:r.model_id,support:r.support,eligible_for_decision:false});
   }));
  }
  projection=Object.freeze({evidence:Object.freeze({issued_at_utc:e.issued_at_utc,valid_until_utc:e.valid_until_utc,core_source_capture_completed_at_utc:e.core_source_capture_completed_at_utc,source_manifest_sha256:e.source_manifest_sha256,model_manifest_sha256:e.model_manifest_sha256,full_research_sha256:e.full_research_sha256}),players:Object.freeze(out)});
 }
 return Object.freeze({schema_version:raw.schema_version,kind:raw.kind,season:raw.season,source_sha256:raw.source_sha256,observed_label:raw.observed_label,nba_reference_blob:raw.nba_reference_blob,last_final_utc:raw.last_final_utc,final_games:Object.freeze(finalGames),players:Object.freeze(players),events:Object.freeze(events),quoteCount,eventCount,...(evidence?{archive_evidence:evidence,market_candidates:Object.freeze(candidates),score_review:Object.freeze(scoreReview),candidateCount:Object.keys(candidates).length,candidateEventCount,reviewCount}:{}),...(projection?{candidate_forecasts:projection}:{})});
}
// A snapshot is evidence of a dated quote, not live Sports.ru confirmation.
// Keep a usable provisional value unless identity/availability is actually unresolved.
function price(ref,p,manual,estimated,finals,feedReady=false,rows=[]){
 const validPrice=x=>integer(x,1,20000);
 const manualValue=obj(manual)?manual.value:manual;
 const hasManual=manualValue!==null&&manualValue!==undefined&&manualValue!==''&&validPrice(Number(manualValue));
 const result=(value,source,kind,extra={})=>({value,source,kind,confirmed:false,...extra});
 if(!p)return result(NaN,'Игрок не найден','blocked');
 if(!ref){
  if(p.catalog_extension)return result(NaN,'Нет цены Sports.ru','blocked');
  return hasManual?result(Number(manualValue),'Ручная цена · сверить','manual'):result(validPrice(estimated)?estimated:NaN,'NBA · оценка','estimated');
 }
 const q=ref.players[p.id],blocked=(source)=>result(NaN,source,'blocked',{reference:q?.price??null});
 if(!q)return blocked('Нет цены Sports.ru');
 if(q.status==='zero_quote')return blocked('Нулевая цена · нужна сверка');
 if(q.status!=='dated_quote'||q.sports_team!==p.team)return blocked('Клуб не подтверждён');
 const extra={reference:q.price,observed_label:ref.observed_label};
 const last=reason=>result(q.price,'Sports.ru · последняя цена','last_known',{...extra,reason});
 // Legacy manual numbers have no observation timestamp. Do not call them current.
 if(hasManual&&obj(manual)&&manual.reference===ref.source_sha256&&Number(manualValue)!==q.price)return result(Number(manualValue),'Ручная цена · сверить','manual',{...extra,reason:'Ручная цена отличается от среза'});
 if(!feedReady)return last('NBA-фид не подтверждён');
 const current=new Map((finals||[]).filter(g=>g.status==='final').map(g=>[g.id,g]));
 const same=(a,b)=>a&&b&&a.utc===b.utc&&a.home===b.home&&a.away===b.away;
 const relevant=g=>g.home===p.team||g.away===p.team;
 for(const [id,g] of Object.entries(ref.final_games))if(relevant(g)&&!same(g,current.get(id)))return last('NBA-фид отстаёт или матч уточнён');
 const newer=[];
 for(const [id,g] of current)if(relevant(g)&&!same(g,ref.final_games[id])){
  if(ref.final_games[id]||!iso(g.utc)||g.utc<=ref.last_final_utc)return last('Новый или уточнённый старый матч');
  newer.push(g);
 }
 if(!newer.length)return result(q.price,'Sports.ru · срез','dated',extra);
 let delta=0;
 for(const g of newer){
  const match=(rows||[]).filter(r=>r.id===p.id&&r.game_id===g.id);
  // No missing rows as zero; a played row must match the exact game and team.
  if(match.length!==1||match[0].team!==p.team||match[0].utc!==g.utc||match[0].played!==true||
     !(match[0].minutes>0)||!integer(match[0].fp,-200,250))return last('Не все новые FP подтверждены');
  delta+=match[0].fp;
 }
 const value=q.price+delta;
 return validPrice(value)?result(value,'Sports.ru + NBA · расчётная','estimated',{...extra,delta,reason:'Новые NBA FP; цена площадки не проверена'}):last('Расчёт за пределами допустимой цены');
}
// Scenario inputs cannot silently override accepted quotes; change the manual
// value explicitly in the player card instead. All non-blocked modes are provisional.
function scenarioPrice(hasReference,quote,entered){
 const actual=quote?.value;
 if(!hasReference)return entered==null?actual:entered;
 if(!integer(actual,1,20000)||!['dated','estimated','manual','last_known'].includes(quote.kind))return NaN;
 return entered==null||entered===actual?actual:NaN;
}
function planningPriceCheck(hasReference,roster,draft,quoteOf){
 if(!hasReference)return {ready:true,estimated:true,rosterBlocked:[],draftBlocked:[]};
 const valid=(id,entered)=>Number.isFinite(scenarioPrice(true,quoteOf(id),entered));
 const rosterBlocked=roster.filter(id=>!valid(id,null));
 const draftBlocked=draft.map((m,i)=>valid(m.out,m.sell)&&valid(m.in_,m.buy)&&Number.isFinite(m.sell)&&Number.isFinite(m.buy)?null:i).filter(i=>i!==null);
 const involved=[...new Set([...roster,...draft.flatMap(m=>[m.out,m.in_])])];
 return {ready:!rosterBlocked.length&&!draftBlocked.length,estimated:involved.some(id=>quoteOf(id)?.kind!=='dated'),rosterBlocked,draftBlocked};
}
function fp(ref,p,g){
 const e=ref?.events?.[p?.id]?.[g?.id],original=ref?.final_games?.[g?.id];if(!e||!original||g.status!=='final'||e.utc!==g.utc||original.home!==g.home||original.away!==g.away||(e.team!==g.home&&e.team!==g.away))return null;
 return e.fp;
}
function fpAudit(ref,p,g){return fp(ref,p,g)===null?null:ref?.score_review?.[p.id]?.[g.id]??null;}
function candidateForecasts(ref,c,games,feed,tick,ready){
 const f=ref?.candidate_forecasts,e=f?.evidence,rows=f?.players?.[c?.nba_id];
 if(!rows)return {status:'absent',rows:[]};
 if(!ready||!Number.isFinite(tick)||tick<Date.parse(e.issued_at_utc)||tick>=Date.parse(e.valid_until_utc)||!feed||feed.status!=='ready'||feed.source_quality?.fresh!==true||
    ['issued_at_utc','valid_until_utc','core_source_capture_completed_at_utc','source_manifest_sha256','model_manifest_sha256'].some(k=>feed[k]!==e[k]))return {status:'stale_or_unverified',rows:[]};
 const by=new Map((games||[]).map(g=>[g.id,g]));
 const result=rows.filter(r=>{const g=by.get(r.game_id);return tick<Date.parse(r.lock_utc)&&g?.status==='scheduled'&&g.utc===r.game_utc&&g.home===(r.home?c.team:r.opponent)&&g.away===(r.home?r.opponent:c.team);});
 return {status:result.length?'research':'no_future_exact_games',rows:result.sort((a,b)=>a.game_utc.localeCompare(b.game_utc))};
}
return {KEY,validate,price,scenarioPrice,planningPriceCheck,fp,fpAudit,auditLabel,candidateFp,candidateForecasts};
});
