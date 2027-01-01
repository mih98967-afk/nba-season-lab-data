const assert=require('node:assert/strict');
const api=require('./sports_reference.js');
const p={id:'n1',name:'Example',pos:'PG',team:'BOS',start_price:1000},q={id:'n2',name:'Other',pos:'PG',team:'BOS',start_price:1000},w={id:'n3',name:'Third',pos:'SG',team:'ATL',start_price:1000};
const original={n1:'BOS',n2:'BOS',n3:'ATL'},g0={utc:'2026-12-29T03:00:00Z',home:'BOS',away:'ATL'},g1={utc:'2026-12-30T03:00:00Z',home:'ATL',away:'BOS'},finals=[{id:'g0',status:'final',...g0},{id:'g1',status:'final',...g1}];
const raw={schema_version:3,kind:'sportsru_reference',season:'2026/27',source_sha256:'a'.repeat(64),nba_reference_blob:'b'.repeat(40),observed_label:'date only',last_final_utc:g1.utc,final_games:{g0,g1},players:{n1:{name:'Example',pos:'PG',base_team:'BOS',sports_team:'BOS',start_price:1000,price:1100,pts:100,status:'dated_quote'},n2:{name:'Other',pos:'PG',base_team:'BOS',sports_team:'BOS',start_price:1000,price:0,pts:0,status:'zero_quote'}},events:{n1:{g0:{utc:g0.utc,team:'BOS',fp:0},g1:{utc:g1.utc,team:'BOS',fp:-4}}}};
const ref=api.validate(raw,[p,q,w],original);assert.equal(ref.quoteCount,1);assert.equal(ref.eventCount,2);
const cost=(player,manual,games=finals,ready=true)=>api.price(ref,player,manual,900,games,ready);
assert.equal(cost(p).value,1100);assert.equal(cost(p,1100).value,1100);assert.equal(cost(p,1200).value,1100);assert.equal(cost(p,{value:1200,reference:ref.source_sha256}).value,1200);assert.equal(cost(p,{value:1200,reference:'other'}).value,1100);
assert.ok(Number.isNaN(cost(q,1000).value));assert.ok(Number.isNaN(cost({...p,team:'ATL'},1100).value));
assert.equal(cost(p,null,[...finals,{id:'late',status:'final',utc:'2026-12-28T03:00:00Z',home:'BOS',away:'ATL'}]).kind,'last_known');
assert.equal(cost(p,null,[{...finals[0],utc:'2026-12-29T04:00:00Z'},finals[1]]).kind,'last_known');
assert.equal(cost(p,null,[finals[0]]).kind,'last_known');assert.equal(cost(p,null,finals,false).kind,'last_known');
assert.ok(Number.isNaN(cost(w).value));assert.equal(api.fp(ref,p,finals[0]),0);assert.equal(api.fp(ref,p,finals[1]),-4);
assert.equal(api.fp(ref,p,{...finals[1],utc:'2026-12-30T03:30:00Z'}),null);
assert.equal(api.fp(ref,p,{...finals[1],home:'BOS',away:'ATL'}),null);assert.equal(api.fp(ref,p,{id:'unknown',status:'final'}),null);
for(const f of [x=>x.players.n1.pos='C',x=>x.players.n1.price=0,x=>x.players.n1.price=1101,x=>x.events.n1.g0.fp=null,x=>x.events.n1.g0.utc='2026-12-31T03:00:00Z',x=>x.players.n1.sports_team='xxx',x=>delete x.final_games.g0,x=>x.last_final_utc='2026-12-31T03:00:00Z']){const x=structuredClone(raw);f(x);assert.throws(()=>api.validate(x,[p,q,w],original));}
console.log('PASS Sports.ru reference: exact identity, quote conflict, zero, late/corrected final, stale/lagging feed, 0/-FP, absent/changed game, strict schema');
const v4={...structuredClone(raw),schema_version:4,archive_evidence:{sha256:'c'.repeat(64),captured_at_utc:g1.utc},market_candidates:{123:{name:'New',english:'New Player',pos:'SG',team:'ATL',price:1200,pts:-4,catalog_id:'n3',identity_level:'dual_source',sequence_level:'anchor_corroborated_candidate',events:{g0:{utc:g0.utc,fp:0,archive_fp:null},g1:{utc:g1.utc,fp:-4,archive_fp:-3}}}},score_review:{n1:{g1:{espn_fp:-3,archive_fp:-4}}}};
const r4=api.validate(v4,[p,q,w],original),c=r4.market_candidates[123];
assert.equal(r4.quoteCount,1);assert.equal(r4.eventCount,2);assert.equal(r4.candidateCount,1);assert.equal(r4.candidateEventCount,2);assert.equal(r4.reviewCount,1);
assert.equal(api.fp(r4,p,finals[1]),-4);assert.equal(api.fpAudit(r4,p,finals[1]).archive_fp,-4);assert.equal(api.fpAudit(ref,p,finals[1]),null);
assert.ok(Number.isNaN(api.price(r4,w,null,900,finals,true).value));assert.equal(api.fp(r4,w,finals[0]),null);
assert.equal(api.candidateFp(r4,c,finals[0]).fp,0);assert.equal(api.candidateFp(r4,c,finals[1]).fp,-4);
assert.equal(api.candidateFp(r4,c,{...finals[0],utc:g1.utc}),null);assert.equal(api.candidateFp(r4,c,{...finals[0],status:'scheduled'}),null);
assert.equal(api.validate(JSON.parse(JSON.stringify(r4)),[p,q,w],original).candidateCount,1);
for(const f of [x=>x.market_candidates.bad=x.market_candidates[123],x=>x.market_candidates[124]=x.market_candidates[123],x=>x.market_candidates[123].catalog_id='n1',x=>x.market_candidates[123].pos='C',x=>x.market_candidates[123].sequence_level='weak_or_unanchored_candidate',x=>x.market_candidates[123].events.g0.fp=null,x=>x.score_review.n1.missing={espn_fp:0,archive_fp:0},x=>x.score_review.n1.g1.archive_fp='-4']){const x=structuredClone(v4);f(x);assert.throws(()=>api.validate(x,[p,q,w],original));}
console.log('PASS v4 overlay: legacy compatibility, no price/FP promotion, independent audit, exact final, zero/negative, malformed/duplicate rejection');

// Strict automatic-path quote gate, distinct from recording an already executed move.
const quote=id=>api.price(ref,{n1:p,n2:q,n3:w}[id],null,900,finals,true);
assert.equal(api.scenarioPrice(true,quote('n1'),1100),1100);
assert.ok(Number.isNaN(api.scenarioPrice(true,quote('n1'),1099)));
assert.ok(Number.isNaN(api.scenarioPrice(true,quote('n2'),1100)));
assert.ok(Number.isNaN(api.scenarioPrice(true,{value:1100,source:'NBA · оценка'},null)));
assert.equal(api.scenarioPrice(false,{value:900},850),850);
assert.equal(api.planningPriceCheck(false,['n2'],[],quote).estimated,true);
assert.equal(api.planningPriceCheck(true,['n1'],[],quote).ready,true);
assert.deepEqual(api.planningPriceCheck(true,['n1','n2'],[],quote).rosterBlocked,['n2']);
assert.deepEqual(api.planningPriceCheck(true,['n1'],[{out:'n1',in_:'n1',sell:1099,buy:1100}],quote).draftBlocked,[0]);
assert.deepEqual(api.planningPriceCheck(true,['n1'],[{out:'n1',in_:'n1',sell:null,buy:1100}],quote).draftBlocked,[0]);
assert.equal(api.planningPriceCheck(true,['n1'],[{out:'n1',in_:'n1',sell:1100,buy:1100}],quote).ready,true);
console.log('PASS imported exact scenario quote gate and draft reconciliation; legacy estimate stays separate');

// A prior v4 candidate can be migrated only to its exact newly reviewed identity.
const addon={id:'nba_123',nba_id:'123',name:'New',english:'New Player',pos:'SG',team:'ATL',catalog_extension:true,start_price:null};
const teams2={...original,nba_123:'ATL'},legacy=[p,q,w],expanded=[...legacy,addon];
const unlinked=structuredClone(v4);unlinked.market_candidates[123].catalog_id=null;
const promoted=api.validate(unlinked,expanded,teams2);
assert.equal(promoted.quoteCount,2);
assert.equal(promoted.candidateCount,0);
assert.equal(promoted.eventCount,4);
assert.equal(api.price(promoted,addon,null,NaN,finals,true).value,1200);
assert.equal(api.fp(promoted,addon,finals[0]),0);
assert.equal(api.fp(promoted,addon,finals[1]),-4);
assert.equal(api.fpAudit(promoted,addon,finals[1]).archive_fp,-3);
assert.equal(api.validate(JSON.parse(JSON.stringify(promoted)),expanded,teams2).quoteCount,2);
assert.ok(Number.isNaN(api.price(null,addon,1200,1000,finals,true).value));
assert.equal(api.price(promoted,addon,1201,NaN,finals,true).value,1200);
assert.equal(api.price(promoted,addon,null,NaN,[...finals,{id:'g2',utc:'2026-12-31T03:00:00Z',home:'BOS',away:'ATL',status:'final'}],true).kind,'last_known');
for(const f of [x=>x.market_candidates[123].price=0,x=>x.market_candidates[123].pts=0,x=>x.market_candidates[123].name='Wrong',x=>x.market_candidates[123].pos='C',x=>x.market_candidates[123].catalog_id='n3']){
 const bad=structuredClone(unlinked);f(bad);assert.throws(()=>api.validate(bad,expanded,teams2));
}
console.log('PASS exact v4 migration, numeric 0/negative FP, no-price/no-fallback, malformed and stale quote gates');

const newer={id:'g2',utc:'2026-12-31T03:00:00Z',home:'BOS',away:'ATL',status:'final'},match={id:'n1',game_id:'g2',utc:newer.utc,team:'BOS',played:true,minutes:12,fp:-5};
const provisional=(rows)=>api.price(ref,p,null,NaN,[...finals,newer],true,rows);
assert.equal(provisional([match]).value,1095);
assert.equal(provisional([match]).kind,'estimated');
assert.equal(provisional([{...match,fp:0}]).value,1100);
for(const rows of [[],[match,match],[{...match,played:false}],[{...match,utc:g0.utc}],[{...match,team:'ATL'}],[{...match,fp:null}]]){
 const v=provisional(rows);assert.equal(v.value,1100);assert.equal(v.kind,'last_known');
}
assert.equal(api.scenarioPrice(true,provisional([match]),1095),1095);
assert.equal(api.planningPriceCheck(true,['n1'],[],()=>provisional([match])).estimated,true);
assert.equal(api.planningPriceCheck(true,['n1'],[],()=>provisional([])).ready,true);
assert.equal(api.planningPriceCheck(true,['n1'],[{out:'n1',in_:'n1',sell:1100,buy:1100}],()=>provisional([match])).ready,false);
console.log('PASS provisional prices: exact new FP including negative/zero, unknown/duplicate/changed row fallback, legacy overrides ignored, explicit current manual, draft mismatch guard');
