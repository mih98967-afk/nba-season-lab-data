const assert=require('node:assert/strict');
const api=require('./sports_reference.js');
const p={id:'n1',name:'Example',english:'Example Player',pos:'PG',team:'BOS',start_price:1000},q={id:'n2',name:'Other',english:'Other Player',pos:'SG',team:'ATL',start_price:1000},orig={n1:'BOS',n2:'ATL'};
const final={utc:'2026-12-31T01:00:00Z',home:'BOS',away:'ATL'},future={id:'g1',utc:'2027-01-01T23:00:00Z',home:'ATL',away:'BOS',status:'scheduled'};
const evidence={issued_at_utc:'2027-01-01T16:00:00.000000Z',valid_until_utc:'2027-01-02T16:00:00.000000Z',core_source_capture_completed_at_utc:'2027-01-01T15:59:00.000000Z',source_manifest_sha256:'a'.repeat(64),model_manifest_sha256:'b'.repeat(64),full_research_sha256:'c'.repeat(64)};
const row={game_id:'g1',game_utc:future.utc,lock_utc:'2027-01-01T22:30:00Z',opponent:'BOS',home:true,p_play:.5,mean_if_play:-4,expected_fp:-2,model_id:'near_latest',support:'exact_lead',eligible_for_decision:false};
const raw={schema_version:5,kind:'sportsru_reference',season:'2026/27',source_sha256:'a'.repeat(64),nba_reference_blob:'b'.repeat(40),observed_label:'date only',last_final_utc:final.utc,final_games:{g0:final},players:{n1:{name:'Example',pos:'PG',base_team:'BOS',sports_team:'BOS',start_price:1000,price:1100,pts:100,status:'dated_quote'}},events:{},archive_evidence:{sha256:'d'.repeat(64),captured_at_utc:evidence.core_source_capture_completed_at_utc},market_candidates:{123:{name:'New',english:'New Player',pos:'SG',team:'ATL',price:1200,pts:0,catalog_id:null,identity_level:'dual_source',sequence_level:'anchor_corroborated_candidate',events:{g0:{utc:final.utc,fp:0,archive_fp:null}}}},score_review:{},candidate_forecasts:{evidence,players:{123:[row]}}};
const r=api.validate(raw,[p,q],orig),c=r.market_candidates[123],feed={...evidence,status:'ready',source_quality:{fresh:true}},now=Date.parse('2027-01-01T16:01:00Z');
const get=(games=[future],f=feed,t=now,ready=true)=>api.candidateForecasts(r,c,games,f,t,ready);
assert.equal(get().status,'research');assert.equal(get().rows[0].expected_fp,-2);assert.equal(get().rows[0].eligible_for_decision,false);
assert.equal(get([future],feed,Date.parse(row.lock_utc)).rows.length,0);
assert.equal(get([future],feed,Date.parse(evidence.valid_until_utc)).status,'stale_or_unverified');
assert.equal(get([future],feed,now,false).rows.length,0);
assert.equal(get([future],{...feed,source_manifest_sha256:'d'.repeat(64)}).rows.length,0);
assert.equal(get([{...future,utc:'2027-01-01T23:30:00Z'}]).rows.length,0);
assert.equal(get([{...future,home:'BOS',away:'ATL'}]).rows.length,0);
assert.equal(get([{...future,status:'final'}]).rows.length,0);
assert.equal(api.validate(JSON.parse(JSON.stringify(r)),[p,q],orig).candidate_forecasts.players[123][0].expected_fp,-2);
assert.ok(Number.isNaN(api.price(r,q,null,900,[],true).value));
for(const mutate of [x=>x.candidate_forecasts.players[123][0].eligible_for_decision=true,x=>x.candidate_forecasts.players[123][0].expected_fp=0,x=>x.candidate_forecasts.players[123][0].p_play=1.1,x=>x.candidate_forecasts.players[123].push(row),x=>x.candidate_forecasts.players[123][0].lock_utc=future.utc,x=>x.candidate_forecasts.evidence.valid_until_utc='2027-01-03T16:00:00Z',x=>x.market_candidates[123].identity_level='historical_only',x=>x.market_candidates[123].catalog_id='n2']){
 const copy=structuredClone(raw);mutate(copy);assert.throws(()=>api.validate(copy,[p,q],orig));
}
console.log('PASS v5 candidate forecasts: exact public slice, TTL and T-30, scheduled identity, arithmetic, no decisions, legacy import');
