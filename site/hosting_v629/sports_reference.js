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

function validate(raw,catalog,originalTeams){
 if(!obj(raw)||![3,4].includes(raw.schema_version)||raw.kind!=='sportsru_reference'||raw.season!=='2026/27'||!hash(raw.source_sha256,64)||!hash(raw.nba_reference_blob,40)||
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
  const p=byId.get(id);if(!safeKey(id)||!p||!obj(q)||q.name!==p.name||q.pos!==p.pos||q.base_team!==originalTeams[id]||q.start_price!==p.start_price||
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
 const candidates=Object.create(null),scoreReview=Object.create(null);let candidateEventCount=0,reviewCount=0;
 let evidence=null;
 if(raw.schema_version===4){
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
 return Object.freeze({schema_version:raw.schema_version,kind:raw.kind,season:raw.season,source_sha256:raw.source_sha256,observed_label:raw.observed_label,nba_reference_blob:raw.nba_reference_blob,last_final_utc:raw.last_final_utc,final_games:Object.freeze(finalGames),players:Object.freeze(players),events:Object.freeze(events),quoteCount,eventCount,...(evidence?{archive_evidence:evidence,market_candidates:Object.freeze(candidates),score_review:Object.freeze(scoreReview),candidateCount:Object.keys(candidates).length,candidateEventCount,reviewCount}:{})});
}
function price(ref,p,manual,estimated,finals,feedReady=false){
 const fallback={value:estimated,source:'NBA · оценка',confirmed:false};
 const hasManual=manual!==null&&manual!==undefined&&manual!==''&&Number.isFinite(Number(manual));
 if(!ref)return hasManual?{value:Number(manual),source:'Ручная цена',confirmed:false}:fallback;
 const q=ref.players[p?.id],blocked=(source)=>({value:NaN,source,confirmed:false,manual:hasManual?Number(manual):null,reference:q?.price??null});
 if(!q)return blocked('Нет цены Sports.ru');
 if(q.status==='zero_quote')return blocked('Нулевая цена · нужна сверка');
 if(q.status!=='dated_quote'||q.sports_team!==p.team)return blocked('Клуб не подтверждён');
 if(!feedReady)return blocked('NBA-фид не подтверждён');
 if(hasManual&&Number(manual)!==q.price)return blocked('Ручная цена ≠ срез');
 const current=new Map((finals||[]).filter(g=>g.status==='final').map(g=>[g.id,g]));
 const same=(a,b)=>a&&b&&a.utc===b.utc&&a.home===b.home&&a.away===b.away;
 const relevant=g=>g.home===p.team||g.away===p.team;
 for(const [id,g] of current)if(relevant(g)&&!same(g,ref.final_games[id]))return blocked('Новый / уточнённый матч');
 for(const [id,g] of Object.entries(ref.final_games))if(relevant(g)&&!same(g,current.get(id)))return blocked('NBA-фид отстаёт от среза');
 return {value:q.price,source:'Sports.ru · срез',confirmed:false,reference:q.price};
}
function fp(ref,p,g){
 const e=ref?.events?.[p?.id]?.[g?.id],original=ref?.final_games?.[g?.id];if(!e||!original||g.status!=='final'||e.utc!==g.utc||original.home!==g.home||original.away!==g.away||(e.team!==g.home&&e.team!==g.away))return null;
 return e.fp;
}
function fpAudit(ref,p,g){return fp(ref,p,g)===null?null:ref?.score_review?.[p.id]?.[g.id]??null;}
return {KEY,validate,price,fp,fpAudit,auditLabel,candidateFp};
});
