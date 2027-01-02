/* Research-grade, read-only ownership uncertainty for date-only Sports.ru transfers.
 * The range concerns observed positive-minute NBA boxscore FP ONLY. It cannot
 * establish Sports.ru credited FP, complete DNP denominators, or exact transfer clocks.
 */
(function(root,factory){
 'use strict';
 const api=factory();
 if(typeof module==='object'&&module.exports)module.exports=api;
 root.NBAOwnershipBounds=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
 'use strict';
 const DAY=86400000,MSK=3*3600000,LOCK=30*60000;
 const localDay=ms=>new Date(ms+MSK).toISOString().slice(0,10);
 const validDate=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&
  Number.isFinite(Date.parse(d+'T00:00:00+03:00'))&&
  localDay(Date.parse(d+'T00:00:00+03:00'))===d;
 const failure=reason=>({available:false,reason});
 function estimate(live,state,opts={}){
  const now=opts.nowEpoch;
  if(opts.sourceVerified!==true||!Number.isFinite(now)||live?.mode!=='live_sync'||
     !Array.isArray(live.games)||!Array.isArray(live.rows))return failure('Публичные NBA-результаты не подтверждены.');
  const updated=Date.parse(live.updated_at_utc||'');
  if(!Number.isFinite(updated)||updated>now+5*60000||now-updated>DAY)return failure('Срез NBA старше 24 часов или время публикации неизвестно.');
  const moves=state?.executed;
  const roster=state?.initialRoster;
  if(!Array.isArray(moves)||!moves.length||!Array.isArray(roster)||roster.length!==10||
     new Set(roster).size!==10||!Number.isFinite(state.initialEpoch)||
     !Number.isFinite(state.cash)||state.cash<0)return failure('Недостаточно подтверждений исходной десятки и истории.');
  if(moves.some(m=>!m||m.timePrecision!=='date_only'||m.epochIsPlaceholder!==true||
       !validDate(m.sportsRuDateMoscow)||typeof m.out!=='string'||typeof m.in_!=='string'||
       m.out===m.in_||!Number.isFinite(m.buy)||!Number.isFinite(m.sell)||m.buy<0||m.sell<0))
    return failure('Смешанные или неподтверждённые типы времени пока не допускают расчёт диапазона.');
  const sorted=moves.map((m,i)=>({...m,sourceIndex:i})).sort((a,b)=>a.sportsRuDateMoscow.localeCompare(b.sportsRuDateMoscow)||a.sourceIndex-b.sourceIndex);
  if(sorted.some(m=>Date.parse(m.sportsRuDateMoscow+'T00:00:00+03:00')<state.initialEpoch-DAY||
    Date.parse(m.sportsRuDateMoscow+'T00:00:00+03:00')>now))return failure('Дата замены вне подтверждённого периода.');
  const initialCash=state.cash-sorted.reduce((sum,m)=>sum+(m.sell-m.buy),0);
  if(!Number.isFinite(initialCash)||initialCash<0)return failure('Движение кассы не согласовано с историей Sports.ru.');
  const games=new Map();
  for(const game of live.games){
   if(game?.status!=='final')continue;
   if(!game.id||!Number.isFinite(game.epoch)||games.has(game.id))return failure('Повторы или неверные времена матчей NBA.');
   if(game.epoch>now||game.epoch<state.initialEpoch)continue;
   games.set(game.id,game);
  }
  if(!games.size)return failure('Нет подтверждённых завершённых матчей для периода владения.');
  const scored=new Map();
  for(const r of live.rows){
   if(!games.has(r.game_id)||r.played!==true)continue;
   if(typeof r.id!=='string'||typeof r.fp!=='number'||!Number.isFinite(r.fp))
    return failure('Некорректные или отсутствующие очки сыгравшего игрока.');
   const key=r.game_id+'|'+r.id;
   if(scored.has(key))return failure('Повтор игроко-матча в NBA-срезе.');
   scored.set(key,r.fp);
  }
  const gamesByDay=new Map();
  for(const game of games.values()){
   const lock=game.epoch-LOCK;
   if(lock<state.initialEpoch)continue;
   const day=localDay(lock);
   if(!gamesByDay.has(day))gamesByDay.set(day,[]);
   gamesByDay.get(day).push({game,lock});
  }
  const movesByDay=new Map();
  for(const m of sorted){const day=m.sportsRuDateMoscow;
   if(!movesByDay.has(day))movesByDay.set(day,[]);
   movesByDay.get(day).push(m);
  }
  const days=[...new Set([...gamesByDay.keys(),...movesByDay.keys()])].sort();
  let owned=roster.slice(),cash=initialCash,certain=0,min=0,max=0,playedKnown=0;
  const windows=[];
  const gameFP=(ids,g)=>{let total=0,n=0;for(const id of ids){const p=scored.get(g.game.id+'|'+id);
   if(typeof p==='number'){total+=p;n++;}}
   return {total,n};};
  const tryMove=(ids,bank,m)=>{
   const ix=ids.indexOf(m.out);
   if(ix<0||ids.includes(m.in_)||bank+m.sell<m.buy)return null;
   const next=ids.slice();next[ix]=m.in_;
   return {owned:next,cash:bank+m.sell-m.buy};
  };
  for(const date of days){
   const dayGames=(gamesByDay.get(date)||[]).sort((a,b)=>a.lock-b.lock||String(a.game.id).localeCompare(String(b.game.id)));
   const dayMoves=movesByDay.get(date)||[];
   if(!dayMoves.length){
    for(const g of dayGames){const p=gameFP(owned,g);certain+=p.total;playedKnown+=p.n;}
    continue;
   }
   if(dayMoves.length>4)return failure('Больше четырёх замен в один день: точный перебор не поддерживается.');
   let low=Infinity,high=-Infinity,valid=0,final=null;
   function walk(ids,bank,remaining,at,total){
    if(valid>75000)return;
    if(!remaining.length){let score=total;for(let i=at;i<dayGames.length;i++)score+=gameFP(ids,dayGames[i]).total;
     valid++;low=Math.min(low,score);high=Math.max(high,score);
     if(!final)final={owned:ids,cash:bank};
     else if(final.cash!==bank||final.owned.some((id,i)=>id!==ids[i]))valid=75001;
     return;
    }
    let accrued=0;
    for(let i=at;i<=dayGames.length;i++){
     if(i>at)accrued+=gameFP(ids,dayGames[i-1]).total;
     for(let j=0;j<remaining.length;j++){
      const m=remaining[j],next=tryMove(ids,bank,m);
      if(next)walk(next.owned,next.cash,remaining.filter((_,idx)=>idx!==j),i,total+accrued);
     }
    }
   }
   walk(owned,cash,dayMoves,0,0);
   if(!valid||valid>75000||!final)return failure('Не удалось однозначно подтвердить последовательность состава и денег.');
   min+=low;max+=high;
   windows.push({date,minimum:low,maximum:high,uncertainty:high-low,
    gamesWithLockOnDate:dayGames.length,validTimingScenarios:valid});
   owned=final.owned;cash=final.cash;
  }
  if(cash!==state.cash||!Array.isArray(state.roster)||
    state.roster.length!==10||owned.slice().sort().join('|')!==state.roster.slice().sort().join('|'))
   return failure('Восстановленные состав или касса не совпадают с текущим профилем.');
  return {available:true,minimum:certain+min,maximum:certain+max,
   fixedDateFP:certain,windows,sourceUpdatedAtUtc:live.updated_at_utc,
   observedPlayedPlayerGamesOnUnambiguousDates:playedKnown,
   disclaimer:'Диапазон только известных FP сыгравших игроков по NBA boxscore при всех допустимых внутридневных моментах замены. Не является пределами официальных FP Sports.ru: DNP/UNKNOWN, срок зачёта, исправления источника и точное время покупки не подтверждены.'};
 }
 return {estimate};
});

(()=>{'use strict';
const BASE=JSON.parse(document.getElementById('bootstrap-data').textContent);
// Identity-only additions paired with the fresh export's exact manifest.
const CATALOG_EXTENSION={"observed_at_utc":"2027-01-01T16:45:49.450702Z","players":[{"english":"Ryan Dunn","espn_person_id":"4888725","id":"nba_1642346","name":"Райан Данн","nba_id":"1642346","pos":"SF","team":"PHX"},{"english":"Trevon Brazile","espn_person_id":"4698719","id":"nba_1642350","name":"Брэзил","nba_id":"1642350","pos":"PF","team":"DEN"},{"english":"Meleek Thomas","espn_person_id":"5041951","id":"nba_1643509","name":"Мелик Томас","nba_id":"1643509","pos":"SG","team":"CLE"},{"english":"Jalen Slawson","espn_person_id":"4398207","id":"nba_1641771","name":"Слоусон","nba_id":"1641771","pos":"SF","team":"IND"},{"english":"Mo Bamba","espn_person_id":"4277919","id":"nba_1628964","name":"Бамба","nba_id":"1628964","pos":"C","team":"UTA"},{"english":"Ryan Conwell","espn_person_id":"5107157","id":"nba_1643553","name":"Конуэлл","nba_id":"1643553","pos":"SG","team":"MIA"},{"english":"Baba Miller","espn_person_id":"5075626","id":"nba_1642394","name":"Миллер","nba_id":"1642394","pos":"PF","team":"LAC"},{"english":"Grant Nelson","espn_person_id":"4702670","id":"nba_1641761","name":"Грант Нельсон","nba_id":"1641761","pos":"C","team":"BKN"},{"english":"Leaky Black","espn_person_id":"4395650","id":"nba_1641778","name":"Лики Блэк","nba_id":"1641778","pos":"SF","team":"SAC"},{"english":"James Wiseman","espn_person_id":"4432808","id":"nba_1630164","name":"Уайзмен","nba_id":"1630164","pos":"C","team":"NYK"},{"english":"Ja'Kobi Gillespie","espn_person_id":"5107968","id":"nba_1643551","name":"Джакоби Гиллеспи","nba_id":"1643551","pos":"PG","team":"SAS"},{"english":"Graham Ike","espn_person_id":"4703396","id":"nba_1643633","name":"Ике","nba_id":"1643633","pos":"PF","team":"GSW"},{"english":"Josh Dix","espn_person_id":"5105800","id":"nba_1643717","name":"Дикс","nba_id":"1643717","pos":"SG","team":"OKC"},{"english":"Bruce Thornton","espn_person_id":"5105837","id":"nba_1643570","name":"Торнтон","nba_id":"1643570","pos":"PG","team":"HOU"},{"english":"Tyler Bilodeau","espn_person_id":"5105626","id":"nba_1643548","name":"Билодо","nba_id":"1643548","pos":"PF","team":"BKN"},{"english":"Elijah Harkless","espn_person_id":"4397449","id":"nba_1641989","name":"Харклесс","nba_id":"1641989","pos":"SG","team":"DET"},{"english":"Jaylin Sellers","espn_person_id":"4898010","id":"nba_1643637","name":"Селлерс","nba_id":"1643637","pos":"SG","team":"CHI"},{"english":"Isaiah Evans","espn_person_id":"5061585","id":"nba_1642912","name":"Эванс","nba_id":"1642912","pos":"SF","team":"MIN"},{"english":"Malachi Smith","espn_person_id":"4397784","id":"nba_1641869","name":"Смит","nba_id":"1641869","pos":"SG","team":"TOR"},{"english":"Jaden Bradley","espn_person_id":"4432737","id":"nba_1643558","name":"Джейден Брэдли","nba_id":"1643558","pos":"PG","team":"TOR"},{"english":"Tobe Awaka","espn_person_id":"5105555","id":"nba_1643591","name":"Авака","nba_id":"1643591","pos":"PF","team":"CHI"},{"english":"Isaac Jones","espn_person_id":"5107818","id":"nba_1642403","name":"Айзек Джонс","nba_id":"1642403","pos":"PF","team":"DET"},{"english":"Nick Martinelli","espn_person_id":"5105832","id":"nba_1643568","name":"Мартинелли","nba_id":"1643568","pos":"SF","team":"LAC"},{"english":"Cam Whitmore","espn_person_id":"5105592","id":"nba_1641715","name":"Уитмор","nba_id":"1641715","pos":"SF","team":"DEN"},{"english":"John Tonje","espn_person_id":"4593043","id":"nba_1642910","name":"Тонджей","nba_id":"1642910","pos":"SG","team":"POR"},{"english":"Duop Reath","espn_person_id":"4066268","id":"nba_1641871","name":"Рит","nba_id":"1641871","pos":"C","team":"PHX"},{"english":"Emanuel Sharp","espn_person_id":"5106058","id":"nba_1643567","name":"Шарп","nba_id":"1643567","pos":"SG","team":"SAC"},{"english":"Jaron Pierre Jr.","espn_person_id":"4703115","id":"nba_1643555","name":"Пьер","nba_id":"1643555","pos":"SG","team":"NOP"},{"english":"Julian Reese","espn_person_id":"4683742","id":"nba_1642882","name":"Риз","nba_id":"1642882","pos":"PF","team":"NOP"},{"english":"Cormac Ryan","espn_person_id":"4397114","id":"nba_1642504","name":"Райан","nba_id":"1642504","pos":"SG","team":"MIL"},{"english":"Felix Okpara","espn_person_id":"5105841","id":"nba_1643590","name":"Окпара","nba_id":"1643590","pos":"C","team":"WAS"},{"english":"AJ Johnson","espn_person_id":"5170947","id":"nba_1642358","name":"Джонсон","nba_id":"1642358","pos":"PG","team":"NOP"}],"schema":"nba_catalog_extension_v1"};
const CATALOG_EXTENSION_SHA='1e4f625a82975cdef9e12a4cd85c7941c051c8b6ed15776471493a08f7c2d144';
for(const p of CATALOG_EXTENSION.players){
 if(BASE.players.some(x=>x.id===p.id||x.english&&x.english.toLocaleLowerCase('en-US')===p.english.toLocaleLowerCase('en-US')))throw Error('Catalog extension collision');
 const club=BASE.teams.find(t=>t.team===p.team);if(!club)throw Error('Catalog extension team');
 BASE.players.push({...p,team_ru:club.name_ru,start_price:null,pop:null,expert_pop:null,mean_if_play:null,core:null,minutes_projection:null,risk:3,news:'',news_date:null,reviewed:true,forecast:true,availability_p0:null,availability_p1:null,noise:[],games:[],history:[],legacy_seed_use_allowed:false,catalog_extension:true});
}
const SEED=JSON.parse(document.getElementById('bootstrap-live').textContent);
const P=Object.fromEntries(BASE.players.map(p=>[p.id,p]));
// Exact season/worksheet/team/FP fingerprints identify unrelated namesakes.
// Source: research_extension/position_20261118/results/CURRENT_CATALOG_IDENTITY_OVERLAY.json.
// The immutable original catalog and research NBA-ID histories remain preserved.
const WRONG_HISTORY_SEASONS={n133:['2023/24'],n266:['2023/24'],n314:['2023/24','2024/25'],n326:['2024/25'],n346:['2023/24','2024/25'],n406:['2023/24'],n423:['2023/24']};
for(const [id,seasons] of Object.entries(WRONG_HISTORY_SEASONS)){const p=P[id];if(!p)continue;
 p.history=(p.history||[]).filter(h=>!seasons.includes(h.season));p.noise=[];p.legacy_seed_use_allowed=false;
 p.history_identity_note='Убрана история однофамильца. Резервный прогноз из этой истории отключён; новая модель использует точный NBA ID.';
}
const CLUBS=Object.fromEntries(BASE.teams.map(t=>[t.team,t.name_ru||t.name||t.team]));
const ORIGINAL_TEAMS=Object.fromEntries(BASE.players.map(p=>[p.id,p.team]));
const POS=['PG','SG','SF','PF','C'];
const POSRU={PG:'Разыгрывающие',SG:'Атакующие защитники',SF:'Лёгкие форварды',PF:'Тяжёлые форварды',C:'Центровые'};
const KEY='pythos-nba-season-v5-guest-2026';
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const round=(x,n=0)=>Number.isFinite(Number(x))?Number(x).toLocaleString('ru-RU',{maximumFractionDigits:n,minimumFractionDigits:n}):'—';
const approx=x=>Number.isFinite(x)?round(x,1):'—';
const num=x=>x==null||x===''?NaN:Number(x);
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const TZ='Europe/Moscow';
const dateText=x=>new Date(x).toLocaleString('ru-RU',{timeZone:TZ,day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});

// Old date-only Sports.ru actions have NO proved clock. Never render their
// placeholder epoch as HH:mm on screen, even if present in the profile.
function recordedTransferWhen(t){
 if(t?.timePrecision==='date_only'||t?.epochIsPlaceholder===true){
  const day=t?.sportsRuDateMoscow;
  if(typeof day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(day)&&
    Number.isFinite(Date.parse(day+'T00:00:00+03:00'))&&
    new Date(Date.parse(day+'T00:00:00+03:00')+3*3600000).toISOString().slice(0,10)===day)
   return day.slice(8,10)+'.'+day.slice(5,7)+'.'+day.slice(0,4)+' · часы неизвестны';
  return 'Дата и часы замены не подтверждены';
 }
 return Number.isFinite(t?.epoch)?dateText(t.epoch)+' МСК':'Время замены не подтверждено';
}

const justDay=x=>new Date(x).toLocaleDateString('ru-RU',{timeZone:TZ,day:'2-digit',month:'2-digit',weekday:'short'});
const clock=x=>new Date(x).toLocaleTimeString('ru-RU',{timeZone:TZ,hour:'2-digit',minute:'2-digit'});
const now=()=>Date.now();
const defaults=()=>({v:5,rosterOrigin:'season_start',openingQuota:null,initialRoster:[],initialEpoch:Date.parse(BASE.season_start||'2026-10-20T19:00:00Z'),roster:[],cash:20000,executed:[],prices:{},teamOverrides:{},medical:{},draft:[],riskMode:'baseline',modelMode:'current',lastUpdate:null});
function load(){try{const s=JSON.parse(localStorage.getItem(KEY));if(s&&s.v===5&&Array.isArray(s.roster))return {...defaults(),...s};}catch{}return defaults();}
const embeddedJSON=id=>{try{return JSON.parse(document.getElementById(id)?.textContent||'null');}catch{return null;}};
let S=load(),LIVE=SEED,tab='today',MODAL=null,cache=null,onlineError='',liveSource='starter snapshot',publicFeedValidated=false,notice='',NBA_HISTORY=embeddedJSON('bootstrap-history'),TG_NEWS=embeddedJSON('bootstrap-telegram'),MODEL_REPORT=embeddedJSON('bootstrap-model');
let CALENDAR=null,CALENDAR_STATUS='Полный календарь загружается';
let OFFICIAL_FEED=null,OFFICIAL_STATUS='Официальные NBA Injury Reports загружаются';
let HISTORY_INDEX=null,HISTORY_STATUS='Загружается индекс…',HISTORY_INFLIGHT=new Set();
let MODEL_V2=null,HISTORY_LOADED_SHARDS=new Set(),HISTORY_FETCHING_SHARDS=new Set(),HISTORY_SHARD_ERRORS=new Map();
let MODEL_FORECASTS=null,FORECAST_STORE=null,DIFFICULTY_FEED=null,DIFFICULTY_STORE=null;
const researchRequested=()=>S.modelMode==='research'||((S.modelMode||'current')==='current'&&MODEL_FORECASTS?.model_policy?.site_default===true);
const researchForGame=(p,g)=>{
 if(!researchRequested())return null;
 const row=window.NBAForecastRuntime?.usable(FORECAST_STORE,p,g,now(),true)||null;
 if(p?.catalog_extension&&(!row||MODEL_FORECASTS?.input_manifest?.catalog_extension!==CATALOG_EXTENSION_SHA||MODEL_FORECASTS?.source_quality?.fresh!==true||Date.parse(MODEL_FORECASTS.issued_at_utc)<Date.parse(CATALOG_EXTENSION.observed_at_utc)||row.nba_id!==p.nba_id||row.game_id!==g.id||row.team!==p.team))return null;
 return row;
};

let UI={search:'',position:'all',club:'all',sort:'week',compare:[],window:7,calendarStart:'',calendarEnd:'',calendarDays:14,calendarOwn:false,calendarMode:'tours',calendarTour:0,calendarTourCount:3,calendarTourSort:'games',playerId:null,histSeason:'all',histOpponent:'all',histLimit:25,plannerOut:null,plannerIn:null,plannerWhen:null,plannerSell:null,plannerBuy:null,quickPreview:null,chainDays:21,chainPenalty:4,chainResult:null,multiDays:0,multiPenalty:4,multiMoves:3,multiFocus:'all',multiResult:null,budgetPosition:'all',budgetTarget:null,budgetOut:'auto',budgetBuy:null,budgetDays:14,budgetPenalty:4,budgetMoves:3,budgetResult:null,retroOpen:false,retroRows:[],retroPreview:null,plannerTask:'advice',plannerTaskListOpen:false,plannerAdvanced:false,plannerSequenceTool:'none',plannerManualOpen:false,plannerDetail:false,multiOptions:false,multiCalculatedAt:null,todayResult:null,todayCalculatedAt:null,todayAutoAttempt:null,todayAutoError:null,teamView:'court',marketView:'candidates',marketAdvanced:false,marketPeriod:'preset',marketDays:10,marketFrom:'',marketTo:'',marketWeekFilters:['any','any','any'],marketLimit:50,marketFocusPlayer:null,calendarQuick:'team',calendarTeamDays:7,difficultyShowAll:false,calendarFocusPlayer:null,statusScope:'mine',sportsOpen:false,sportsResult:null,sportsInputs:{fp:'',cash:'',remaining:''},creditDecisionAt:null,creditPanelOpen:false,journalPanelOpen:false,creditDirty:false,creditPage:0};
let rosterSetup=blankRosterSetup();
const root=document.getElementById('root');
function save(){UI.todayResult=null;UI.todayCalculatedAt=null;UI.todayAutoAttempt=null;UI.sportsResult=null;UI.sportsInputs={fp:'',cash:'',remaining:''};UI.chainResult=null;UI.multiResult=null;UI.budgetResult=null;S.v=5;S.lastUpdate=new Date().toISOString();try{localStorage.setItem(KEY,JSON.stringify(S));}catch{notice='Браузер не разрешил локальное сохранение. Используйте экспорт резервной копии.';}window.nbaCloudSave?.(JSON.parse(JSON.stringify(S)));}
function applyState(remote){if(!remote||!Array.isArray(remote.roster))return;rosterSetup=blankRosterSetup();UI.todayResult=null;UI.todayCalculatedAt=null;UI.todayAutoAttempt=null;UI.sportsResult=null;UI.sportsInputs={fp:'',cash:'',remaining:''};UI.chainResult=null;UI.multiResult=null;UI.budgetResult=null;S={...defaults(),...remote,v:5};saveLocalOnly();tab='today';view();}
function saveLocalOnly(){try{localStorage.setItem(KEY,JSON.stringify(S));}catch{}}
window.NBA={getState:()=>JSON.parse(JSON.stringify(S)),applyState,guestReset:()=>{S=defaults();rosterSetup=blankRosterSetup();UI.sportsResult=null;UI.sportsInputs={fp:'',cash:'',remaining:''};saveLocalOnly();view();},getAuthStatus:()=>window.NBA_CLOUD_STATUS||{state:'local',label:'На этом устройстве'},setHistory:(x)=>{NBA_HISTORY=x;view();},setTelegram:(x)=>{TG_NEWS=x;view();},setModel:(x)=>{MODEL_REPORT=x;view();},setOfficial:(x)=>{setOfficialStatus(x,'тестовая инъекция');},view:()=>view()};

function updatePlayerTeams(){
 // Most recent actual NBA club; a manual Sports.ru override takes precedence.
 const recent={};for(const row of LIVE.rows||[]){
  if(!row.id||!CLUBS[row.team])continue;
  if(!recent[row.id]||String(row.utc)>recent[row.id].utc)recent[row.id]={utc:String(row.utc),team:row.team};
 }
 for(const p of BASE.players)p.team=(S.teamOverrides||{})[p.id]||recent[p.id]?.team||ORIGINAL_TEAMS[p.id];
}
function hardCheck(ids,prices=null,cash=null){
 const errors=[],cnt=Object.fromEntries(POS.map(k=>[k,0])),teams={};let sum=0;
 if(!Array.isArray(ids)||ids.length!==10)errors.push('В составе должно быть ровно десять игроков');
 if(new Set(ids).size!==ids.length)errors.push('Игрок не может занимать два слота');
 for(const id of ids||[]){const p=P[id];if(!p){errors.push('Неизвестный игрок');continue;}cnt[p.pos]++;teams[p.team]=(teams[p.team]||0)+1;const price=prices&&prices[id]!=null?Number(prices[id]):p.start_price;sum+=Number.isFinite(price)?price:NaN;}
 for(const [k,v] of Object.entries(cnt))if(v!==2)errors.push(`${k}: необходимо два игрока, сейчас ${v}`);
 for(const [k,v] of Object.entries(teams))if(v>2)errors.push(`${k}: максимум два баскетболиста`);
 if(cash!=null&&cash<-0.001)errors.push('Недостаточно свободных средств');
 return {valid:!errors.length,errors,sum,cnt,teams};
}
function moscowWeek(ms){return window.NBATransferGuard.weekKey(ms,15);}
function calendarMoscowWeek(ms){return window.NBATransferGuard.weekKey(ms,0);}
function moscowEpoch(value){if(!value)return NaN;const v=String(value).slice(0,16);const a=Date.parse(v+':00+03:00');return Number.isFinite(a)?a:NaN;}
function moscowInput(epoch){const d=new Date(epoch+3*3600000);return d.toISOString().slice(0,16);}
let SPORTS_REFERENCE=null;
try{const api=window.NBASportsReference,raw=api&&localStorage.getItem(api.KEY);if(raw){const ref=api.validate(JSON.parse(raw),BASE.players,ORIGINAL_TEAMS);if(Date.parse(ref.last_final_utc)<=now()&&(!ref.archive_evidence||Date.parse(ref.archive_evidence.captured_at_utc)<=now()))SPORTS_REFERENCE=ref;}}catch{}
function estimatedNBAprice(id){const p=P[id];if(!p||p.catalog_extension||!Number.isFinite(p.start_price))return NaN;const total=(LIVE.rows||[]).filter(r=>r.id===id).reduce((s,r)=>s+(Number(r.fp)||0),0);return Math.max(0,p.start_price+total);}
function sportsPriceInfo(id){const override=S.prices[id],api=window.NBASportsReference,p=P[id];
 if(p?.catalog_extension&&(!api||!SPORTS_REFERENCE))return {value:NaN,source:'Нет цены Sports.ru',confirmed:false};
 if(!api||!SPORTS_REFERENCE)return {value:override!=null&&Number.isFinite(Number(override))?Number(override):estimatedNBAprice(id),source:override!=null&&Number.isFinite(Number(override))?'Ручная цена':'NBA · оценка'};
 const age=now()-Date.parse(LIVE.updated_at_utc||'');const ready=publicFeedValidated&&LIVE.mode==='live_sync'&&Number.isFinite(age)&&age>=0&&age<=24*3600000&&Date.parse(SPORTS_REFERENCE.last_final_utc)<=now();
 return api.price(SPORTS_REFERENCE,p,{value:override,reference:S.priceManualReference?.[id]},NaN,LIVE.games,ready,LIVE.rows);}
function prices(id){return sportsPriceInfo(id).value;}
function scenarioPrice(id,entered=null){if(P[id]?.catalog_extension&&!SPORTS_REFERENCE)return NaN;return window.NBASportsReference?.scenarioPrice(!!SPORTS_REFERENCE,sportsPriceInfo(id),entered)??prices(id);}
function planningPriceCheck(){
 if(!SPORTS_REFERENCE){
  const rosterBlocked=S.roster.filter(id=>P[id]?.catalog_extension);
  const draftBlocked=S.draft.map((m,i)=>P[m.out]?.catalog_extension||P[m.in_]?.catalog_extension?i:null).filter(x=>x!==null);
  if(rosterBlocked.length||draftBlocked.length)return {ready:false,estimated:false,rosterBlocked,draftBlocked};
 }
 return window.NBASportsReference?.planningPriceCheck(!!SPORTS_REFERENCE,S.roster,S.draft,sportsPriceInfo)||{ready:!SPORTS_REFERENCE,estimated:!SPORTS_REFERENCE,rosterBlocked:[],draftBlocked:[]};
}
function plannerPriceStatus(){const check=planningPriceCheck();
 if(!check.ready)return '<div class="info warning" role="status"><b>Автоподбор заблокирован: нет допустимой цены или черновик устарел.</b> '+esc(check.rosterBlocked.map(id=>(P[id]?.name||id)+': '+sportsPriceInfo(id).source).join(' · '))+(check.draftBlocked.length?' · Шаги '+check.draftBlocked.map(i=>i+1).join(', '):'')+' <button class="ghost" data-tabto="data">Сверить цены</button></div>';
 return '<div class="info warning" role="status"><b>Предварительный бюджет.</b> '+(SPORTS_REFERENCE?esc(SPORTS_REFERENCE.observed_label)+' · ': '')+'Цены из среза, расчётные и ручные могут отличаться от Sports.ru. Проверь цены, кассу и квоту перед каждой заменой. <button class="ghost" data-tabto="data">Данные и цены</button></div>';
}
function sportsPriceLabel(id){return SPORTS_REFERENCE||P[id]?.catalog_extension?sportsPriceInfo(id).source:'цена*';}
function sportsReferenceInvalidate(){UI.todayResult=null;UI.todayCalculatedAt=null;UI.todayAutoAttempt=null;UI.chainResult=null;UI.multiResult=null;UI.multiCalculatedAt=null;UI.budgetResult=null;UI.quickPreview=null;cache=null;}
function importSportsReference(raw){const api=window.NBASportsReference;if(!api)throw Error('Модуль Sports.ru не загрузился');const ref=api.validate(raw,BASE.players,ORIGINAL_TEAMS);if(Date.parse(ref.last_final_utc)>now()||(ref.archive_evidence&&Date.parse(ref.archive_evidence.captured_at_utc)>now()))throw Error('Срез из будущего');
 localStorage.setItem(api.KEY,JSON.stringify(ref));SPORTS_REFERENCE=ref;sportsReferenceInvalidate();view();return ref.quoteCount;}
function clearSportsReference(){const api=window.NBASportsReference;if(!api)return;localStorage.removeItem(api.KEY);SPORTS_REFERENCE=null;sportsReferenceInvalidate();view();}
function sportsReferencePanel(){const ref=SPORTS_REFERENCE,api=window.NBASportsReference;if(!api)return '';
 const usable=ref?BASE.players.filter(p=>Number.isFinite(prices(p.id))).length:0;
 return '<section class="card" id="sports-reference"><h2>Выгрузка Sports.ru</h2>'+
 (ref?'<p><b>'+esc(ref.observed_label)+'</b></p><p class="small">'+ref.quoteCount+' положительных котировок · '+usable+' доступны для сценариев · '+ref.eventCount+' привязанных FP</p>'+(ref.schema_version>=4?'<p class="small">'+ref.candidateCount+' строк дополнения · '+ref.candidateEventCount+' FP в дополнении · '+ref.reviewCount+' сверок NBA/ESPN</p>':''):'<p class="small">Нет локальной выгрузки: цены расчётные.</p>')+
 '<div class="horizontal"><label class="button">Импорт сверенного JSON<input id="sports-reference-file" type="file" accept="application/json,.json" style="display:none"></label>'+
 (ref?'<button class="ghost" data-action="sports-reference-clear">Удалить срез</button>':'')+'</div><p class="small">Только в этом браузере. Состав, касса и черновики не меняются. При неполных данных сохраняется последняя цена; после нового матча при точном NBA FP — расчётная. Ручная цена действует только для текущей выгрузки после явного ввода; прежние ручные значения не перекрывают новую выгрузку. Неизвестная цена или клуб блокируют автоподбор. Срез не подтверждает право на трансфер.</p></section>';}
function sportsPlayerReference(id){const q=SPORTS_REFERENCE?.players?.[id];if(!q)return '';
 const api=window.NBASportsReference;
 const items=Object.entries(SPORTS_REFERENCE.events[id]||{}).map(([gid,e])=>{const g=(LIVE.games||[]).find(g=>g.id===gid);return publicFeedValidated&&Number.isFinite(api?.fp(SPORTS_REFERENCE,P[id],g))?{...e,audit:api.fpAudit?.(SPORTS_REFERENCE,P[id],g)}:null;}).filter(Boolean).sort((a,b)=>b.utc.localeCompare(a.utc));
 const table=xs=>'<div class="tablewrap"><table><thead><tr><th>Дата МСК</th><th class="num">Sports.ru FP</th>'+(xs.some(e=>e.audit)?'<th>Независимая сверка</th>':'')+'</tr></thead><tbody>'+xs.map(e=>'<tr><td>'+dateText(e.utc)+'</td><td class="num">'+round(e.fp)+'</td>'+(xs.some(x=>x.audit)?'<td>'+esc(api.auditLabel(e.audit)||'—')+'</td>':'')+'</tr>').join('')+'</tbody></table></div>';
 return '<div class="info"><b>Sports.ru · '+esc(SPORTS_REFERENCE.observed_label)+'</b><div>Цена в срезе: '+round(q.price)+' · всего FP: '+round(q.pts)+'</div><div class="small">'+esc(sportsPriceInfo(id).source)+(sportsPriceInfo(id).reason?' · '+esc(sportsPriceInfo(id).reason):'')+'</div><div class="horizontal"><label>Ручная цена <input class="priceedit" data-price-id="'+esc(id)+'" type="number" min="1" max="20000" step="1" value="'+esc(S.prices[id]??'')+'"></label><button class="ghost" data-price-reset="'+esc(id)+'">Сбросить</button></div></div>'+
 (items.length?'<h3 class="subheading">Sports.ru · FP по календарной привязке</h3>'+table(items.slice(0,10))+(items.length>10?'<details><summary>Ещё '+(items.length-10)+' матчей</summary>'+table(items.slice(10))+'</details>':''):'');}
function sportsCatalogCandidates(){
 const ref=SPORTS_REFERENCE,api=window.NBASportsReference;if(!ref?.candidateCount||!api||S.roster.length===10&&UI.marketView!=='all')return '';
 const query=UI.search.trim().toLocaleLowerCase('ru-RU');
 let rows=Object.values(ref.market_candidates).filter(c=>(UI.position==='all'||c.pos===UI.position)&&(UI.club==='all'||c.team===UI.club)&&(!query||(c.name+' '+c.english+' '+c.team).toLocaleLowerCase('ru-RU').includes(query)));
 if(UI.marketWeekFilters?.some(w=>w!=='any'))return '<p class="small">Дополнение каталога скрыто при фильтрах по числу матчей: доступность новых игроков не подтверждена.</p>';
 if(!rows.length)return '';
 rows.sort((a,b)=>(UI.sort==='price'?b.price-a.price:0)||a.name.localeCompare(b.name,'ru'));
 const render=c=>{const events=Object.keys(c.events).map(gid=>api.candidateFp(ref,c,(LIVE.games||[]).find(g=>g.id===gid))).filter(e=>publicFeedValidated&&e).sort((a,b)=>b.utc.localeCompare(a.utc));
 const title=esc(c.name)+' · '+esc(c.team)+' · '+esc(c.pos)+' · '+round(c.price);
 const forecast=api.candidateForecasts?.(ref,c,normalizedGames(),MODEL_FORECASTS,now(),publicFeedValidated&&!!window.NBAForecastRuntime?.freshness(FORECAST_STORE,now())?.ok);
 const forecastHtml=forecast?.status==='research'?'<p class="small"><b>Рассчитанный прогноз · только просмотр</b> · до '+dateText(ref.candidate_forecasts.evidence.valid_until_utc)+' МСК</p><div class="tablewrap"><table><thead><tr><th>Матч МСК</th><th>Соперник</th><th>Ож. FP</th><th>P(игры)</th><th>Горизонт</th></tr></thead><tbody>'+forecast.rows.map(r=>'<tr><td>'+dateText(r.game_utc)+'</td><td>'+esc(r.opponent)+'</td><td>'+round(r.expected_fp,1)+'</td><td>'+round(r.p_play*100)+'%</td><td>'+({exact_lead:'точный',audited_lead_bucket:'проверенный',provisional_lead_bucket:'предварительный'}[r.support])+'</td></tr>').join('')+'</tbody></table></div>':forecast?.status==='stale_or_unverified'?'<p class="small">Прогноз устарел или не совпадает с текущим модельным срезом.</p>':forecast?.status==='no_future_exact_games'?'<p class="small">Нет будущих матчей с точным календарным совпадением.</p>':'';

 return '<details class="sports-candidate"><summary>'+title+'</summary><p class="small">'+esc(c.english)+' · NBA ID '+esc(c.nba_id)+' · цена и '+round(c.pts)+' FP в срезе Sports.ru. '+(c.catalog_id?'Кандидат на сопоставление с существующей карточкой. ':c.identity_level==='historical_only'?'Только историческая принадлежность к клубу. ':'Два источника идентификации. ')+'Не участвует в подборе замен.</p>'+forecastHtml+(events.length?'<div class="tablewrap"><table><thead><tr><th>Дата МСК</th><th>Sports.ru FP</th><th>NBA архив</th></tr></thead><tbody>'+events.map(e=>'<tr><td>'+dateText(e.utc)+'</td><td>'+round(e.fp)+'</td><td>'+(e.archive_fp===null?'н/д':round(e.archive_fp))+'</td></tr>').join('')+'</tbody></table></div>':'')+'</details>';};
 return '<details class="card sports-catalog-candidates" '+(query?'open':'')+'><summary>Дополнение каталога · '+rows.length+' из '+ref.candidateCount+'</summary><p class="small">Цены из датированной выгрузки. Матчевые прогнозы при наличии свежего совпадающего среза. Только просмотр, без замены.</p>'+rows.map(render).join('')+'</details>';
}
// No synthetic games: the verified ESPN calendar supersedes the 197-game seed.
// Live final scores take precedence over the daily calendar snapshot.
function normalizedGames(){
 if(cache?.games)return cache.games;
 const map=new Map();
 const signature=g=>`${g.home}|${g.away}|${new Date(g.epoch||Date.parse(g.utc)).toISOString().slice(0,10)}`;
 const all=CALENDAR?.games?.length>=1100 ? CALENDAR.games : BASE.static_schedule;
 for(const g of all){if(!g.home||!g.away||!g.utc)continue;map.set(signature(g),{...g,kind:CALENDAR?'espn-calendar':'static'});}
 for(const g of LIVE.schedule||[]){if(!g.home||!g.away||!g.utc)continue;map.set(signature(g),{...g,kind:'online'});}
 for(const g of LIVE.games||[]){if(!g.home||!g.away||!g.utc)continue;map.set(signature(g),{...g,kind:'online'});}
 return [...map.values()].sort((a,b)=>a.epoch-b.epoch);
}
function calendarCoverage(start=now(),days=7){
 const end=start+days*86400000;
 if(!Number.isFinite(start)||!Number.isFinite(days)||days<0||!Number.isFinite(end))return {ok:false,reason:'Некорректный период'};
 if(!CALENDAR||CALENDAR.status!=='verified_public_calendar_with_known_gaps')return {ok:false,reason:'Полный UTC-календарь пока не загружен'};
 const age=now()-Date.parse(CALENDAR.updated_at_utc||'');
 if(!Number.isFinite(age)||age<0)return {ok:false,reason:'Некорректное время обновления календаря'};
 if(age>72*3600000)return {ok:false,reason:'Календарь устарел более чем на 72 часа'};
 const knownEnd=Date.parse('2027-04-12T12:00:00Z');
 if(end>knownEnd)return {ok:false,reason:'Выбранное окно выходит за пределы календаря регулярного сезона'};
 if(start<Date.parse('2026-10-20T00:00:00Z'))return {ok:false,reason:'Начало окна находится до регулярного сезона'};
 const missing=CALENDAR.completeness?.unassigned_or_unavailable_games||0;
 const broadStart=Date.parse('2026-12-04T00:00:00Z'),cupEnd=Date.parse('2026-12-11T12:00:00Z');
 if(missing>0&&start<cupEnd&&end>broadStart){
  const proof=cupAssignmentProofV629(CALENDAR);
  // NBA Cup 101 (official release 2026-11-28): QF losers play Dec 7/9/10 ET,
  // semifinalists Dec 8/9 ET. Until the exact 30-team schedule structure is
  // proved, retain the original conservative Dec 4 guard.
  const gapStart=proof?Date.parse('2026-12-07T05:00:00Z'):broadStart;
  if(end>gapStart)return {ok:false,reason:proof?'Ещё не назначены '+missing+' матч(а) NBA Cup; неопределённость только у оставшихся участников четвертьфиналов':'В выбранном окне ещё не назначены отдельные матчи NBA Cup',
   knownFixturesUsable:!!proof,unresolvedTeams:proof?.unresolvedTeams||[],teams:proof?.teams||[],gapStart,gapEnd:cupEnd};
 }
 return {ok:true,reason:'Проверенный календарь ESPN; незакреплённые матчи Кубка исключены'};
}
function cupAssignmentProofV629(calendar){
 const c=calendar?.completeness,games=calendar?.games,missing=c?.unassigned_or_unavailable_games;
 if(!Array.isArray(games)||!Number.isInteger(missing)||missing<1||missing>4||
    c.teams!==30||c.scheduled_or_played_games!==1230-missing||games.length!==1230-missing||
    c.team_games_min!==81||c.team_games_max!==82||c.utc_timestamps!==true||
    calendar.regular_season_start_et!=='2026-10-20'||calendar.regular_season_end_et!=='2027-04-11')return null;
 // Runtime snapshots are replaced as a whole, never edited by UI. Cache the
 // proof for this exact source object, array and completeness signature.
 const key=calendar.updated_at_utc+'|'+missing+'|'+games.length;
 const cached=cupAssignmentProofV629.cache;
 if(cached?.calendar===calendar&&cached.games===games&&cached.key===key)return cached.proof;
 const teams='ATL BOS BKN CHA CHI CLE DAL DEN DET GSW HOU IND LAC LAL MEM MIA MIL MIN NOP NYK OKC ORL PHI PHX POR SAC SAS TOR UTA WAS'.split(' ');
 const pairs=new Map([
  ['ATL|PHI','2026-12-04'],['DAL|SAS','2026-12-04'],
  ['DET|BOS','2026-12-05'],['POR|MEM','2026-12-05']
 ]);
 const quarterTeams=new Set([...pairs.keys()].flatMap(x=>x.split('|')));
 const counts=Object.fromEntries(teams.map(t=>[t,0])),cup=Object.fromEntries(teams.map(t=>[t,0]));
 const ids=new Set(),signatures=new Set(),seen=new Set();
 function verify(){
  for(const g of games){
   if(!g||typeof g.id!=='string'||!g.id||ids.has(g.id)||
      !Object.hasOwn(counts,g.home)||!Object.hasOwn(counts,g.away)||g.home===g.away||
      !Number.isFinite(g.epoch)||Date.parse(g.utc)!==g.epoch||
      typeof g.et_date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(g.et_date)||
      g.et_date<'2026-10-20'||g.et_date>'2027-04-11'||
      !['scheduled','final','in_progress','live'].includes(g.status))return null;
   const signature=g.home+'|'+g.away+'|'+new Date(g.epoch).toISOString().slice(0,10);
   if(signatures.has(signature))return null;
   ids.add(g.id);signatures.add(signature);counts[g.home]++;counts[g.away]++;
   if(g.et_date>='2026-12-04'&&g.et_date<='2026-12-10'){
    if(new Date(g.epoch-5*3600000).toISOString().slice(0,10)!==g.et_date)return null;
    cup[g.home]++;cup[g.away]++;
    const pair=g.home+'|'+g.away;
    if(g.et_date<='2026-12-05'){
     if(pairs.get(pair)!==g.et_date||seen.has(pair))return null;
     seen.add(pair);
    }else{
     const qh=quarterTeams.has(g.home),qa=quarterTeams.has(g.away);
     if(qh!==qa||(qh&&g.et_date<'2026-12-07'))return null;
    }
   }
  }
  if(seen.size!==4)return null;
  const unresolved=[];
  for(const t of teams){
   if(counts[t]-cup[t]!==80)return null;
   if(counts[t]===81&&quarterTeams.has(t)&&cup[t]===1)unresolved.push(t);
   else if(counts[t]!==82||cup[t]!==2)return null;
  }
  return unresolved.length===2*missing?{teams,unresolvedTeams:unresolved}:null;
 }
 const proof=verify();
 cupAssignmentProofV629.cache={calendar,games,key,proof};
 return proof;
}
function readablePlayerCalendarV629(coverage,team){
 if(coverage?.ok)return {usable:true,partial:false};
 if(!coverage?.knownFixturesUsable||!coverage.teams?.includes(team))return {usable:false,partial:false};
 return {usable:true,partial:coverage.unresolvedTeams.includes(team)};
}
// Read-only fallback: only an entirely known rolling 24/48/72-hour window.
 // Never shorten the planner or the prospective 7-day journal.
function verifiedShortDaysV629(start=now()){
 if(!Number.isFinite(start))return null;
 return [3,2,1].find(days=>calendarCoverage(start,days).ok)||null;
}
function shortWindowSummaryV629(ids,tick,days,feedReady){
 const missing={count:null,fp:null,coverage:null};
 if(!Array.isArray(ids)||ids.length!==10||new Set(ids).size!==10||
    !Number.isFinite(tick)||![1,2,3].includes(days)||!calendarCoverage(tick,days).ok)return missing;
 const end=tick+days*86400000,duration=(end-tick-1)/86400000;
 const rows=ids.map(id=>({id,count:marketKnownGames(P[id],tick,end,tick)}));
 if(rows.some(r=>!Number.isInteger(r.count)||r.count<0))return missing;
 const count=rows.reduce((n,r)=>n+r.count,0);
 if(!feedReady)return {count,fp:null,coverage:null};
 let fp=0,model=0,fallback=0,unavailable=0,allKnown=true;
 for(const row of rows){
  const f=prediction(row.id,tick,duration);
  if(!f?.available||!Number.isFinite(f.fp)||f.games!==row.count||
     !Number.isInteger(f.modelGames)||!Number.isInteger(f.fallbackGames)||
     f.modelGames<0||f.fallbackGames<0||f.modelGames+f.fallbackGames!==row.count){
   allKnown=false;unavailable+=row.count;continue;
  }
  fp+=f.fp;model+=f.modelGames;fallback+=f.fallbackGames;
 }
 return {count,fp:allKnown&&Number.isFinite(fp)?fp:null,coverage:{model,fallback,unavailable}};
}
function shortWindowButtonV629(tick=now()){
 const days=verifiedShortDaysV629(tick);
 return days?'<button type="button" class="button short-window-button" data-action="verified-short-window">Сравнить ближайшие '+(days===1?'24 часа':days===2?'48 часов':'72 часа')+'</button>':'';
}
function advicePreflight(days=21,startEpoch=now()){
 const readiness=window.NBAAdviceReadiness;
 if(!readiness)return {ready:false,rosterReady:false,feedReady:false,reasons:['Модуль проверки данных не загрузился.']};
 const result=readiness.inspect({nowEpoch:now(),feed:LIVE,sourceVerified:publicFeedValidated,
  roster:S.roster,players:P,cash:S.cash,startEpoch,calendarReady:calendarCoverage(startEpoch,days).ok});
 const quote=planningPriceCheck();if(!quote.ready){result.ready=false;result.reasons.push('Нет допустимой цены состава или черновик устарел. Проверьте «Данные и цены».');}
 return result;
}
function coverageMessage(start,days){const x=calendarCoverage(start,days);return `<div class="info ${x.ok?'':'warning'}" role="status"><b>Календарь ${days} дней:</b> ${esc(x.reason)}. Источник: <a href="https://github.com/mih98967-afk/nba-season-lab-data/blob/main/data/schedule.json" rel="noopener noreferrer" target="_blank">GitHub / ESPN</a>.</div>`;}
function actualByPlayer(){
 if(cache?.actuals)return cache.actuals;
 const by={};for(const r of LIVE.rows||[]){(by[r.id]||(by[r.id]=[])).push(r);}
 Object.values(by).forEach(a=>a.sort((a,b)=>Date.parse(a.utc)-Date.parse(b.utc)));
 return by;
}
function ownedAt(ms){if(!S.initialRoster?.length||ms<(S.initialEpoch||0))return [];let ids=[...S.initialRoster];for(const t of [...S.executed].sort((a,b)=>a.epoch-b.epoch)){if(t.epoch<=ms){const k=ids.indexOf(t.out);if(k>=0)ids[k]=t.in_;}}return ids;}
function actualTotal(){return window.NBAScoreAudit.audit(LIVE,S,{sourceVerified:publicFeedValidated});}
// Imported weekly usage is a separate attestation, never fabricated trades.
function importedQuotaCountsV629(state,draft,tick,guard){
 if(state?.rosterOrigin!=='current_snapshot')return null;
 const a=state.openingQuota;
 if(!guard||!a||!Number.isFinite(state.initialEpoch)||!Number.isFinite(a.epoch)||
    a.epoch<state.initialEpoch||a.epoch>tick||!Number.isInteger(a.remaining)||
    a.remaining<0||a.remaining>3||!Array.isArray(state.executed)||!Array.isArray(draft))
  return {ok:false,reason:'Остаток замен на дату переноса не подтверждён'};
 const after=state.executed.filter(t=>{
  if(t?.timePrecision==='date_only'||t?.epochIsPlaceholder===true){
   const d=Date.parse(String(t.sportsRuDateMoscow||'')+'T00:00:00+03:00');
   return !Number.isFinite(d)||d+86400000>a.epoch;
  }
  return !Number.isFinite(t?.epoch)||t.epoch>=a.epoch;
 });
 const all=guard.historicalWeekBounds(state.executed,tick),post=guard.historicalWeekBounds(after,tick);
 if(all.invalid||post.invalid)return {ok:false,reason:'В журнале есть замена без допустимой даты'};
 const groups={min15:{...all.min15},max15:{...all.max15},min00:{...all.min00},max00:{...all.max00}};
 for(const [hour,suffix] of [[15,'15'],[0,'00']]){
  const key=guard.weekKey(a.epoch,hour);
  for(const kind of ['min','max']){
   const prop=kind+suffix;
   groups[prop][key]=Math.max(groups[prop][key]||0,3-a.remaining+(post[prop][key]||0));
  }
 }
 const violations=[];
 for(const t of draft){
  if(!Number.isFinite(t?.epoch)||t.epoch<state.initialEpoch||t.epoch<a.epoch){
   violations.push('Операция раньше переноса состава или сверки квоты');continue;
  }
  for(const [hour,suffix] of [[15,'15'],[0,'00']]){
   const key=guard.weekKey(t.epoch,hour);
   for(const kind of ['min','max']){
    const prop=kind+suffix;groups[prop][key]=(groups[prop][key]||0)+1;
   }
   if(suffix==='15'&&groups.max15[key]>3)violations.push('Недостаточно оставшихся замен по границе Пн 15:00 МСК, введённому остатку и журналу; проверь счётчик Sports.ru');
  }
 }
 return {ok:true,...groups,violations:[...new Set(violations)]};
}
function quotaSnapshotForStateV629(tick=now()){
 const guard=window.NBATransferGuard;
 const unknown={known:false,used15:null,used00:null,independentSportsruVerification:false};
 if(!guard||!Number.isFinite(tick))return unknown;
 const imported=S.rosterOrigin==='current_snapshot';
 const counts=imported?importedQuotaCountsV629(S,[],now(),guard):guard.historicalWeekBounds(S.executed,now());
 if(!counts||counts.invalid||(imported&&(!counts.ok||tick<S.initialEpoch)))return unknown;
 const k15=moscowWeek(tick),k00=calendarMoscowWeek(tick);
 const used15=counts.max15[k15]||0,used00=counts.max00[k00]||0;
 // The owner sets the primary reset. Retain the old diagnostic only; its
 // uncertainty must not obscure a known primary count.
 const known=used15===(counts.min15[k15]||0);
 return {known,used15:known?used15:null,used00:used00===(counts.min00[k00]||0)?used00:null,
  source:imported?'owner_snapshot_plus_recorded_moves':'private_history_only',independentSportsruVerification:false};
}
function quotaImportNoticeV629(){
 if(S.rosterOrigin!=='current_snapshot')return '';
 const q=quotaSnapshotForStateV629();
 const text=q?.known?'Оценочно осталось '+Math.max(0,3-q.used15)+' из 3 · Пн 15:00 МСК.':'Остаток ходов не подтверждён.';
 return `<section class="card roster-snapshot-note"><h3>Текущий состав перенесён</h3>
 <p>Учёт владения с ${esc(dateText(S.initialEpoch))} МСК. История до переноса не восстановлена; сезонные FP можно записать отдельно.</p>
 <p>${esc(text)} Сверяй цены, кассу и счётчик на Sports.ru.</p>
 <details><summary>Уточнить остаток замен</summary><div class="toolbar"><label>Осталось на Sports.ru сейчас<select id="snapshot-quota"><option value="">Укажи остаток</option>${[0,1,2,3].map(n=>`<option value="${n}">${n}</option>`).join('')}</select></label><button type="button" class="button" data-action="snapshot-quota-save">Сохранить остаток</button></div><p class="small">Ручная отметка. Сначала запиши уже проведённые после переноса замены и очисти устаревший черновик.</p></details></section>`;
}
function saveSnapshotQuotaV629(){
 if(S.rosterOrigin!=='current_snapshot')return;
 const raw=document.getElementById('snapshot-quota')?.value;
 if(!/^[0-3]$/.test(String(raw??'')))return showMsg('Укажи оставшиеся замены: от 0 до 3.');
 if(S.draft.length)return showMsg('Сначала проверь или очисти черновик.');
 if(!confirm('Ты сверил остаток на Sports.ru и записал все замены после переноса?'))return;
 S.openingQuota={epoch:now(),remaining:Number(raw)};save();showMsg('Отметка остатка замен обновлена. История не изменена.');
}
// No unverified numeric epoch may silently determine a weekly Sports.ru quota.
function quotaHistoryTimeUnknown(tick=now()){
 const q=quotaSnapshotForStateV629(tick);
 if(q)return !q.known;
 return true; // Fail closed when the as-of guard has not loaded.
}
function freshDecision(result,calculatedAt,days,tick=now()){
 return window.NBATodayBrief?.freshScenario({result,calculatedAt,nowMs:tick,
  signature:chainSignature(),horizonDays:days,preflightReady:advicePreflight(days,tick).ready})||null;
}
function playerActual(id){return (actualByPlayer()[id]||[]).filter(x=>x.played).slice(-12);}
const officialGameCache=new Map();let officialGameBucket=-1;
function verifiedOfficialForGame(p,g){
 const bucket=Math.floor(now()/60000);if(bucket!==officialGameBucket){officialGameCache.clear();officialGameBucket=bucket;}
 if(!p||!g)return null;
 const key=p.id+'|'+p.team+'|'+g.id+'|'+g.epoch+'|'+OFFICIAL_FEED?.updated_at_utc+'|'+FORECAST_STORE?.issued;
 if(!officialGameCache.has(key)){
  // Catalog-only historical joins are insufficient for a corrected namesake.
  // The model feed carries the exact reviewed NBA player/game identity.
  const old=!WRONG_HISTORY_SEASONS[p.id]&&OFFICIAL_FEED&&window.NBAOfficialStatus?.forGame?window.NBAOfficialStatus.forGame(OFFICIAL_FEED,p,g,P,now()):null;
  const current=!p.catalog_extension||researchForGame(p,g)?window.NBAForecastRuntime?.officialStatus(FORECAST_STORE,p,g,now())||null:null;
  const latest=[old,current].filter(Boolean).sort((a,b)=>b.reportEpoch-a.reportEpoch||b.firstSeenEpoch-a.firstSeenEpoch)[0]||null;
  officialGameCache.set(key,latest);
 }
 return officialGameCache.get(key);
}
function oldGameProjection(p,g){let old=(p.games||[]).find(x=>x.id===g.id||Math.abs(x.epoch-g.epoch)<3.1*3600e3&&x.opponent===(p.team===g.home?g.away:g.home));return old;}
function probability(p,g){
 // A recent, exactly matched NBA OUT is a game-specific fact, never a season-long OUT.
 if(verifiedOfficialForGame(p,g)?.status==='out')return 0;
 let pp=researchForGame(p,g)?.p_play;
 if(p.catalog_extension&&!Number.isFinite(pp))return NaN;
 if(!Number.isFinite(pp))pp=oldGameProjection(p,g)?.p_play;
 if(!Number.isFinite(pp))pp=Number.isFinite(p.availability_p1)?clamp(p.availability_p1,0.5,.98):.86;
 const status=S.medical[p.id]||'default';
 if(status==='out')return 0;
 if(S.riskMode==='allplay')return 1;
 if(status==='questionable')pp=Math.min(pp,.52);
 if(status==='available')pp=Math.max(pp,.96);
 if(S.riskMode==='cautious'&&status!=='available')pp-=.15;
 return clamp(pp,0,1);
}
function validatedModelSignal(p){
 // Independently backtested only for NEXT PLAYED game. The availability model is separate.
 if(MODEL_V2?.schema_version!==2||MODEL_V2?.status!=='validated_for_conditional_game')return null;
 const hist=nbaSeasons(p.id).flatMap(z=>z.game_log||[]).filter(r=>Number.isFinite(Number(r.fp))&&Number.isFinite(Number(r.min))&&Number(r.min)>0);
 const current=(actualByPlayer()[p.id]||[]).filter(r=>Number.isFinite(Number(r.fp))&&Number.isFinite(Number(r.minutes))&&Number(r.minutes)>0).map(r=>({d:String(r.utc),g:r.game_id,fp:Number(r.fp),min:Number(r.minutes)}));
 const all=[...hist,...current].sort((a,b)=>String(a.d).localeCompare(String(b.d))||String(a.g||'').localeCompare(String(b.g||'')));
 if(all.length<25)return null;
 const last10=all.slice(-10),last25=all.slice(-25),last5=all.slice(-5);
 const mean=(rows,key)=>rows.reduce((z,x)=>z+Number(x[key]),0)/rows.length;
 const params=MODEL_V2.chosen_params||{};
 const recency=Number(params.recency),oldWeight=Number(params.old_weight),minuteWeight=Number(params.minutes_weight);
 if(![recency,oldWeight,minuteWeight].every(Number.isFinite))return null;
 const base=mean(last10,'fp'),recent=mean(last5,'fp'),long=mean(last25,'fp');
 const momentum=mean(last5,'min')-mean(last10,'min');
 const rate=last10.reduce((z,x)=>z+Number(x.fp),0)/Math.max(75,last10.reduce((z,x)=>z+Number(x.min),0));
 const minutesEffect=clamp(minuteWeight*momentum*clamp(rate,0,1.5),-8,8);
 const value=clamp((1-recency)*((1-oldWeight)*base+oldWeight*long)+recency*recent+minutesEffect,-5,80);
 return {value,n:all.length,baseline:base,minutesEffect};
}
function learnedMean(p,g){if(!p)return NaN;
 const research=researchForGame(p,g);if(research)return research.mean_if_play;
 if(p.legacy_seed_use_allowed===false)return NaN;
 if(!p.forecast)return NaN;
 if(S.modelMode==='validated'){const x=validatedModelSignal(p);if(x)return x.value;}
 const historic=oldGameProjection(p,g)?.mu;
 const prior=Number.isFinite(historic)?historic:p.mean_if_play;
 const a=playerActual(p.id);if(!a.length)return prior;
 const last=a.slice(-8);let nume=0,den=0;
 last.forEach((x,i)=>{const w=Math.pow(.87,last.length-i-1);nume+=(Number(x.fp)||0)*w;den+=w;});
 const w=clamp(den/(12+den),0,.42);
 return (1-w)*prior+w*nume/den;
}
function futureGames(id,after=now(),days=7){const p=P[id];if(!p)return [];
 return normalizedGames().filter(g=>g.epoch>=after&&g.epoch<=after+days*86400000&&(g.home===p.team||g.away===p.team)&&g.status!=='final');}
function prediction(id,start=now(),days=7,readOnly=false){const p=P[id];if(!p)return {available:false};
 const coverage=calendarCoverage(start,days);
 const readable=coverage.ok?{usable:true,partial:false}:readOnly===true?readablePlayerCalendarV629(coverage,p.team):{usable:false,partial:false};
 if(!readable.usable)return {available:false,reason:coverage.reason,fp:NaN,games:null,expGames:NaN};
 const gs=futureGames(id,start,days);if(gs.length&&!p.forecast&&!gs.some(g=>researchForGame(p,g)))return {available:false,games:gs.length,partialCalendar:readable.partial,reason:'Нет оценок для назначенных матчей'};let fp=0,all=0,expGames=0,modelGames=0;
 for(const g of gs){const mu=learnedMean(p,g),q=probability(p,g);if(!Number.isFinite(mu)||!Number.isFinite(q))return {available:false,reason:'Не все матчи имеют подтверждённую оценку',fp:NaN,games:gs.length,expGames:NaN,partialCalendar:readable.partial};fp+=mu*q;all+=mu;expGames+=q;if(researchForGame(p,g))modelGames++;}
 return {available:true,fp,all,games:gs.length,expGames,modelGames,fallbackGames:gs.length-modelGames,partialCalendar:readable.partial};}
function displayRisk(p){if((S.medical[p.id]||'')==='out')return '<span class="pill bad">Указан OUT</span>';
 if((S.medical[p.id]||'')==='questionable')return '<span class="pill warn">Под вопросом</span>';
 if(p.risk>=3)return '<span class="pill warn">Проверить статус</span>';
 if(p.risk>=2)return '<span class="pill warn">Повышенный риск</span>';
 return '<span class="pill good">Базовый сценарий</span>';}
function summaryRange(ids,start=now(),days=7,n=1400){
 if(ids.some(id=>P[id]?.catalog_extension))return null;
 const groups=[];for(const id of ids){const p=P[id];if(!p||!p.forecast)continue;const games=futureGames(id,start,days),a=playerActual(id);const ref=p.noise?.length?p.noise:(p.history||[]).flatMap(x=>x.log_valid?x.log:[]).filter(Number.isFinite).map(x=>x-p.mean_if_play);const noise=(ref||[]).filter(Number.isFinite);
  groups.push({p,games,q:games.map(g=>probability(p,g)),mu:games.map(g=>learnedMean(p,g)),noise,sd:Math.max(5,(p.mean_if_play||15)*.45)});}
 let seed=123456789;function rand(){seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return (seed>>>0)/4294967296;}
 const values=[];for(let z=0;z<n;z++){let fp=0;for(const o of groups){let active=rand()<.91;let latent=(rand()-.5)*o.sd*.55;for(let i=0;i<o.games.length;i++){
  const q=o.q[i];const yes=rand()< (active?Math.min(.99,q+.04):Math.max(0,q-.10));active=yes;
  if(yes){let epsilon=o.noise.length?o.noise[Math.floor(rand()*o.noise.length)]:((rand()+rand()+rand()+rand()-2)*o.sd);fp+=o.mu[i]+epsilon+latent;}}}values.push(fp);}
 values.sort((a,b)=>a-b);return {p10:values[Math.floor(n*.1)],p90:values[Math.floor(n*.9)],p50:values[Math.floor(n*.5)],scenarios:n,kind:'сценарный, не калиброванный интервал'};
}
function currentStatus(){if(LIVE.mode==='seed_partial_verified')return 'Частичный начальный срез · проверить загрузку';if(LIVE.mode==='sync_failed_using_cache')return 'Синхронизация не удалась · сохранены прошлые данные';if(LIVE.mode==='schedule_sync_only')return 'Обновлён календарь · FP могут отставать';const updated=Date.parse(LIVE.updated_at_utc||'');if(!Number.isFinite(updated))return 'Без обновления';const age=(now()-updated)/3600000;if(age<0)return 'Некорректное время обновления NBA';if(!publicFeedValidated)return 'Срез NBA не подтверждён';if(age>24)return 'Данные старше 24 часов';if(age>6)return 'Обновлено '+Math.floor(age)+' ч назад';return 'Обновлено '+dateText(updated);}
function projectionPeriod(ids,dayCount){const xs=ids.map(id=>prediction(id,now(),dayCount));return xs.some(x=>!x.available)?NaN:xs.reduce((total,x)=>total+x.fp,0);}
// Display only. All intervals are half-open, including Sunday -> Monday.
function displayRosterSummaryV629(ids,start,end,feedReady){
 const unknown={games:null,fp:null,partial:false,missingPlayerSlots:null};
 if(!Array.isArray(ids)||ids.length!==10||new Set(ids).size!==10||
    !Number.isFinite(start)||!Number.isFinite(end)||end<=start)return unknown;
 const days=(end-start-1)/86400000;
 const rows=ids.map(id=>prediction(id,start,days,true));
 if(rows.some(f=>!Number.isInteger(f.games)||f.games<0))return unknown;
 const games=rows.reduce((n,f)=>n+f.games,0),missingPlayerSlots=rows.filter(f=>f.partialCalendar).length;
 const modelReady=feedReady===true&&rows.every(f=>f.available&&Number.isFinite(f.fp));
 const total=modelReady?rows.reduce((n,f)=>n+f.fp,0):NaN;
 return {games,fp:Number.isFinite(total)?total:null,partial:missingPlayerSlots>0,missingPlayerSlots,
  modelGames:modelReady?rows.reduce((n,f)=>n+f.modelGames,0):null,
  fallbackGames:modelReady?rows.reduce((n,f)=>n+f.fallbackGames,0):null};
}
function rosterForecastDaysV629(){return [3,7,14,21].includes(UI.teamForecastDays)?UI.teamForecastDays:7;}

function showNotice(){return notice?`<div class="info warning" role="status">${esc(notice)} <button class="ghost" data-action="dismiss">Закрыть</button></div>`:'';}
function activeScenarioNotice(){
 if((S.modelMode||'current')==='current'&&(S.riskMode||'baseline')==='baseline')return '';
 const method=S.modelMode==='research'?'новая модель FP и участия':S.modelMode==='validated'?'исследовательская модель FP v2':S.modelMode==='legacy'?'прежняя формула':'текущий прогноз';
 const missed=S.riskMode==='allplay'?'все сыграют':S.riskMode==='cautious'?'осторожный риск пропуска':'базовый риск пропуска';
 return `<div class="info warning" style="margin-bottom:13px"><b>Активен ваш сценарий:</b> ${method}; ${missed}. Это не подтверждение травм или точности FP. <button class="ghost" data-tabto="planner">Изменить в разделе «Замены»</button></div>`;
}
function modelBar(){
 const api=window.NBAForecastRuntime;if(!api||!FORECAST_STORE?.ok)return '';
 const fresh=api.freshness(FORECAST_STORE,now()),active=researchRequested();
 const title=active&&fresh.ok?'Новая модель FP и участия':active?'Новая модель ожидает обновления':'Прежняя формула FP';
 const detail=fresh.ok?'Модель v6.21 · срез '+dateText(FORECAST_STORE.issued)+' МСК · матчевые диапазоны в карточке игрока':fresh.reason+' · используется резервный расчёт';
 return `<div class="model-mode-bar"><div><strong>${esc(title)}</strong><span>${esc(detail)}</span></div><button type="button" class="ghost" data-model-choice="${active?'legacy':'research'}">${active?'Сравнить с прежней':'Включить новую модель'}</button></div>`;
}
 // Read-only player comparison. Use the exact same active scenario inputs as gameCard.
 function playerDistributionRows(store,player,entries,tick=Date.now()){
  const api=window.NBAForecastRuntime;
  return entries.map(({game,active=false,probability=null,mean=null,officialStatus:resolvedOfficial=undefined})=>{
   const base={label:(game.home===player.team?'':'@ ')+(game.home===player.team?game.away:game.home),date:dateText(game.epoch||game.utc),state:'missing',p:null,conditional:null,unconditional:null};
   const row=api.usable(store,player,game,tick,false);
   if(!row)return base;
   const current=api.effective(store,player,game,tick,resolvedOfficial);
   if(current.official_out)return {...base,state:'out',p:0,unconditional:{mean:0,intervals:null}};
   const q=active&&Number.isFinite(probability)?probability:current.p_play,mu=active&&Number.isFinite(mean)?mean:row.mean_if_play;
   const qChanged=Math.abs(q-current.p_play)>1e-7,muChanged=Math.abs(mu-row.mean_if_play)>1e-7;
   return {...base,state:active?'active':'comparison',p:q,
    conditional:{mean:mu,intervals:muChanged?null:row.conditional_intervals},
    unconditional:{mean:q*mu,intervals:qChanged||muChanged?null:current.unconditional_intervals},
    provisional:['provisional_bucket_no_coverage_claim','exact_saved_lead_limited_confirmation'].includes(row.interval_status)};
  });
 }
 function playerDistributionCard(store,player,entries,tick=Date.now()){
  if(!entries.length)return '';
  const rows=playerDistributionRows(store,player,entries,tick);
  if(!rows.some(r=>r.state!=='missing'))return '<details class="fp-distribution"><summary>Разброс FP по матчам</summary><p class="small">Нет актуальных матчевых диапазонов. Резервные оценки не показаны как распределение.</p></details>';
  const number=(x,d=1)=>Number.isFinite(x)?x.toLocaleString('ru-RU',{minimumFractionDigits:d,maximumFractionDigits:d}):'—';
  const quantities=[0];
  for(const r of rows)for(const scope of ['conditional','unconditional']){
   const v=r[scope];if(!v)continue;quantities.push(v.mean);
   for(const k of ['50','80'])if(v.intervals?.[k])quantities.push(...v.intervals[k]);
  }
  const lo=Math.floor(Math.min(...quantities)/5)*5,hi=Math.max(lo+5,Math.ceil(Math.max(...quantities)/5)*5);
  const pos=n=>Math.max(0,Math.min(100,100*(n-lo)/(hi-lo))).toFixed(4)+'%';
  const panel=(scope,level)=>{
   const ticks=Array.from({length:5},(_,i)=>lo+(hi-lo)*i/4);
   return '<div class="fp-dist-panel fp-dist-'+scope+'-'+level+'"><div class="fp-dist-axis" aria-hidden="true">'+ticks.map(t=>'<span style="left:'+pos(t)+'">'+number(t,Number.isInteger(t)?0:1)+'</span>').join('')+'</div>'+rows.map(r=>{
    const v=r[scope],pair=v?.intervals?.[level];
    const note=r.state==='out'?'OUT · подтверждён':r.state==='missing'?'Нет актуальной модели':[r.state==='comparison'?'Модель для сравнения':'',r.provisional?'Предварительный диапазон':''].filter(Boolean).join(' · ');
    const value=r.state==='out'?(scope==='unconditional'?'0 FP':'—'):v?number(v.mean)+' FP · '+(pair?number(pair[0])+'…'+number(pair[1]):'диапазон н/д'):'—';
    const track=v?'<div class="fp-dist-track" aria-hidden="true"><i class="fp-dist-zero" style="left:'+pos(0)+'"></i>'+(pair?'<i class="fp-dist-band" style="left:'+pos(pair[0])+';width:'+pos(pair[1]-pair[0]+lo)+'"></i>':'')+'<i class="fp-dist-dot" style="left:'+pos(v.mean)+'"></i></div>':'<div class="fp-dist-track fp-dist-empty"></div>';
    return '<div class="fp-dist-row" data-state="'+r.state+'"><div class="fp-dist-game"><b>'+esc(r.label)+'</b><small>'+esc(r.date)+'</small></div>'+track+'<div class="fp-dist-value"><b>'+esc(value)+'</b><small>'+(r.p===null?'':number(r.p*100,0)+'% выход')+(note?(r.p===null?'':' · ')+esc(note):'')+'</small></div></div>';
   }).join('')+'</div>';
  };
  return '<details class="fp-distribution"><summary>Разброс FP по матчам</summary><div class="fp-dist-body"><fieldset class="fp-dist-options"><legend>Уровень</legend><label><input type="radio" name="fp-dist-level" value="50" checked> 50%</label><label><input type="radio" name="fp-dist-level" value="80"> 80%</label></fieldset><fieldset class="fp-dist-options"><legend>Условие</legend><label><input type="radio" name="fp-dist-scope" value="unconditional" checked> С учётом пропуска</label><label><input type="radio" name="fp-dist-scope" value="conditional"> При выходе</label></fieldset><p class="small fp-dist-explain">Точка — средний прогноз, полоса — центральный диапазон возможных FP за матч. 50% — примерно половина исходов при подтверждённой калибровке. Среднее может быть вне диапазона, особенно при риске пропуска.</p>'+['unconditional','conditional'].flatMap(scope=>['50','80'].map(level=>panel(scope,level))).join('')+'<p class="small">Одна шкала для всех матчей и режимов · время МСК. Диапазоны не суммируются.</p></div></details>';
 }

function playerModelPanel(p,games){
 const api=window.NBAForecastRuntime;if(!api||!FORECAST_STORE?.ok||!games.length)return '';
 if(p.catalog_extension&&!games.some(g=>researchForGame(p,g)))return '<section class="player-model-panel"><h3>Матчевые прогнозы</h3><p>Нет подтверждённых прогнозов</p></section>';
 const tick=now(),entries=(p.catalog_extension?games.filter(g=>researchForGame(p,g)):games).map(g=>({game:g,active:!!researchForGame(p,g),probability:probability(p,g),mean:learnedMean(p,g),officialStatus:verifiedOfficialForGame(p,g)}));
 const cards=entries.map(({game,...opts})=>api.gameCard(FORECAST_STORE,p,game,{tick,...opts}));
 return `<section class="player-model-panel"><h3>Матчевые прогнозы</h3>${cards[0]}${playerDistributionCard(FORECAST_STORE,p,entries,tick)}${cards.length>1?`<details class="model-more-games"><summary>Ещё ${cards.length-1} матчей в ближайшие 14 дней</summary>${cards.slice(1).join('')}</details>`:''}<p class="small">Ожидаемые FP за период складываются по матчам. Границы 50/80/95% по матчам не складываются: диапазон суммы недели ещё не подтверждён.</p></section>`;
}
function difficultyPage(){
 const api=window.NBAScheduleDifficulty;if(!api)return '<div class="card"><h2>Сложность соперников</h2><p>Загружается инструмент календаря…</p></div>';
 const days=UI.difficultyDays||14,coverage=calendarCoverage(now(),days);
 return api.panel(DIFFICULTY_STORE,{games:normalizedGames(),teams:BASE.teams,clubs:CLUBS,position:UI.difficultyPosition||'ALL',days,sort:UI.difficultySort||'easiest',onlyOwned:!!UI.difficultyOwned,ownedTeams:S.roster.map(id=>P[id]?.team).filter(Boolean),tick:now(),calendarComplete:coverage.ok,calendarReason:coverage.reason,showAll:!!UI.difficultyShowAll});
}
function view(){updatePlayerTeams();cache={games:null,actuals:null};const games=normalizedGames(),actuals=actualByPlayer();cache={games,actuals};
 document.getElementById('source-status').textContent=currentStatus();document.querySelectorAll('[data-tab]').forEach(b=>{const active=b.dataset.tab===tab;b.classList.toggle('active',active);if(active)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');});document.getElementById('more-menu')?.classList.toggle('active', ['history','news','data','account'].includes(tab));
 let html=showNotice();if(['today','overview','players','planner'].includes(tab))html+=modelBar();if((tab==='overview'||tab==='players')&&S.roster.length)html+=activeScenarioNotice();if(!S.roster?.length&&(tab==='overview'||tab==='planner'))html+=onboarding();else if(tab==='today')html+=todayPage();else if(tab==='overview')html+=overview();else if(tab==='players')html+=playersPage();else if(tab==='calendar')html+=calendarPage();else if(tab==='planner')html+=plannerPage();else if(tab==='data')html+=dataPage();else if(tab==='history')html+=historyPage();else if(tab==='news')html+=newsPage();else if(tab==='account')html+=accountPage();
 root.innerHTML=html;renderModal();if(tab==='planner'&&S.modelMode==='validated')setTimeout(prefetchPlannerHistory,0);if(tab==='today')scheduleTodayAuto();}
function header(k,title,desc){return `<div class="sectiontitle"><div><div class="eyebrow">${esc(k)}</div><h1>${esc(title)}</h1><p class="sub">${esc(desc)}</p></div></div>`;}
function cardMetric(k,n,sub){return `<div class="metric"><span class="k">${k}</span><strong class="num">${n}</strong><span class="more">${sub}</span></div>`;}
function lastSeasonHistoryCaution(p){
 if(!p?.forecast)return null;
 const last=p.history?.find(h=>h.season==='2025/26');
 if(!last)return 'Нет подтверждённого прошлого сезона: оценка FP менее устойчива.';
 if(Number.isFinite(last.games)&&last.games<15)return last.games===0?
  'В 2025/26 не играл: прогноз основан на более ранних данных, вероятность выхода не калибрована.':
  'В 2025/26 сыграл только '+last.games+' матчей: роль и FP могут измениться.';
 return null;
}
function rosterRow(p,tick=now(),days=rosterForecastDaysV629()){const official=officialForRoster().find(e=>e.playerId===p.id);const a=playerActual(p.id);const last=a.length?a.at(-1):null;const pred=prediction(p.id,tick,days-1/86400000,true);const next=futureGames(p.id,tick,days-1/86400000).slice(0,2);
 return `<div class="roster-row"><div><button class="ghost person" data-player="${p.id}">${esc(p.name)}</button>${lastSeasonHistoryCaution(p)?`<span class="pill warn" title="${esc(lastSeasonHistoryCaution(p))}">Мало истории</span>`:''}${official?`<span class="pill ${window.NBAOfficialStatus.isHighRisk(official.status)?'warn':''}" title="Только точно сопоставленный официальный OUT влияет на прогноз конкретного матча; прочие статусы — предупреждение">NBA: ${esc(official.status.toUpperCase())}</span>`:''}${rosterNews(p.id).length?'<span class="pill warn" title="Неофициальный пост Telegram — требуется проверка">Новость</span>':''}<small>${p.team} · ${esc(p.pos)}</small></div><div class="v"><strong>${round(prices(p.id))}</strong><small>${esc(sportsPriceLabel(p.id))}</small></div><div class="v"><strong>${last?round(last.fp):'—'}</strong><small>посл. FP</small></div><div class="v"><strong data-roster-forecast-fp>${pred.available?round(pred.fp,1):'н/д'}</strong><small>${days} дн.${pred.partialCalendar?' · назначенные':''}</small></div><div class="v last"><strong>${next.map(g=>g.home===p.team?'· '+g.away:'@'+g.home).join(' ')||'—'}</strong><small>соперники</small></div></div>`;}
function observedOwnershipBounds(){
 return window.NBAOwnershipBounds?.estimate(LIVE,S,{sourceVerified:publicFeedValidated,nowEpoch:now()})||{available:false};
}
function scoreAuditPanel(a){
 if(a.complete===false){
  const bound=observedOwnershipBounds();
  const report=bound.available?`<div class="info"><h3>Наблюдаемые FP при неизвестных часах замен</h3>
  <p><strong>${round(bound.minimum)}–${round(bound.maximum)} FP</strong> из сыгранных матчей NBA. Возможные времена операций внутри их дат рассмотрены с учётом состава и кассы. Это <b>не официальный итог Sports.ru</b> и не статистический доверительный интервал.</p>
  <details><summary>Откуда берётся диапазон</summary><div class="small" style="margin-top:8px">${bound.windows.map(w=>`<div class="horizontal"><span>${esc(w.date.slice(8)+'.'+w.date.slice(5,7))} — ${w.gamesWithLockOnDate} матчей</span><span class="spacer"></span><strong>${round(w.minimum)}–${round(w.maximum)} FP</strong></div>`).join('')}</div>
  <p class="small">На остальных датах: ${round(bound.fixedDateFP)} FP наблюдаемых сыгранных матчей. Срез NBA: ${esc(bound.sourceUpdatedAtUtc)}.</p></details>
  <p class="small">${esc(bound.disclaimer)}</p></div>`:'';
  return `<div class="info warning" role="status"><b>Сумма NBA FP не подтверждена</b><p>Восстановлены только даты замен, не точные часы. FP Sports.ru нельзя доказать по одному NBA boxscore.</p><p class="small">${a.warnings.map(esc).join(' · ')}</p></div>${report}`;
 }

 if(!a.days.length)return '<div class="info warning">Пока нет подтверждённых сыгранных строк NBA в вашем периоде владения.</div>';
 const fmtDay=d=>d.slice(8,10)+'.'+d.slice(5,7);
 const dayRows=a.days.map(d=>`<div class="horizontal" style="margin:3px 0"><span>${fmtDay(d.day)} ET</span><span class="spacer"></span><b>${round(d.fp)} FP</b><span class="small">(${d.matches} игроко-матчей)</span></div>`).join('');
 return `<div class="info"><b>Почему NBA FP могут отличаться от Sports.ru</b><p>Из NBA boxscores до последней загруженной даты: <b>${round(a.earlierETFP)} FP</b>. За последнюю дату <b>${fmtDay(a.latestETDay)} ET</b>: ещё <b>${round(a.latestETFP)} FP</b>. Это разделение по дате данных, <b>не подтверждение официального зачёта Sports.ru</b>: последняя дата может быть предварительной.</p><p class="small">Приложение не видит персональный верхний счётчик Sports.ru. ESPN и Sports.ru могут расходиться в отдельных игроко-матчах или времени исправлений статистики. В сумме здесь показаны именно NBA boxscore FP, а не гарантированно зачтённые очки турнира.</p><details><summary>Показать все игровые дни и FP</summary><div style="margin-top:8px">${dayRows}</div></details>${a.warnings.length?`<p class="small">${esc(a.warnings.join(' · '))}</p>`:''}</div>`;
}
// A private, ephemeral comparison only. No Firebase or browser storage writes.
const SRU={
 title:"\u0421\u0432\u0435\u0440\u0438\u0442\u044c \u0441\u043e Sports.ru",
 open:"\u041f\u0440\u043e\u0432\u0435\u0440\u0438\u0442\u044c \u043f\u043e\u043a\u0430\u0437\u0430\u0442\u0435\u043b\u0438",
 close:"\u0421\u043a\u0440\u044b\u0442\u044c",
 lead:"\u0412\u0432\u0435\u0434\u0438\u0442\u0435 \u0447\u0438\u0441\u043b\u0430, \u043a\u043e\u0442\u043e\u0440\u044b\u0435 \u0441\u0435\u0439\u0447\u0430\u0441 \u0432\u0438\u0434\u043d\u044b \u043d\u0430 Sports.ru. \u0421\u0435\u0440\u0432\u0438\u0441 \u043d\u0438\u0447\u0435\u0433\u043e \u043d\u0435 \u0438\u0441\u043f\u0440\u0430\u0432\u0438\u0442 \u0430\u0432\u0442\u043e\u043c\u0430\u0442\u0438\u0447\u0435\u0441\u043a\u0438.",
 fp:"\u041e\u0447\u043a\u0438 \u0437\u0430 \u0441\u0435\u0437\u043e\u043d",
 cash:"\u0421\u0432\u043e\u0431\u043e\u0434\u043d\u044b\u0435 \u0441\u0440\u0435\u0434\u0441\u0442\u0432\u0430",
 quota:"\u041e\u0441\u0442\u0430\u043b\u043e\u0441\u044c \u0437\u0430\u043c\u0435\u043d",
 attest:"\u042f \u0442\u043e\u043b\u044c\u043a\u043e \u0447\u0442\u043e \u043f\u0440\u043e\u0432\u0435\u0440\u0438\u043b \u044d\u0442\u0438 \u0437\u043d\u0430\u0447\u0435\u043d\u0438\u044f \u043d\u0430 Sports.ru",
 run:"\u0421\u0440\u0430\u0432\u043d\u0438\u0442\u044c \u0431\u0435\u0437 \u0441\u043e\u0445\u0440\u0430\u043d\u0435\u043d\u0438\u044f",
 privacy:"\u0427\u0438\u0441\u043b\u0430 \u043d\u0435 \u0441\u043e\u0445\u0440\u0430\u043d\u044f\u044e\u0442\u0441\u044f, \u043d\u0435 \u043e\u0442\u043f\u0440\u0430\u0432\u043b\u044f\u044e\u0442\u0441\u044f \u0432 Firebase \u0438 \u0438\u0441\u0447\u0435\u0437\u043d\u0443\u0442 \u043f\u043e\u0441\u043b\u0435 \u043f\u0435\u0440\u0435\u0437\u0430\u0433\u0440\u0443\u0437\u043a\u0438 \u0441\u0442\u0440\u0430\u043d\u0438\u0446\u044b.",
 report:"\u0420\u0435\u0437\u0443\u043b\u044c\u0442\u0430\u0442 \u0441\u0432\u0435\u0440\u043a\u0438",
 captured:"\u0412\u0440\u0435\u043c\u044f \u043d\u0430 \u0432\u0430\u0448\u0435\u043c \u0443\u0441\u0442\u0440\u043e\u0439\u0441\u0442\u0432\u0435",
 noInput:"\u0412\u0432\u0435\u0434\u0438\u0442\u0435 \u0445\u043e\u0442\u044f \u0431\u044b \u043e\u0434\u0438\u043d \u043f\u043e\u043a\u0430\u0437\u0430\u0442\u0435\u043b\u044c.",
 needAttest:"\u041f\u043e\u0434\u0442\u0432\u0435\u0440\u0434\u0438\u0442\u0435, \u0447\u0442\u043e \u0441\u043c\u043e\u0442\u0440\u0438\u0442\u0435 \u043d\u0430 Sports.ru \u0441\u0435\u0439\u0447\u0430\u0441.",
 invalid:"\u041d\u0435\u043f\u0440\u0430\u0432\u0438\u043b\u044c\u043d\u043e\u0435 \u0437\u043d\u0430\u0447\u0435\u043d\u0438\u0435. FP \u2014 \u0447\u0438\u0441\u043b\u043e, \u043a\u0430\u0441\u0441\u0430 \u2014 \u043e\u0442 0 \u0434\u043e 20 000, \u0437\u0430\u043c\u0435\u043d\u044b \u2014 \u0446\u0435\u043b\u043e\u0435 \u043e\u0442 0 \u0434\u043e 3.",
 fpOwner:"Sports.ru",fpLocal:"NBA: \u043f\u0435\u0440\u0435\u0441\u0447\u0451\u0442",cashLocal:"\u0421\u0435\u0440\u0432\u0438\u0441",
 delta:"\u0420\u0430\u0437\u043d\u0438\u0446\u0430 (\u0441\u0435\u0440\u0432\u0438\u0441 \u2212 Sports.ru)",
 match:"\u0421\u043e\u0432\u043f\u0430\u0434\u0430\u0435\u0442 \u043f\u043e \u0432\u0432\u0435\u0434\u0451\u043d\u043d\u044b\u043c \u0447\u0438\u0441\u043b\u0430\u043c, \u043d\u043e \u044d\u0442\u043e \u043d\u0435 \u043d\u0435\u0437\u0430\u0432\u0438\u0441\u0438\u043c\u0430\u044f \u043f\u0440\u043e\u0432\u0435\u0440\u043a\u0430.",
 fpMismatch:"FP \u0440\u0430\u0441\u0445\u043e\u0434\u044f\u0442\u0441\u044f. \u041f\u0440\u043e\u0432\u0435\u0440\u044c\u0442\u0435 \u043f\u043e\u0441\u043b\u0435\u0434\u043d\u0438\u0435 \u043c\u0430\u0442\u0447\u0438 \u043f\u043e ET, \u0437\u0430\u0447\u0451\u0442 Sports.ru \u0438 \u0434\u0430\u0442\u044b \u0432\u043b\u0430\u0434\u0435\u043d\u0438\u044f \u0438\u0433\u0440\u043e\u043a\u0430\u043c\u0438.",
 fpCaveat:"NBA boxscore \u043c\u043e\u0436\u0435\u0442 \u043e\u0442\u043b\u0438\u0447\u0430\u0442\u044c\u0441\u044f \u043e\u0442 \u043d\u0430\u0447\u0438\u0441\u043b\u0435\u043d\u0438\u0439 Sports.ru \u0438 \u0432\u043a\u043b\u044e\u0447\u0430\u0442\u044c \u0435\u0449\u0451 \u043d\u0435 \u0437\u0430\u0447\u0442\u0451\u043d\u043d\u044b\u0435 \u0440\u0435\u0437\u0443\u043b\u044c\u0442\u0430\u0442\u044b.",
 fpStale:"\u041f\u0443\u0431\u043b\u0438\u0447\u043d\u044b\u0435 \u0434\u0430\u043d\u043d\u044b\u0435 NBA \u0443\u0441\u0442\u0430\u0440\u0435\u043b\u0438 \u0438\u043b\u0438 \u0432\u0440\u0435\u043c\u044f \u0437\u0430\u0433\u0440\u0443\u0437\u043a\u0438 \u043d\u0435\u0438\u0437\u0432\u0435\u0441\u0442\u043d\u043e.",
 cashMismatch:"\u041a\u0430\u0441\u0441\u0430 \u0440\u0430\u0441\u0445\u043e\u0434\u0438\u0442\u0441\u044f. \u041f\u0440\u043e\u0432\u0435\u0440\u044c\u0442\u0435 \u043d\u0435\u0437\u0430\u043f\u0438\u0441\u0430\u043d\u043d\u044b\u0435 \u0437\u0430\u043c\u0435\u043d\u044b \u0438 \u0444\u0430\u043a\u0442\u0438\u0447\u0435\u0441\u043a\u0438\u0435 \u0446\u0435\u043d\u044b.",
 cashMatch:"\u041a\u0430\u0441\u0441\u0430 \u0441\u043e\u0432\u043f\u0430\u0434\u0430\u0435\u0442. \u0426\u0435\u043d\u044b \u0438\u0433\u0440\u043e\u043a\u043e\u0432 \u044d\u0442\u0438\u043c \u043d\u0435 \u043f\u0440\u043e\u0432\u0435\u0440\u044f\u044e\u0442\u0441\u044f.",
 quotaLabel:"\u0421\u0447\u0451\u0442\u0447\u0438\u043a \u043f\u043e \u0436\u0443\u0440\u043d\u0430\u043b\u0443: \u041f\u043d 15:00 / \u041f\u043d 00:00",
 quotaMatched:"\u041e\u0434\u043d\u0430 \u0438\u0437 \u0433\u0438\u043f\u043e\u0442\u0435\u0437 \u0441\u043e\u0432\u043f\u0430\u0434\u0430\u0435\u0442, \u043d\u043e \u0433\u0440\u0430\u043d\u0438\u0446\u0430 \u0441\u0431\u0440\u043e\u0441\u0430 \u043d\u0435 \u0434\u043e\u043a\u0430\u0437\u0430\u043d\u0430.",
 quotaBoth:"\u041e\u0431\u0435 \u0433\u0438\u043f\u043e\u0442\u0435\u0437\u044b \u0434\u0430\u044e\u0442 \u0442\u043e\u0442 \u0436\u0435 \u043e\u0441\u0442\u0430\u0442\u043e\u043a. \u041f\u0440\u0430\u0432\u0438\u043b\u043e \u0441\u0431\u0440\u043e\u0441\u0430 \u043d\u0435 \u043e\u043f\u0440\u0435\u0434\u0435\u043b\u0438\u0442\u044c.",
 quotaNeither:"\u041d\u0438 \u043e\u0434\u043d\u0430 \u0433\u0438\u043f\u043e\u0442\u0435\u0437\u0430 \u043d\u0435 \u0441\u043e\u0432\u043f\u0430\u0434\u0430\u0435\u0442. \u041f\u0440\u043e\u0432\u0435\u0440\u044c\u0442\u0435 \u043f\u0440\u043e\u043f\u0443\u0449\u0435\u043d\u043d\u044b\u0435 \u0437\u0430\u043c\u0435\u043d\u044b \u043d\u0430 Sports.ru.",
 quotaUnknown:"\u041d\u0435\u043b\u044c\u0437\u044f \u043f\u043e\u0434\u0441\u0447\u0438\u0442\u0430\u0442\u044c \u043e\u0441\u0442\u0430\u0442\u043e\u043a \u043f\u043e \u0436\u0443\u0440\u043d\u0430\u043b\u0443. \u041f\u0440\u043e\u0432\u0435\u0440\u044c\u0442\u0435 \u0434\u0430\u0442\u044b \u043e\u043f\u0435\u0440\u0430\u0446\u0438\u0439.",
 unavailable:"\u041d\u0435 \u0443\u0434\u0430\u043b\u043e\u0441\u044c \u043f\u043e\u0441\u0447\u0438\u0442\u0430\u0442\u044c \u043f\u043e \u0438\u043c\u0435\u044e\u0449\u0438\u043c\u0441\u044f \u0434\u0430\u043d\u043d\u044b\u043c.",
 staleResult:"\u0414\u0430\u043d\u043d\u044b\u0435 NBA \u0438\u0437\u043c\u0435\u043d\u0438\u043b\u0438\u0441\u044c \u043f\u043e\u0441\u043b\u0435 \u043f\u0440\u043e\u0432\u0435\u0440\u043a\u0438. \u041f\u043e\u0432\u0442\u043e\u0440\u0438\u0442\u0435 \u0441\u0432\u0435\u0440\u043a\u0443.",
 teamHeader:"\u041d\u0435 \u0437\u0430\u0431\u0443\u0434\u044c\u0442\u0435 \u043e\u0442\u0434\u0435\u043b\u044c\u043d\u043e \u0441\u0432\u0435\u0440\u0438\u0442\u044c \u0434\u0435\u0441\u044f\u0442\u044c \u0438\u0433\u0440\u043e\u043a\u043e\u0432 \u0438 \u0434\u0430\u0442\u044b \u0437\u0430\u043c\u0435\u043d.",
 quotaTile:"\u0417\u0430\u043c\u0435\u043d\u044b \u00b7 \u0434\u0432\u0435 \u0433\u0438\u043f\u043e\u0442\u0435\u0437\u044b",
 quotaTileNote:"\u041d\u0435 \u0444\u0430\u043a\u0442\u0438\u0447\u0435\u0441\u043a\u0438\u0439 \u0441\u0447\u0451\u0442\u0447\u0438\u043a Sports.ru",
 cashTile:"\u041a\u0430\u0441\u0441\u0430 \u00b7 \u043f\u043e \u0436\u0443\u0440\u043d\u0430\u043b\u0443",
 cashTileNote:"\u041d\u0435 \u043f\u043e\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043d\u0430 \u0432 Sports.ru"
};
const sportsAmt=x=>typeof x==='number'&&Number.isFinite(x)?x.toLocaleString('ru-RU',{maximumFractionDigits:2}):'\u2014';
function sportsResultMarkup(){
 const r=UI.sportsResult;
 if(!r)return '';
 if(!r.valid){const message=r.errors.includes('OWNER_ATTESTATION_REQUIRED')?SRU.needAttest:r.errors.includes('NO_OWNER_FIELDS')?SRU.noInput:SRU.invalid;
  return `<div class="info warning" role="status">${esc(message)}</div>`;}
 const rows=[];
 if(r.checks.fp){const f=r.checks.fp;
  rows.push(`<div class="sports-check-row"><b>${SRU.fp}:</b> ${SRU.fpOwner} <strong>${sportsAmt(f.owner)}</strong> / ${SRU.fpLocal} <strong>${sportsAmt(f.calculatedNBA)}</strong>${f.difference===null?'':`<span>${SRU.delta}: <b>${sportsAmt(f.difference)} FP</b></span>`}<p class="small">${f.difference===null?SRU.unavailable:f.difference===0?SRU.match:SRU.fpMismatch} ${f.kind==='STALE_OR_UNDATED_NBA_FEED'?SRU.fpStale:''} ${SRU.fpCaveat}</p></div>`);
 }
 if(r.checks.cash){const c=r.checks.cash;
  rows.push(`<div class="sports-check-row"><b>${SRU.cash}:</b> ${SRU.fpOwner} <strong>${sportsAmt(c.owner)}</strong> / ${SRU.cashLocal} <strong>${sportsAmt(c.local)}</strong><p class="small">${c.difference===null?SRU.unavailable:c.kind==='AGREES'?SRU.cashMatch:SRU.cashMismatch}</p></div>`);
 }
 if(r.checks.quota){const q=r.checks.quota;
  const text=q.kind==='AGREES_BOTH_UNVERIFIED'?SRU.quotaBoth:q.kind==='AGREES_NEITHER'?SRU.quotaNeither:['AGREES_15_ONLY_UNVERIFIED','AGREES_00_ONLY_UNVERIFIED'].includes(q.kind)?SRU.quotaMatched:SRU.quotaUnknown;
  rows.push(`<div class="sports-check-row"><b>${SRU.quota}:</b> ${SRU.fpOwner} <strong>${sportsAmt(q.owner)}</strong> / ${SRU.quotaLabel} <strong>${sportsAmt(q.localRemaining15)} / ${sportsAmt(q.localRemaining00)}</strong><p class="small">${text}</p></div>`);
 }
 const stale=!!r.checks.fp&&Date.parse(r.checks.fp.sourceUpdatedAtUtc||'')!==Date.parse(LIVE.updated_at_utc||'');
 return `<div class="sports-check-result" role="status" aria-live="polite"><h3>${SRU.report}</h3><p class="small">${SRU.captured}: ${esc(dateText(Date.parse(r.capturedAtUtc)))}</p>${stale?`<p class="warntext">${SRU.staleResult}</p>`:''}${rows.join('')}<p class="small">${SRU.teamHeader}</p></div>`;
}
function sportsCheckPanel(){
 const vals=UI.sportsInputs||{fp:'',cash:'',remaining:''};
 return `<section class="card sports-check-card" id="sports-check"><div class="titledetail"><div><h2>${SRU.title}</h2><p class="small">${SRU.lead}</p></div><button class="button" type="button" data-action="sports-check-toggle" aria-expanded="${UI.sportsOpen}">${UI.sportsOpen?SRU.close:SRU.open}</button></div>
 ${UI.sportsOpen?`<div class="sports-check-form"><div class="formgrid">
 <label for="sports-fp">${SRU.fp}<input id="sports-fp" type="text" inputmode="decimal" autocomplete="off" placeholder="FP" value="${esc(vals.fp)}"></label>
 <label for="sports-cash">${SRU.cash}<input id="sports-cash" type="text" inputmode="decimal" autocomplete="off" placeholder="0-20000" value="${esc(vals.cash)}"></label>
 <label for="sports-remaining">${SRU.quota}<input id="sports-remaining" type="number" inputmode="numeric" min="0" max="3" step="1" autocomplete="off" placeholder="0-3" value="${esc(vals.remaining)}"></label>
 </div><label class="sports-attest"><input id="sports-confirm" type="checkbox"> ${SRU.attest}</label>
 <div class="toolbar"><button class="primary" data-action="sports-check-run" type="button">${SRU.run}</button></div>
 <p class="small">${SRU.privacy}</p>${sportsResultMarkup()}</div>`:''}</section>`;
}
function ownerCheckpointRows(){
 try{return window.NBASportsReconciliation?.checkpointRead(localStorage,S)||[];}
 catch(e){return {error:e.message||'Не удалось открыть локальные контрольные даты.'};}
}

// v6.27: owner-attested checkpoint DELTAS, not a reconstructed Sports.ru credit ledger.
// All amounts use the same two locally attested dates; no cross-date capital joins.
function ownerCheckpointDeltaPanel(rows){
 if(!Array.isArray(rows))return '';
 const moves=Array.isArray(S.executed)?S.executed:[];
 const unknownClocks=moves.filter(m=>m&&(m.timePrecision==='date_only'||m.epochIsPlaceholder===true||
  !Number.isFinite(m.epoch))).length;
 const signed=n=>(n>0?'+':'')+sportsAmt(n);
 const pairs=[];
 for(let i=1;i<rows.length;i++){
  const prev=rows[i-1],next=rows[i];
  const ownerDelta=next.fp-prev.fp;
  const bothCapital=[prev,next].every(r=>Number.isSafeInteger(r.rosterValue)&&
   Number.isSafeInteger(r.cash));
  const capitalDelta=bothCapital?
   (next.rosterValue+next.cash)-(prev.rosterValue+prev.cash):null;
  const comparison=capitalDelta===null?
   'Изменение стоимости + кассы: н/д — нужны значения на обе даты.':
   'Изменение стоимости + кассы: '+signed(capitalDelta)+
   ' ед.; разница изменений: '+signed(ownerDelta-capitalDelta)+' ед.';
  pairs.push('<div class="lined"><div><b>'+esc(prev.asOfDateMoscow)+
   ' → '+esc(next.asOfDateMoscow)+'</b> · Sports.ru: '+
   signed(ownerDelta)+' FP</div><p class="small">'+comparison+'</p></div>');
 }
 const clockNote=unknownClocks?
  'У '+unknownClocks+' замен не подтверждён точный час; привязка FP к составу у блокировки матча остаётся неопределённой.':
  'Даже если время всех замен известно, оно записано владельцем, а не подтверждено журналом Sports.ru.';
 return '<details class="checkpoint-delta-audit"><summary>Почему личные FP пока нельзя проверить автоматически</summary>'+
  '<p class="small">'+esc(clockNote)+
  ' Нет независимого поматчевого источника начисленных Sports.ru FP.</p>'+
  (pairs.length?'<p class="small">Сравнение динамики двух личных записей (не сверка с NBA boxscore):</p>'+
   pairs.slice(-4).reverse().join(''):
   '<p class="small">Добавьте две контрольные даты, чтобы видеть прирост FP. Для проверки изменения стоимости и кассы нужны оба показателя на обе даты.</p>')+
  '<p class="small">Цифры записаны владельцем; даты не фиксируют точный час обновления. Совпадение изменений не доказывает начисление FP по отдельным матчам.</p></details>';
}
function ownerCheckpointPanel(){
 const rows=ownerCheckpointRows();
 const error=Array.isArray(rows)?'':rows.error;
 const latest=Array.isArray(rows)?window.NBASportsReconciliation.checkpointSummary(rows):null;
 const dates=Array.isArray(rows)?rows.slice().reverse().map(row=>{
  const cap=row.rosterValue===null?'':` · состав ${sportsAmt(row.rosterValue)} + касса ${sportsAmt(row.cash)}`;
  return `<div class="horizontal" style="margin:6px 0"><span><b>${esc(row.asOfDateMoscow)}</b> · ${sportsAmt(row.fp)} FP${cap}</span><span class="spacer"></span><button class="ghost" type="button" data-action="owner-checkpoint-delete" data-day="${esc(row.asOfDateMoscow)}">Удалить</button></div>`;
 }).join(''):'';
 const last=latest?.latest;
 const delta=latest?.delta;
 return `<section class="card sports-check-card" id="owner-checkpoints"><div class="titledetail"><div><h2>Официальные FP · контрольные даты</h2><p class="small">Записывайте видимые вам результаты Sports.ru. Это ваша запись, а не независимое подтверждение сайтом.</p></div></div>
 ${error?`<div class="info warning" role="status">${esc(error)}</div>`:''}
 ${last?`<p><b>${sportsAmt(last.fp)} FP</b> · на ${esc(last.asOfDateMoscow)} МСК${delta===null?'':` · изменение с предыдущей даты: ${delta>=0?'+':''}${sportsAmt(delta)} FP`}</p>`:''}
 ${latest?.latestCapital?`<p class="small">Расчёт по стоимости и кассе на ${esc(latest.latestCapital.asOfDateMoscow)} МСК: ${sportsAmt(latest.latestCapital.impliedFP)} FP; Sports.ru минус расчёт на эту дату: ${sportsAmt(latest.latestCapital.officialMinusImplied)} FP. ${latest.latestCapital.sameAsLatest?"":"Это предыдущая контрольная дата, не текущий капитал."} Возможны разные моменты обновления.</p>`:''}
 ${ownerCheckpointDeltaPanel(rows)}
 <details><summary>Добавить дату или посмотреть историю</summary><div class="formgrid" style="margin-top:12px">
 <label>Дата по МСК<input id="checkpoint-day" type="date" min="2026-10-20" max="2027-06-30"></label>
 <label>FP Sports.ru<input id="checkpoint-fp" type="text" inputmode="numeric" placeholder="Например, 2504" autocomplete="off"></label>
 <label>Стоимость состава (необязательно)<input id="checkpoint-roster" type="text" inputmode="numeric" autocomplete="off"></label>
 <label>Касса (необязательно)<input id="checkpoint-cash" type="text" inputmode="numeric" autocomplete="off"></label>
 </div><label class="sports-attest"><input id="checkpoint-confirm" type="checkbox"> Я сверил дату и FP с Sports.ru</label>
 <div class="toolbar"><button class="primary" data-action="owner-checkpoint-save" type="button">Сохранить локально</button></div>
 <p class="small">Только в памяти этого браузера, без Firebase и GitHub. Не переносится автоматически на другое устройство. Для стоимости и кассы используйте значения с того же момента, что и FP.</p>
 <div class="toolbar"><button class="button" type="button" data-action="owner-reconcile-export">Скачать пакет сверки FP (JSON)</button><button class="button" type="button" data-action="owner-economics-export">Полный пакет для проверки замен (JSON)</button></div>
 <p class="small">Обычный пакет содержит личную историю замен, контрольные FP и NBA-результаты. Полный дополнительно включает отдельные локальные журналы прогнозных решений и вручную записанных цен (если они есть). Данные остаются на устройстве до вашего скачивания; ничего не отправляется автоматически. Реальная выгода замены этим не доказывается.</p>
 ${dates||'<p class="small">Контрольных дат пока нет.</p>'}</details></section>`;
}
function ownerCheckpointSave(){
 const mod=window.NBASportsReconciliation;
 try{
  const val=id=>document.getElementById(id)?.value??'';
  mod.checkpointSave(localStorage,S,{confirmed:document.getElementById('checkpoint-confirm')?.checked===true,asOfDateMoscow:val('checkpoint-day'),fp:val('checkpoint-fp'),rosterValue:val('checkpoint-roster'),cash:val('checkpoint-cash')},now());
  showMsg('Контрольная дата сохранена только в этом браузере.');view();
 }catch(e){showMsg('Контрольная дата не сохранена: '+(e.message||'ошибка'));}
}
function ownerCheckpointDelete(day){
 if(!window.confirm('Удалить локальную контрольную дату '+day+'?'))return;
 try{window.NBASportsReconciliation.checkpointDelete(localStorage,S,day,true);showMsg('Контрольная дата удалена.');view();}
 catch(e){showMsg('Не удалось удалить: '+(e.message||'ошибка'));}
}
function ownerReconciliationExport(){
 const mod=window.NBASportsReconciliation;
 if(!mod?.exportReconciliation)return showMsg('Модуль сверки не загружен.');
 if(!confirm('Скачать диагностический JSON с личным составом, историей замен и записанными очками? Файл останется у вас, без отправки в сеть.'))return;
 try{
  const pack=mod.exportReconciliation(localStorage,S,LIVE,publicFeedValidated,now());
  if(S.rosterOrigin==='current_snapshot')pack.team_history={...pack.team_history,rosterOrigin:S.rosterOrigin,season_history_complete:false,openingQuota:S.openingQuota};
  download('nba-season-lab-private-fp-reconciliation.json',pack);
  showMsg('Диагностический JSON сохранён на вашем устройстве. Для анализа прикрепите его в чат.');
 }catch(e){showMsg('Экспорт FP: '+String(e.message||e));}
}
/* Explicit one-click PRIVATE evidence bundle for future as-of evaluation.
 * Includes four independent local stores but NEVER writes them to the cloud.
 * A matching manually entered quote is not a verified exchange price / lock.
 */
function ownerEconomicsExport(){
 const fp=window.NBASportsReconciliation;
 const journal=window.NBADecisionJournal;
 const prices=window.NBAPriceEvidence;
 if(!fp?.exportReconciliation||!journal?.exportData||!journal?.creditRead||!prices?.exportData)
   return showMsg('Не загружены локальные модули для полного исследования.');
 if(!confirm('Скачать ПОЛНЫЙ ПРИВАТНЫЙ пакет?\n\nОн содержит состав, историю замен, FP, все сохранённые решения, ручные начисления по матчам и цены из этого браузера (возможно, для разных составов).\n\nФайл не отправляется в Firebase или GitHub. Не публикуйте его в открытом репозитории.'))return;
 try{
  // All four stores validate independently. Do not silently omit a corrupt one.
  const reconciliation=fp.exportReconciliation(localStorage,S,LIVE,publicFeedValidated,now());
  if(S.rosterOrigin==='current_snapshot')reconciliation.team_history={...reconciliation.team_history,rosterOrigin:S.rosterOrigin,season_history_complete:false,openingQuota:S.openingQuota};
  const decisions=journal.exportData(localStorage);
  const quotes=prices.exportData(localStorage);
  const credits=journal.creditRead(localStorage); // PR175: all decisions, not only the latest
  const observations=quotes.restored_from_file_unverified?[]:quotes.receipts;
  const checks=decisions.entries.map(entry=>{
   const cut=Date.parse(entry.captured_at_utc);
   const chosen=entry.scenario.routes[entry.scenario.chosen_index];
   const moves=chosen.moves;
   const pairs=moves.map(m=>{
    const recent=observations.filter(q=>{
     const at=Date.parse(q.observed_at_utc);
     return Number.isFinite(at)&&at<=cut&&cut-at<=3600000&&
       q.quotes[0].player_id===m.out&&q.quotes[1].player_id===m.in_&&
       q.quotes[0].price===m.assumed_sell&&q.quotes[1].price===m.assumed_buy;
    });
    const matched=recent.at(-1)||null;
    return {out:m.out,in_:m.in_,owner_quote_matches_modelled_prices:!!matched,
     quote_observed_at_utc:matched?.observed_at_utc||null,
     owner_attested_cash:matched?.cash_from_sportsru_screen??null,
     owner_attested_quota:matched?.quota_remaining_from_sportsru_screen??null,
     quote_is_independently_verified:false,
     price_at_future_execution_verified:false,
     prelock_eligibility_verified:false};
   });
   return {captured_at_utc:entry.captured_at_utc,
    horizon_days:entry.scenario.horizon_days,
    chosen_kind:chosen.kind,
    owner_price_match_count:pairs.filter(p=>p.owner_quote_matches_modelled_prices).length,
    planned_move_count:moves.length,price_pairs:pairs,
    executable_transfer_plan_proven:false,
    realized_keep_now_later_gain_proven:false};
  });
  const frozenIds=new Set(),frozenGames=new Set();
  for(const e of decisions.entries){
   for(const id of Object.keys(e.frozen_slate?.player_teams_at_capture||{}))frozenIds.add(id);
   for(const g of e.frozen_slate?.games||[])frozenGames.add(g.id);
  }
  const postDecisionSource={
    status:'public_NBA_only_unverified_Sportsru_credits',
    exported_at_utc:new Date(now()).toISOString(),
    public_source_verified_by_app:publicFeedValidated===true,
    public_source_updated_at_utc:LIVE?.updated_at_utc||null,
    frozen_game_ids:frozenGames.size,frozen_player_ids:frozenIds.size,
    games:(LIVE?.games||[]).filter(g=>frozenGames.has(g.id)).map(g=>({
      id:g.id,epoch:g.epoch,home:g.home,away:g.away,status:g.status})),
    rows:(LIVE?.rows||[]).filter(r=>frozenGames.has(r.game_id)&&frozenIds.has(r.id))
      .map(r=>({id:r.id,game_id:r.game_id,fp:r.fp,played:r.played,minutes:r.minutes,team:r.team})),
    missing_is_unknown_not_zero:true,
    actual_sportsru_credited_fp_available:false
  };
  const frozenOutcomeCoverage=decisions.entries.map(e=>({
    captured_at_utc:e.captured_at_utc,
    ...journal.inspectCoverage(e,LIVE,{nowMs:now(),sourceVerified:publicFeedValidated})
  }));
  const packageData={schema_version:1,
   kind:'NBA_SEASON_LAB_PRIVATE_ECONOMIC_EVALUATION_PACKET',
   exported_at_utc:new Date(now()).toISOString(),
   contains_private_user_data:true,local_user_requested_download_only:true,
   no_cloud_upload:true,no_sportsru_transfer_executed:true,
   proofs_not_available:['Sports.ru credited player-game outcomes',
    'independent point-in-time buy and sell quotes',
    'independent locks and remaining-transfer quota',
    'full-population participation probabilities'],
   personal_fp_reconciliation:reconciliation,
   frozen_decision_journal:decisions,
   manual_price_evidence:quotes,
   manual_sportsru_credit_reviews_unverified:credits,
   postdecision_public_nba_observations_only:postDecisionSource,
   frozen_outcome_coverage_descriptive_only:frozenOutcomeCoverage,
   prospective_price_coverage_descriptive_only:checks};
  download('nba-season-lab-private-economic-evidence.json',packageData);
  showMsg('Приватный пакет скачан: решений '+decisions.entries.length+
    ', ручных отметок цен '+quotes.receipts.length+
    ', сверок начислений '+credits.reviews.length+'. Это не проверенный результат замен.');
 }catch(e){showMsg('Полный экспорт не состоялся: '+String(e.message||e).slice(0,180));}
}
function sportsCheckRun(){
 const mod=window.NBASportsReconciliation;
 if(!mod)return showMsg(SRU.unavailable);
 const owner={fp:document.getElementById('sports-fp')?.value||'',
  cash:document.getElementById('sports-cash')?.value||'',
  remaining:document.getElementById('sports-remaining')?.value||'',
  confirmedNow:document.getElementById('sports-confirm')?.checked===true};
 UI.sportsInputs={fp:owner.fp,cash:owner.cash,remaining:owner.remaining};
 UI.sportsResult=mod.compare({owner,nowEpoch:now(),weekKey:window.NBATransferGuard.weekKey,
  service:{calculatedNBAFP:S.rosterOrigin==='current_snapshot'?NaN:actualTotal().fp,initialRosterCount:S.initialRoster?.length,
   cash:S.cash,executed:S.rosterOrigin==='current_snapshot'?null:S.executed,feedUpdatedAtUtc:LIVE?.updated_at_utc}});
 UI.sportsOpen=true;view();document.getElementById('sports-check')?.scrollIntoView({block:'start',behavior:'instant'});
}

function quotaNote(nowMs){
 return 'Игровая неделя и лимит: Пн 15:00 МСК. Остаток сверить на Sports.ru';
}
function halfCourtSvg(){return `<svg class="court-lines" viewBox="0 0 520 420" preserveAspectRatio="none" aria-hidden="true" focusable="false">
 <rect x="7" y="7" width="506" height="406" rx="13" stroke="currentColor" fill="none"/>
 <path d="M201 7 V142 H319 V7 M228 7 V97 H292 V7" stroke="currentColor" fill="none"/>
 <circle cx="260" cy="53" r="13" stroke="currentColor" fill="none"/>
 <path d="M236 28 H284" stroke="currentColor" fill="none"/>
 <path d="M201 142 A59 59 0 0 0 319 142" stroke="currentColor" fill="none" stroke-dasharray="5 8"/>
 <path d="M65 7 V80 A202 202 0 0 0 455 80 V7" stroke="currentColor" fill="none"/>
 <path d="M201 411 A59 59 0 0 1 319 411" stroke="currentColor" fill="none"/>
 </svg>`;}
function courtPlayer(pid,pos,tick=now(),days=rosterForecastDaysV629()){
 const p=P[pid];if(!p)return `<div class="court-player court-player--${pos.toLowerCase()} court-placeholder"><span class="court-role">${esc(pos)}</span><span>Нет игрока</span></div>`;
 const a=prediction(pid,tick,days-1/86400000,true);
 const official=officialForRoster().find(e=>e.playerId===pid);
 const high=!!official&&window.NBAOfficialStatus?.isHighRisk(official.status);
 const manuallyOut=S.medical?.[pid]==='out';
 const risk=manuallyOut?'Указан OUT':official?(high?'NBA: '+official.status.toUpperCase():'NBA: '+official.status.toUpperCase()):null;
 return `<button type="button" class="court-player court-player--${pos.toLowerCase()} ${high||manuallyOut?'court-player-risk':''}" data-player="${esc(pid)}" aria-label="${esc(p.name)}, ${pos}, ${esc(p.team)}. Открыть профиль игрока">
  <span class="court-card-top"><span class="court-role">${pos}</span><span class="court-club">${esc(p.team)}</span></span>
  <strong class="court-player-name">${esc(p.name)}</strong>
  <span class="court-player-price">${SPORTS_REFERENCE?'':'≈ '}${round(prices(pid))} · ${esc(sportsPriceLabel(pid))}</span>
  <span class="court-player-pred" data-roster-forecast-fp="${a.available?esc(round(a.fp,1)):'н/д'}" title="${esc(a.reason|| (a.partialCalendar?'Только назначенные матчи; календарь неполный':'Ожидаемые FP за выбранный период'))}">${a.available?`${a.games} игр · ${round(a.fp,1)} FP${a.partialCalendar?' *':''}`:'Прогноз: н/д'}</span>
  ${risk?`<span class="court-risk-label">${esc(risk)}</span>`:''}
 </button>`;
}
function teamCourt(tick=now(),days=rosterForecastDaysV629()){
 const grouped=window.NBATeamCourtLayout?.group(S.roster,P);
 const byPosition=grouped?.byPosition||Object.fromEntries(POS.map(pos=>[pos,S.roster.filter(id=>P[id]?.pos===pos)]));
 return `<div class="court-pair" aria-label="Моя команда на баскетбольной площадке">${[0,1].map(i=>`<section class="half-court" aria-label="Пятёрка ${i+1}">
  <div class="court-head"><strong>Пятёрка ${i+1}</strong><span>1 × PG · SG · SF · PF · C</span></div>
  <div class="court-surface">${halfCourtSvg()}
  ${['PG','SG','SF','PF','C'].map(pos=>courtPlayer(byPosition[pos][i],pos,tick,days)).join('')}
  </div></section>`).join('')}</div>`;
}
function teamRosterPanel(){
 const court=UI.teamView!=='list',tick=now(),days=rosterForecastDaysV629();
 const coverage=calendarCoverage(tick,days-1/86400000);
 const partial=coverage.knownFixturesUsable&&S.roster.some(id=>coverage.unresolvedTeams.includes(P[id]?.team));
 return `<section class="card team-roster-panel"><div class="titledetail team-roster-header"><div><h2>Мои 10 игроков</h2><p class="small">Две условные пятёрки, обе участвуют в fantasy. Нажмите на игрока для статистики.</p></div>
 <div class="view-switch" role="group" aria-label="Представление состава"><button type="button" data-team-view="court" class="${court?'selected':''}" aria-pressed="${court}">Площадка</button><button type="button" data-team-view="list" class="${!court?'selected':''}" aria-pressed="${!court}">Список</button></div></div>
 <div class="team-forecast-period"><div class="view-switch" role="group" aria-label="Горизонт прогноза состава">${[3,7,14,21].map(d=>`<button type="button" data-roster-forecast-days="${d}" class="${d===days?'selected':''}" aria-pressed="${d===days}">${d} дн.</button>`).join('')}</div><span class="small">До ${dateText(tick+days*86400000)} МСК (не включая)</span></div>
 ${partial?'<p class="small warntext">* У отдельных игроков календарь неполный: FP только по уже назначенным матчам, не итог за весь период.</p>':!coverage.ok&&!coverage.knownFixturesUsable?`<p class="small warntext">${esc(coverage.reason)}. Выбери короткий период.</p>`:''}
 ${court?teamCourt(tick,days):POS.map(pos=>`<div class="poshead">${esc(POSRU[pos])} · ${pos}</div>`+S.roster.filter(id=>P[id]?.pos===pos).map(id=>rosterRow(P[id],tick,days)).join('')).join('')}
 <p class="court-source-note">* Цены ориентировочные, если не подтверждены вручную. FP — модельный прогноз по календарю, не зачёт Sports.ru.</p></section>`;
}

function scheduleTodayAuto(){
 // One bounded, read-only 7-day comparison. It is never a Sports.ru transfer.
 if(tab!=='today'||!S.roster?.length||!window.NBAMultiPlanner)return;
 const stamp=now(),start=stamp+20*60000,signature=chainSignature();
 const key=signature+'|'+Math.floor(stamp/(30*60000));
 if(!advicePreflight(7,start).ready)return;
 if(UI.todayAutoAttempt===key&&(freshDecision(UI.todayResult,UI.todayCalculatedAt,7,stamp)||UI.todayAutoError))return;
 UI.todayAutoAttempt=key;UI.todayAutoError=null;
 setTimeout(()=>{
  if(tab!=='today'||UI.todayAutoAttempt!==key||chainSignature()!==signature)return;
  try{
   const result=window.NBAMultiPlanner.plan({
    roster:S.roster,players:P,candidates:BASE.players,existingDraft:S.draft,
    nowEpoch:now(),whenEpoch:now()+20*60000,horizonDays:7,
    opportunityPenalty:4,maxMoves:2,maxRoutes:5,
    priceOf:prices,validateDraft:planResult,coverage:calendarCoverage,
    scorePlayer:scenarioScorePlayer,
    project:(moves,a,b)=>rangeMean(S.roster,moves,a,b),
    isCandidateAvailable:id=>S.medical[id]!=='out',focusIds:[]
   });
   if(result?.ready){result.signature=signature;UI.todayResult=result;UI.todayCalculatedAt=now();}
   else{UI.todayResult=null;UI.todayAutoError=result?.reason||'Не удалось построить проверяемое сравнение.';}
  }catch(e){UI.todayResult=null;UI.todayAutoError='Сравнение не удалось выполнить; попробуй ручной расчёт.';}
  if(tab==='today')view();
 },0);
}

/* v6.28: report exact model player-game COVERAGE, not accuracy or verified credits.
 * Compare KEEP and a proposed route on the same window at individual T-30 locks.
 */
function todayForecastCoverageV628(roster,players,games,start,days,modelCovers,moves=[],fallbackCovers=()=>true){
 const failed={available:false,modelled:null,fallback:null,total:null};
 const finite=x=>typeof x==='number'&&Number.isFinite(x);
 if(!Array.isArray(roster)||roster.length!==10||new Set(roster).size!==10||
    !players||typeof players!=='object'||!Array.isArray(games)||
    !finite(start)||!Number.isInteger(days)||days<1||days>28||
    typeof modelCovers!=='function'||typeof fallbackCovers!=='function'||!Array.isArray(moves))return failed;
 const end=start+days*86400000;
 if(!finite(end)||roster.some(id=>typeof id!=='string'||!players[id]?.team))return failed;
 const sequence=moves.map((m,i)=>({...m,order:i})).sort((a,b)=>a.epoch-b.epoch||a.order-b.order);
 if(sequence.some(m=>!m||typeof m.out!=='string'||typeof m.in_!=='string'||
    m.out===m.in_||!finite(m.epoch)||m.epoch>end))return failed;
 const relevant=games.filter(g=>g&&finite(g.epoch)&&g.epoch>=start&&g.epoch<end&&g.status!=='final')
   .sort((a,b)=>a.epoch-b.epoch);
 const unique=new Set();
 let total=0,modelled=0,missing=0;
 for(const game of relevant){
  if(typeof game.id!=='string'||!game.id||unique.has(game.id)||
     typeof game.home!=='string'||!game.home||
     typeof game.away!=='string'||!game.away||game.home===game.away)return failed;
  unique.add(game.id);
  const owned=roster.slice(),lock=game.epoch-30*60000;
  for(const move of sequence){
   if(move.epoch>lock)break;
   const idx=owned.indexOf(move.out);
   if(idx<0||owned.includes(move.in_)||!players[move.in_]?.team)return failed;
   owned[idx]=move.in_;
  }
  for(const id of owned){
   const p=players[id];
   if(!p||typeof p.team!=='string'||!p.team)return failed;
   if(p.team===game.home||p.team===game.away){
    total++;
    let exact=false;
    try{exact=modelCovers(p,game)===true;if(!exact&&fallbackCovers(p,game)!==true)missing++;}catch{return failed;}
    if(exact)modelled++;
   }
  }
 }
 return {available:true,modelled,fallback:total-modelled-missing,missing,total,
  note:'Coverage is a count of usable exact player-game forecasts, not accuracy or confirmed Sports.ru credit.'};
}
// Today v4: exact fantasy-week boundaries, arena civil weekdays; display only.
const TODAY_ARENA_ZONE_V4=Object.fromEntries([
 ['America/New_York','ATL BOS BKN CHA CLE DET IND MIA NYK ORL PHI TOR WAS'],
 ['America/Chicago','CHI DAL HOU MEM MIL MIN NOP OKC SAS'],
 ['America/Denver','DEN UTA'],['America/Phoenix','PHX'],
 ['America/Los_Angeles','GSW LAC LAL POR SAC']
].flatMap(([zone,clubs])=>clubs.split(' ').map(club=>[club,zone])));
const TODAY_CLUB_COLOR_V4={ATL:'#a43522',BOS:'#126345',BKN:'#494949',CHA:'#00656c',CHI:'#ad1935',CLE:'#793047',DAL:'#185678',DEN:'#25446d',DET:'#154b9b',GSW:'#245497',HOU:'#a3263a',IND:'#796020',LAC:'#a52a39',LAL:'#5d3182',MEM:'#375485',MIA:'#862b42',MIL:'#1f573d',MIN:'#1c5069',NOP:'#775221',NYK:'#155a9a',OKC:'#0f6394',ORL:'#095998',PHI:'#17518b',PHX:'#59378e',POR:'#902e27',SAC:'#59378e',SAS:'#4f5054',TOR:'#8e2639',UTA:'#56428b',WAS:'#803245'};
function todayArenaDayV4(g){
 const zone=TODAY_ARENA_ZONE_V4[g.home];
 if(!zone||!Number.isFinite(g.epoch))return null;
 const parts=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(g.epoch).map(x=>[x.type,x.value]));
 const date=parts.year+'-'+parts.month+'-'+parts.day;
 return {date,weekday:(new Date(date+'T12:00:00Z').getUTCDay()+6)%7,zone};
}
function todayGameFPV4(p,g,tick,feedReady,calendarReady,actuals){
 const arena=todayArenaDayV4(g),past=g.epoch<tick||g.status==='final';
 const matching=actuals.filter(r=>r.game_id===g.id&&(r.team===g.home||r.team===g.away));
 const exact=matching.length===1?matching[0]:null;
 const status=past?null:verifiedOfficialForGame(p,g);
 let fp=null,source='Н/д',kind='unknown';
 if(past){
  const sports=publicFeedValidated&&typeof SPORTS_REFERENCE!=='undefined'&&SPORTS_REFERENCE?window.NBASportsReference?.fp(SPORTS_REFERENCE,p,g):null;
  if(Number.isFinite(sports)){fp=sports;source='Sports.ru · срез, привязка по календарю';const audit=window.NBASportsReference?.fpAudit(SPORTS_REFERENCE,p,g);if(audit)source+=' · '+window.NBASportsReference.auditLabel(audit);kind='actual';}
  else if(publicFeedValidated&&g.status==='final'&&exact&&exact.played===true&&Number.isFinite(exact.fp)){
   fp=exact.fp;source='Факт NBA (не начисление Sports.ru)';kind='actual';
  }
 }else if(calendarReady&&feedReady){
  if(status?.status==='out'){fp=0;source='Подтверждённый NBA OUT';kind='out';}
  else{
   const mu=learnedMean(p,g),q=probability(p,g);
   if(Number.isFinite(mu)&&Number.isFinite(q)){
    fp=mu*q;kind=researchForGame(p,g)?'model':'fallback';
    source=kind==='model'?'Матчевая модель FP':'Резервная оценка FP';
   }
  }
 }
 return {g,arena,past,fp,source,kind,status};
}
function todayPlayerWeeksV4(p,tick,feedReady,games,actuals){
 const first=fantasyWeekStartV629(tick);
 const relevant=games.filter(g=>Number.isFinite(g.epoch)&&g.epoch>=first&&g.epoch<first+21*86400000&&
  (p.team===g.home||p.team===g.away||(g.epoch<tick&&actuals.some(r=>r.game_id===g.id&&(r.team===g.home||r.team===g.away)))));
 return [0,1,2].map(i=>{
  const start=first+i*7*86400000,end=start+7*86400000;
  const covered=calendarCoverage(start,7).ok;
  const entries=relevant.filter(g=>g.epoch>=start&&g.epoch<end).map(g=>todayGameFPV4(p,g,tick,feedReady,covered,actuals));
  const slots=Array.from({length:7},()=>[]);
  const unplaced=[];
  for(const x of entries){if(x.arena)slots[x.arena.weekday].push(x);else unplaced.push(x);}
  const sum=rows=>rows.length===0?0:rows.some(x=>x.fp===null)?null:rows.reduce((n,x)=>n+x.fp,0);
  return {start,end,covered,entries,slots,unplaced,actual:covered&&publicFeedValidated?sum(entries.filter(x=>x.past)):null,forecast:covered&&feedReady?sum(entries.filter(x=>!x.past)):null,
   total:covered&&feedReady?sum(entries):null};
 });
}
function todayFPTextV4(x){return Number.isFinite(x)?round(x,1):'?';}
function todayWeekRowV4(w,summary,tick){
 const d=marketISO(w.start).slice(5).split('-').reverse().join('.');
 const label=d+' · '+(w.covered?w.entries.length:'н/д')+' матчей';
 if(summary)return '<span class="today-fp-week today-fp-summary" aria-label="'+esc(label)+'"><span class="today-fp-date">'+d+'</span>'+
  [w.actual,w.forecast,w.total].map((x,i)=>'<span class="today-fp-cell '+(i===0?'is-past':'')+'" title="'+[typeof SPORTS_REFERENCE!=='undefined'&&SPORTS_REFERENCE?'Факт Sports.ru / NBA':'Факт NBA','Прогноз','Сумма (факт + прогноз)'][i]+'">'+todayFPTextV4(x)+'</span>').join('')+'</span>';
 const cells=w.slots.map((xs,i)=>{
  const day=w.start+i*86400000;
  if(!xs.length)return '<span class="today-fp-cell is-empty '+(day+86400000<=tick?'is-past':'')+'" title="'+(w.covered?'Матч не назначен':'Календарь не подтверждён')+'">'+(w.covered?'·':'?')+'</span>';
  return '<span class="today-fp-slot">'+xs.map(x=>{
   const title=x.arena.date+' · '+x.g.away+' @ '+x.g.home+' · '+x.source+' · '+(x.fp===null?'н/д':todayFPTextV4(x.fp)+' FP');
   return '<span class="today-fp-cell '+(x.past?'is-past ':'')+(todayFPTextV4(x.fp).length>4?'is-compact ':'')+'is-'+x.kind+'" title="'+esc(title)+'" aria-label="'+esc(title)+'">'+todayFPTextV4(x.fp)+(x.kind==='fallback'?'<sup>*</sup>':'')+'</span>';
  }).join('')+'</span>';
 }).join('');
 return '<span class="today-fp-week" aria-label="'+esc(label)+'"><span class="today-fp-date">'+d+'</span><span class="today-fp-count">'+(w.covered?w.entries.length:'?')+'</span>'+cells+'</span>'+
  (w.unplaced.length?'<span class="today-fp-unplaced">? · '+w.unplaced.length+' матч(а) без civil date арены</span>':'');
}
function todayCardsV4(tick,valid,official,quotaText){
 const grouped=window.NBATeamCourtLayout?.group(S.roster,P);
 const byPosition=grouped?.byPosition||Object.fromEntries(POS.map(pos=>[pos,S.roster.filter(id=>P[id]?.pos===pos)]));
 const games=normalizedGames(),actuals=actualByPlayer(),summary=UI.todayFPMode==='week';
 const card=(id,pos)=>{
  const p=P[id];if(!p)return '';
  const weeks=todayPlayerWeeksV4(p,tick,valid.feedReady,games,actuals[id]||[]);
  const next=games.find(g=>g.epoch>=tick&&g.status!=='final'&&(g.home===p.team||g.away===p.team));
  const nextVerified=next&&calendarCoverage(tick,(next.epoch-tick+1)/86400000).ok;
  const report=official.find(e=>e.playerId===id);
  const manual=S.medical?.[id]==='out'?'OUT (ручн.)':S.medical?.[id]==='questionable'?'Под вопросом (ручн.)':'';
  const risk=report?'NBA '+report.status.toUpperCase():manual;
  const nextStatus=nextVerified?verifiedOfficialForGame(p,next):null;
  const status=risk||(nextStatus?.status==='out'?'NBA OUT':'');
  const lock=nextVerified?next.epoch-30*60000:null;
  const nextText=nextVerified?(p.team===next.home?'vs '+next.away:'@ '+next.home):'Матч н/д';
  const price=Number.isFinite(prices(id))?round(prices(id)):'н/д';
  return '<button type="button" data-player="'+esc(id)+'" class="today-player-v4 '+(status?'has-risk ':'')+'today-position-'+pos.toLowerCase()+'" style="--club:'+ (TODAY_CLUB_COLOR_V4[p.team]||'#62574a')+'" aria-label="'+esc(p.name+', '+p.team+', '+pos+' — открыть игрока')+'">'+
   '<span class="today-player-band"><span><b>'+esc(p.team)+'</b><span class="today-pos">'+esc(pos)+'</span></span><span title="'+esc(SPORTS_REFERENCE?sportsPriceInfo(id).source:'Цена в сервисе, сверь Sports.ru')+'">'+(sportsPriceInfo(id).kind==='dated'?'':'≈ ')+esc(price)+'</span></span>'+
   '<span class="today-player-identity"><strong title="'+esc(p.name)+'">'+esc(p.name)+'</strong>'+
   '<span class="today-next-v4"><b>'+esc(nextText)+'</b><span title="Блокировка T−30 МСК">'+(lock===null?'':lock<=tick?'🔒 Закрыто':'🔒 '+dateText(lock))+'</span></span>'+
   (status?'<span class="today-player-alert">'+esc(status)+'</span>':'')+'</span>'+
   '<span class="today-matchgrid-v4 '+(summary?'is-summary':'')+'">'+(summary?'<span class="today-fp-week today-fp-summary today-fp-labels"><span>Неделя</span><span>Факт</span><span>Прогноз</span><span>Всего</span></span>':'')+weeks.map(w=>todayWeekRowV4(w,summary,tick)).join('')+'</span></button>';
 };
 const manualRisks=S.roster.filter(id=>['out','questionable'].includes(S.medical?.[id])&&!official.some(e=>e.playerId===id));
 const signals=[...official.map(e=>({id:e.playerId,text:(P[e.playerId]?.name||e.playerName)+' · NBA '+e.status.toUpperCase()})),...manualRisks.map(id=>({id,text:P[id]?.name+' · '+(S.medical[id]==='out'?'OUT':'под вопросом')+' (ручн.)'}))];
 return '<section class="today-roster-v4" aria-label="Состав, три недели"><div class="today-roster-toolbar"><div class="today-roster-balance"><span>'+esc(dateText(tick))+' МСК</span><b>Касса '+(valid.cashReady?round(S.cash):'н/д')+'</b><span>'+esc(quotaText)+'</span></div>'+
  '<div class="view-switch" role="group" aria-label="FP"><button data-action="today-fp-games" aria-pressed="'+(!summary)+'">По матчам</button><button data-action="today-fp-week" aria-pressed="'+summary+'">За неделю</button></div></div>'+
  (signals.length?'<div class="today-roster-signals">'+signals.map(s=>'<button type="button" data-player="'+esc(s.id)+'">'+esc(s.text)+'</button>').join('')+'</div>':'')+
  '<div class="today-courts-v4">'+[0,1].map(i=>'<div class="today-surface-v4" aria-label="Пятёрка '+(i+1)+'">'+halfCourtSvg()+['PF','C','SG','SF','PG'].map(pos=>card(byPosition[pos][i],pos)).join('')+'</div>').join('')+'</div>'+
  '<div class="today-fp-legend"><span>'+ (SPORTS_REFERENCE?'Прошедшие дни · Sports.ru (срез) / NBA · источник в ячейке':'Приглушено — прошедшие дни · факты NBA, не начисления Sports.ru')+'</span><span>FP — прогноз · * резервная оценка · ? н/д</span><span>Дни арены · недели Пн 15:00 МСК</span></div></section>';
}

function todayPage(){
 const tick=now(), valid=advicePreflight(7,tick),complete=valid.rosterReady;
 const updated=Date.parse(LIVE?.updated_at_utc||'');
 const liveAge=Number.isFinite(updated)?(tick-updated)/3600000:NaN;
 const feedMode=publicFeedValidated?LIVE?.mode:'unverified';
 const short=calendarCoverage(tick,7),long=calendarCoverage(tick,21);
 const shortDays=!short.ok?verifiedShortDaysV629(tick):null;
 const displayDays=short.ok?7:shortDays;
 const official=complete?officialForRoster().filter(e=>!e.stale&&window.NBAOfficialStatus?.isHighRisk(e.status)):[];
 const officialRiskNames=[...new Set(official.map(e=>P[e.playerId]?.name||e.playerName))];
 const manualOutCount=complete?S.roster.filter(id=>S.medical?.[id]==='out').length:0;
 const telegramCount=complete?S.roster.filter(id=>rosterNews(id).length).length:0;
 const result=freshDecision(UI.todayResult,UI.todayCalculatedAt,7,tick);
 const best=result?.ready&&result.horizonDays===7?result.routes?.[0]:null;
 const bestExplanation=best?explainMulti(best,result):null;
 const verifiedExplanation=bestExplanation?.ready===true;
 const ownerMarket=best?.moves?.length?ownerMarketReadiness(best):null;
 const fragileBest=best?.moves?.map(m=>P[m.in_]).filter(Boolean).find(p=>lastSeasonHistoryCaution(p));
 const forecast7=complete&&valid.feedReady&&short.ok?projectionPeriod(S.roster,7):NaN;
 const forecast21=complete&&valid.feedReady&&long.ok?projectionPeriod(S.roster,21):NaN;
 const games7=complete&&short.ok?S.roster.reduce((n,id)=>n+futureGames(id,tick,7).length,0):null;
 const games21=complete&&long.ok?S.roster.reduce((n,id)=>n+futureGames(id,tick,21).length,0):null;

 // Freshness of a global model snapshot does not certify per-player-game coverage.
 // Compare the same 7-day window; future purchases take effect only before T-30.
 const coverageStart=best&&verifiedExplanation?result.start:tick;
 const modelCovers=(p,g)=>!!researchForGame(p,g);
 const fallbackCovers=(p,g)=>Number.isFinite(learnedMean(p,g))&&Number.isFinite(probability(p,g));
 const coverageReady=complete&&valid.feedReady&&short.ok;
 const keepCoverage=coverageReady?
  todayForecastCoverageV628(S.roster,P,normalizedGames(),coverageStart,7,modelCovers,[],fallbackCovers):null;
 const planCoverage=coverageReady&&best&&verifiedExplanation&&best.moves?.length?
  todayForecastCoverageV628(S.roster,P,normalizedGames(),coverageStart,7,modelCovers,best.moves,fallbackCovers):null;
 const coverageCount=x=>!x?.available?'н/д':!x.total?'нет матчей':
  x.modelled+'/'+x.total+' игроко-матчей · '+x.fallback+' резерв'+(x.missing?' · '+x.missing+' н/д':'');
 const coverageDescription=!coverageReady?'н/д — сначала подтвердить источники':
  !keepCoverage?.available?'н/д — проверить календарь и состав':
  planCoverage?.available?'KEEP '+coverageCount(keepCoverage)+' · план '+coverageCount(planCoverage):
  coverageCount(keepCoverage);
 const reportQuality=window.NBAOfficialStatus?.validate(OFFICIAL_FEED);
 const officialFeedReady=!!reportQuality?.ok&&Number.isFinite(reportQuality.updatedAt)
   &&tick>=reportQuality.updatedAt&&tick-reportQuality.updatedAt<=12*3600000;
 const brief=window.NBATodayBrief?.build({rosterCount:S.roster?.length||0,rosterValid:valid.rosterReady,cashReady:valid.cashReady,feedVerified:publicFeedValidated,feedAgeHours:liveAge,feedMode,officialFeedReady,
  calendar7:short.ok,calendar21:long.ok,officialRiskNames,manualOutCount,telegramCount,
  fp7:forecast7,fp21:forecast21,games7,games21,
  resultFresh:!!best,bestRoute:best,bestExplanationVerified:verifiedExplanation,resultDays:result?.horizonDays,
  marketReady:ownerMarket?.ready===true&&!quotaHistoryTimeUnknown(tick),
  // Multi-slot and chained plans that start at today's decision time require
  // the same manual Sports.ru quote/quota gate as a single NOW proposal.
  firstMoveSoon:!!best?.moves?.some(m=>Number.isFinite(m.epoch)&&
    m.epoch>=tick-60000&&m.epoch<=tick+30*60000),
  historicalQuotaTimesUnverified:quotaHistoryTimeUnknown(tick),
  marketReason:quotaHistoryTimeUnknown(tick)?'В прошлых заменах известны только даты: сверь остаток ходов на Sports.ru.':ownerMarket?.reasons?.[0],
  modelCaution:fragileBest?`У ${fragileBest.name} мало матчей в сезоне 2025/26: прогноз менее устойчив.`:null})||{state:'blocked',title:'Не удалось загрузить модуль решений',description:'Проверь источники и повтори после обновления.',reasons:['Расчётные показатели временно недоступны.'],shortFP:null,longFP:null,games7:null,games21:null};
 const primary=brief.state==='onboarding'||brief.state==='fix_roster'
   ?'<button type="button" class="primary today-primary" data-tabto="overview">Добавить состав</button>'
   :brief.state==='blocked'
     ?'<button type="button" class="primary today-primary" data-tabto="data">Проверить источники</button>'
     :brief.state==='risk'
       ?'<button type="button" class="primary today-primary" data-tabto="news">Проверить статусы игроков</button>'
       :brief.state==='market'
         ?'<button type="button" class="primary today-primary" data-action="market-review-best">Проверить цены Sports.ru</button>'
         :`<button type="button" class="primary today-primary" data-action="today-review">${brief.hasResults?'Посмотреть план и альтернативы':'Сравнить варианты замен'}</button>`;
 const secondary=brief.state==='onboarding'?''
   :brief.state==='risk'?'<button type="button" class="button" data-action="today-review">Сравнить с учётом риска</button>'
   :brief.state==='blocked'?'<button type="button" class="button" data-tabto="planner">Открыть планировщик</button>'
   :'<button type="button" class="button" data-tabto="overview">Моя команда</button>';
 const displayWindow=days=>complete?displayRosterSummaryV629(S.roster,tick,tick+days*86400000,valid.feedReady):{fp:null,games:null,partial:false};
 const fact=(s,days)=>`<section class="today-window" data-today-forecast-days="${days}" data-partial-calendar="${s.partial}"><div class="today-window-head"><b>${days} ${days===21?'день':'дней'}</b><span data-today-games>${s.games===null?'Матчи: н/д':s.games+' игроко-матчей'+(s.partial?' назначено':'')}</span></div><strong data-today-fp>${s.fp===null?'н/д':round(s.fp,1)+' FP'}</strong><p>${s.partial?'Только назначенные матчи. У '+s.missingPlayerSlots+' игроков календарь неполный.':s.fp===null?'Нет проверенного прогноза':'Без замен'}${s.fp===null&&s.partial?' Для известных игр тоже нет полной оценки.':''}</p>${s.fp!==null?`<p class="small">${s.modelGames} модель · ${s.fallbackGames} резерв</p>`:''}</section>`;
 const reasons=brief.reasons.map((r,i)=>`<li><span aria-hidden="true">${i+1}</span><p>${esc(r)}</p></li>`).join(''); 
 const quickRoute=best&&verifiedExplanation&&['scenario','market'].includes(brief.state)?
  '<div class="today-quick-route" role="group" aria-label="Предлагаемый сценарий">'+
  '<div class="today-quick-head"><span>7 дней · до 2 замен</span><strong>'+
  (best.net>=0?'+':'')+round(best.net,1)+' FP</strong></div>'+
  (best.moves.length?best.moves.slice(0,2).map(m=>
   '<div class="today-quick-step"><b>'+esc(P[m.out]?.name||m.out)+' → '+
   esc(P[m.in_]?.name||m.in_)+'</b><span>'+dateText(m.epoch)+' МСК</span></div>').join(''):
   '<b>Оставить состав</b>')+
  '<div class="today-quick-foot">После резерва за замены. Цены и статусы нужно проверить.'+
  (planCoverage?.available&&planCoverage.fallback>0?
   ' В плане '+planCoverage.fallback+' из '+planCoverage.total+
   ' игроко-матчей рассчитаны резервной формулой, а не свежим матчевым прогнозом.':'')+
  (planCoverage?.available&&planCoverage.missing>0?' Нет численной оценки для '+planCoverage.missing+' игроко-матчей.':'')+
  '</div></div>':'';

 const savedDecisions=decisionJournalCount();
 const newestDecisionProgress=savedDecisions>0?lastDecisionCoverageText():'';
 const canCapture=!!(result&&verifiedExplanation&&savedDecisions!==null&&window.NBADecisionJournal);
 const keepIndex=canCapture?result.routes.findIndex(r=>r.kind==='keep'):-1;
 const canCaptureKeep=keepIndex>=0&&explainMulti(result.routes[keepIndex],result)?.ready===true;
 // Optional research control. Neither prospective snapshots nor their export
 // run automatically. A KEEP choice is stored even if the model prefers NOW.
 const evidencePanel=`<section class="card today-evidence" aria-label="Журнал решений для проверки прогнозов">
   <div class="titledetail"><div><h3>Проверить полезность советов</h3>
   <p class="small">${savedDecisions===null?'Журнал требует проверки':savedDecisions===0?'Пока нет сохранённых прогнозов':'Локально сохранено снимков: '+savedDecisions}</p></div></div>
   <p class="small">Зафиксируй вариант <b>до матчей</b>, чтобы потом сравнить прогноз с результатом. Это не покупка и не подтверждение цен Sports.ru.</p>
   ${canCapture?`<div class="toolbar"><button type="button" class="button" data-action="today-freeze-best">${best.kind==='keep'?'Зафиксировать KEEP':'Зафиксировать совет модели'}</button>
      ${best.kind!=='keep'&&canCaptureKeep?'<button type="button" class="button" data-action="today-freeze-keep">Мой выбор — KEEP</button>':''}
      <button type="button" class="ghost" data-action="today-evidence-export">Скачать приватный пакет</button></div>`:
     `<p class="small">${savedDecisions===null?'Локальный журнал не читается; не перезаписывай его до резервной копии.':'Новый снимок станет доступен, когда появится актуальное и полностью проверенное сравнение на 7 дней.'}</p>
      <div class="toolbar"><button type="button" class="ghost" data-action="today-evidence-export">Скачать приватный пакет</button></div>`}
   ${newestDecisionProgress?`<p class="small">${esc(newestDecisionProgress)}</p>`:''}
   ${decisionJournalAuditHtml()}
   <p class="small today-evidence-note">Данные сохраняются только в этом браузере, без синхронизации между устройствами. Повторные снимки одного решения не считаются независимыми результатами.</p></section>`;
 const weekGames=complete&&displayDays?normalizedGames().filter(g=>g.epoch>=tick&&g.epoch<tick+displayDays*86400000&&g.status!=='final'&&S.roster.some(id=>P[id]?.team===g.home||P[id]?.team===g.away)):[];
 const topGames=weekGames.slice(0,4);
 const nextLock=complete&&displayDays?window.NBATodayBrief?.nextRosterLock(weekGames,S.roster,P,tick,displayDays):null;
 const shortSummary=complete&&shortDays?shortWindowSummaryV629(S.roster,tick,shortDays,valid.feedReady):{count:null,fp:null,coverage:null};
 const shortCount=shortSummary.count,shortFP=shortSummary.fp;
 const quota=complete?quotaSnapshotForStateV629(tick):null;
 const quota15=quota?.known?quota.used15:null;
 const quotaText=quota15===null?(S.rosterOrigin==='current_snapshot'?'н/д · нужна сверка остатка':'н/д · неизвестны часы замен'):Math.max(0,3-quota15)+'/3 осталось · Пн 15:00';
 const rows=topGames.map(g=>`<div class="today-game"><span><b>${esc(g.away)} @ ${esc(g.home)}</b><small>${esc(S.roster.filter(id=>P[id]?.team===g.home||P[id]?.team===g.away).map(id=>P[id]?.name).filter(Boolean).join(', '))}</small></span><time>${dateText(g.epoch)} МСК</time></div>`).join('');
 if(brief.state==='onboarding'||brief.state==='fix_roster')return `<header class="today-heading"><div><h1>Сегодня</h1></div></header><section class="card today-decision today-onboarding"><h2>${esc(brief.title)}</h2><p class="today-lead">${esc(brief.description)}</p><div class="today-actions">${primary}</div></section>`;
 return `<header class="today-heading"><div><h1>Сегодня</h1></div></header>
 ${complete?todayCardsV4(tick,valid,official,quotaText):''}
 <div class="today-main"><section class="card today-decision today-decision--${esc(brief.state)}">
 <h2>${esc(brief.title)}</h2><p class="today-lead">${esc(brief.description)}</p>
 ${quickRoute}
 ${quickRoute?'<p class="small">Бюджет предварительный · сверить цены и кассу на Sports.ru.</p>':''}
 ${best&&verifiedExplanation&&['scenario','market'].includes(brief.state)?decisionImpactV629(bestExplanation,best,tick):''}
 ${shortDays?`<section class="short-window-summary" aria-label="Проверенный короткий период">
 <h3>Ближайшие ${shortDays*24} ч · до ${dateText(tick+shortDays*86400000)} МСК</h3>
 <div class="short-window-numbers"><span><b data-short-games>${shortCount===null?'н/д':shortCount}</b> игроко-матчей</span><span><b data-short-fp>${shortFP===null?'н/д':round(shortFP,1)+' FP'}</b> текущая десятка</span></div>
 ${shortSummary.coverage?`<p class="small" data-short-coverage>Покрытие: ${shortSummary.coverage.model} модель · ${shortSummary.coverage.fallback} резерв · ${shortSummary.coverage.unavailable} матчей н/д. ${shortFP===null?'Суммарные FP не подтверждены.':''}</p>`:''}
 <p class="small">Календарь полный только в этом окне. ${esc(short.reason)}.</p>
 ${nextLock?`<p class="small">Следующая блокировка: <b>${dateText(nextLock.lockAt)} МСК</b> · ${esc(nextLock.playerIds.map(id=>P[id]?.name||id).join(', '))}. Проверь Sports.ru.</p>`:''}
 <div class="toolbar">${shortWindowButtonV629(tick)}<button type="button" class="ghost" data-tabto="overview">Моя команда</button></div></section>`:''}
 <ol class="today-reasons">${reasons}</ol>
 <div class="today-actions">${primary}${secondary}</div>
 <p class="today-disclaimer">Трансферы — на Sports.ru.</p></section>
 <aside class="today-aside"><section class="card today-why"><h3>Надёжность данных</h3><div class="today-proof"><span>Статистика NBA</span><b>${valid.feedReady?'Проверена · '+Math.floor(valid.feedAgeHours)+' ч назад':'Не подтверждена'}</b></div><div class="today-proof"><span>Игры последнего ET дня</span><b>${(()=>{const n=marketNightStatus(tick);return n?n.confirmed+'/'+n.expected+' · '+(n.complete?'полный':'неполный'):'нет сверенного дня';})()}</b></div><div class="today-proof"><span>Свежесть прогноза</span><b>${esc(window.NBAForecastRuntime?.freshness(FORECAST_STORE,tick)?.ok?'Действует до '+dateText(FORECAST_STORE.until)+' МСК':'Нет свежего модельного среза')}</b></div><div class="today-proof"><span>Матчевая модель · 7 дней</span><b>${esc(coverageDescription)}</b></div><p class="small">Это покрытие точными матчевыми прогнозами, не показатель их точности. Резерв — численная оценка прежнего метода; н/д — оценки нет.</p><div class="today-proof"><span>Статусы NBA</span><b>${officialFeedReady?'Свежий отчёт':'Нет свежего отчёта'}</b></div><div class="today-proof"><span>Календарь · 7 дней</span><b>${short.ok?'Доступен':'Не подтверждён'}</b></div><div class="today-proof"><span>Календарь · 21 день</span><b>${long.ok?'Доступен':'Не подтверждён'}</b></div><div class="today-proof"><span>Модель FP</span><b>Точность решений не доказана</b></div><div class="today-proof"><span>Замены ${S.rosterOrigin==='current_snapshot'?'по отметке и журналу':'по журналу'}</span><b>${quotaText}</b></div><p>Рабочая граница Пн 15:00 МСК; фактический остаток сверить на Sports.ru.</p></section></aside></div>
 <details class="today-research-toggle"><summary>Журнал решений</summary>${evidencePanel}</details>
 <section class="today-section" aria-label="Короткий и длинный горизонт"><div class="today-section-title"><h2>Ближайшая неделя и три недели</h2><span>FP — очки в Fantasy NBA</span></div><div class="today-windows">${fact(displayWindow(7),7)}${fact(displayWindow(21),21)}</div><p class="today-footnote">Это модельные ожидания по текущему составу, а не очки, начисленные Sports.ru. Сложность соперников пока не оценена достоверно: число матчей не равно их качеству.</p></section>
 ${official.length?'<section class="card today-alerts" aria-label="Статусы перед матчем">'+
 '<div class="titledetail"><h2>Проверить участие</h2><button class="ghost" data-tabto="news">Все статусы</button></div>'+
 official.slice(0,3).map(e=>'<div class="today-alert"><b>'+esc(e.playerName)+' · '+esc(e.status.toUpperCase())+
 '</b><span>'+dateText(e.tipoffEpoch)+' МСК · блокировка '+dateText(e.tipoffEpoch-30*60000)+
 ' МСК</span><a href="'+esc(e.sourceUrl)+'" target="_blank" rel="noopener noreferrer">NBA PDF</a></div>').join('')+
 '</section>':''}
 ${UI.todayAutoError&&valid.ready?'<p class="info warning">Автоматическое сравнение: '+esc(UI.todayAutoError)+'. Можно запустить вручную.</p>':''}
 ${displayDays?`<section class="card today-schedule"><div class="titledetail"><div><h2>Что дальше по расписанию</h2><p>Матчи твоих игроков: ${short.ok?'ближайшие 7 дней':'ближайшие '+displayDays*24+' ч (проверенный короткий период)'}.</p></div><div class="today-schedule-actions"><button type="button" class="ghost" data-tabto="calendar">Весь календарь</button><button type="button" class="ghost" data-action="open-difficulty">Сложность соперников</button></div></div>
 ${rows||'<p class="muted">Нет подтверждённых ближайших матчей. Не считай это доказательством, что команда не играет.</p>'}
 ${nextLock?`<p class="today-lock">Ближайшая блокировка: <b>${dateText(nextLock.lockAt)} МСК</b> · ${esc(nextLock.playerIds.map(id=>P[id]?.name||id).join(', '))} (за 30 минут до матча; проверь на Sports.ru).</p>`:''}</section>`:''}`;
}

function overview(){
 const at=actualTotal();
 const snapshot=ownerCheckpointRows();
 const ownerLast=Array.isArray(snapshot)?window.NBASportsReconciliation?.checkpointSummary(snapshot)?.latest:null;
 const bounds=!at.complete?observedOwnershipBounds():null;
 const quota=quotaSnapshotForStateV629();
 const q15=quota?.known?quota.used15:null;
 const remaining15=q15!=null&&q15<=3?3-q15:null;
 const quotaText=remaining15==null?'н/д':remaining15+'/3';
 const tick=now(),thisWeekEnd=weekEnd(tick);
 const remaining=displayRosterSummaryV629(S.roster,tick,thisWeekEnd,advicePreflight(7,tick).feedReady),free=S.cash;
 const remainingMean=remaining.fp;
 const ng=normalizedGames().filter(g=>g.epoch>now()&&(S.roster||[]).some(id=>P[id]?.team===g.home||P[id]?.team===g.away)).slice(0,5);
 const stale=(now()-Date.parse(LIVE.updated_at_utc||0))>24*3600e3||LIVE.mode==='schedule_sync_only';
 const recentNBA=marketRecentRosterFP();
 const dayStamp=recentNBA?recentNBA.date.slice(8)+'.'+recentNBA.date.slice(5):'—';
 return header('Команда','Мой состав','Десять игроков, календарь и ближайшее решение. Состав на Sports.ru изменяется только вручную.')+rosterWarnings()+quotaImportNoticeV629()+
 `<div class="grid metrics">${cardMetric(ownerLast?'Sports.ru · ваша запись':S.rosterOrigin==='current_snapshot'?'NBA FP · с переноса':'NBA boxscore · не Sports.ru',ownerLast?sportsAmt(ownerLast.fp)+' FP':(Number.isFinite(at.fp)?round(at.fp)+' FP':bounds?.available?round(bounds.minimum)+'–'+round(bounds.maximum)+' FP':'н/д'),ownerLast?'На '+ownerLast.asOfDateMoscow+' МСК · не текущий онлайн-счётчик':at.complete?(S.rosterOrigin==='current_snapshot'?'С '+dateText(S.initialEpoch)+' МСК · ':'')+at.matches+' сыгранных игроко-матчей':bounds?.available?'Диапазон по датам замен · НЕ зачёт Sports.ru':'Данные NBA FP неполны; см. проверку ниже')}
 ${cardMetric('Последний день NBA · текущая десятка',recentNBA?.complete?round(recentNBA.fp)+' FP':'н/д',recentNBA?
   dayStamp+' ET · '+recentNBA.confirmed+'/'+recentNBA.expected+' игр сверено'+
   (recentNBA.complete?' · '+recentNBA.played+' сыгранных в текущей десятке':' · день ещё неполный')+
   ' · не зачёт Sports.ru':'Нет подтверждённой полной игровой даты')}
 ${cardMetric('До конца недели · МСК',Number.isFinite(remainingMean)?approx(remainingMean)+' FP':'н/д',(remaining.partial?'Только назначенные игры · ':'')+'До '+dateText(thisWeekEnd)+' МСК (не включая) · '+(Number.isFinite(remainingMean)?'не зачёт Sports.ru':'нет полной оценки'))}
 ${cardMetric(SRU.cashTile,round(free),SRU.cashTileNote)}
 ${cardMetric('Осталось замен · Пн 15:00',quotaText,'Оценка по журналу/отметке, не онлайн-счётчик Sports.ru')}</div>
 <div class="team-layout"><div>${teamRosterPanel()}</div><aside class="team-aside">
 <section class="card team-next-action"><div class="eyebrow">Следующее решение</div><h2>Стоит ли менять состав?</h2><p>Сравним оставить десятку, заменить сейчас или позже, учитывая календарь и кассу.</p><button class="primary" data-tabto="planner">Сравнить варианты</button>${!calendarCoverage(now(),7).ok?`<div class="toolbar">${shortWindowButtonV629()}</div>`:''}<p class="small">Короткое сравнение — просмотр игроков, не оптимизация замен.</p></section>
 <section class="card"><div class="titledetail"><h2>Ближайшие матчи состава</h2><button class="ghost" data-tabto="calendar">Весь календарь</button></div>${ng.length?ng.map(g=>{const own=S.roster.filter(id=>P[id]?.team===g.home||P[id]?.team===g.away).map(id=>P[id].name).join(', ');return `<div class="lined"><div class="horizontal"><b>${esc(g.away)} @ ${esc(g.home)}</b><span class="spacer"></span><span class="small">${dateText(g.epoch)}</span></div><div class="small">${esc(own)}</div></div>`;}).join(''):'<div class="empty">Нет подтверждённых ближайших игр в имеющемся календаре.</div>'}</section>
 </aside></div>
 ${ownerCheckpointPanel()}
 ${sportsCheckPanel()}
 <details class="card deep-details"><summary>Как посчитаны очки и насколько свежие данные?</summary>${S.rosterOrigin==='current_snapshot'?'<p class="small">NBA FP ниже охватывают только период после переноса. Полный сезон не восстановлен.</p>':''}${scoreAuditPanel(at)}
 <div class="horizontal" style="margin-top:12px"><span class="pill ${stale?'warn':'good'}">${esc(currentStatus())}</span><button class="button" data-tabto="data">Источники и цены</button></div>
 <p class="small">NBA boxscore и зачёт Sports.ru могут расходиться. Для точного сравнения используйте официальные очки Sports.ru.</p></details>`;
}
function weekEnd(ms){return fantasyWeekStartV629(ms)+7*86400000;} // Sports.ru working boundary: Monday 15:00 MSK
function canReplaceWith(p){
 if(S.roster.length!==10||S.roster.includes(p.id)||!Number.isFinite(prices(p.id)))return false;
 return S.roster.some(out=>{
  const old=P[out];if(!old||old.pos!==p.pos||!Number.isFinite(prices(out))||prices(p.id)>S.cash+prices(out))return false;
  const alt=S.roster.map(id=>id===out?p.id:id);
  return hardCheck(alt).valid;
 });
}
// Player-market windows are separate from optimizer/forecast weights.
// Fantasy weeks use Monday 15:00 MSK; explicit date ranges still use Moscow midnight.
const MARKET_DAY=86400000,MARKET_MSK=3*3600000;
function marketISO(ms){return new Date(ms+MARKET_MSK).toISOString().slice(0,10);}
function marketMidnight(day){
 if(!/^\d{4}-\d{2}-\d{2}$/.test(String(day||'')))return NaN;
 const t=Date.parse(day+'T00:00:00+03:00');
 return Number.isFinite(t)&&marketISO(t)===day?t:NaN;
}
function fantasyWeekStartV629(tick){
 if(!Number.isFinite(tick))return NaN;
 const shift=15*3600000, d=new Date(tick+MARKET_MSK-shift),day=d.getUTCDay();
 return Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate())-MARKET_MSK+shift-
  ((day+6)%7)*MARKET_DAY;
}
function marketWeeks(tick=now()){
 const first=fantasyWeekStartV629(tick);
 return [0,1,2].map(i=>({start:Math.max(tick,first+i*7*MARKET_DAY),
  end:first+(i+1)*7*MARKET_DAY,calendarStart:first+i*7*MARKET_DAY}));
}
function marketWindowSpec(tick=now()){
 const mode=UI.marketPeriod||'preset';
 let start=tick,end=tick+UI.window*MARKET_DAY;
 if(mode==='days'){
  const d=Number(UI.marketDays);
  if(!Number.isInteger(d)||d<1||d>28)return {ok:false,reason:'Количество дней: от 1 до 28.'};
  end=tick+d*MARKET_DAY;
 }else if(mode==='dates'){
  const from=marketMidnight(UI.marketFrom),to=marketMidnight(UI.marketTo);
  if(!Number.isFinite(from)||!Number.isFinite(to)||to<from)
   return {ok:false,reason:'Укажи корректные даты начала и окончания.'};
  start=Math.max(tick,from);end=to+MARKET_DAY;
  if(end<=start||end-start>28*MARKET_DAY||start>tick+28*MARKET_DAY)
   return {ok:false,reason:'Выбери будущий диапазон до 28 дней (дата окончания включена).'};
 }else if(mode!=='preset'||![7,14,28].includes(UI.window))
  return {ok:false,reason:'Неизвестный период.'};
 const days=(end-start-1)/MARKET_DAY;
 return {ok:true,start,end,days,mode,coverage:calendarCoverage(start,days),
  label:mode==='dates'?UI.marketFrom+' — '+UI.marketTo:Math.ceil((end-start)/MARKET_DAY)+' дн.'};
}
function marketKnownGames(p,start,end,tick=now()){
 if(!p||!Number.isFinite(start)||!Number.isFinite(end)||end<=start)return null;
 // Weekly filters use exact counts only; partial totals are not exact counts.
 const coverage=calendarCoverage(start,(end-start-1)/MARKET_DAY);
 if(!coverage.ok&&!(coverage.knownFixturesUsable&&coverage.teams?.includes(p.team)&&!coverage.unresolvedTeams.includes(p.team)))return null;
 return normalizedGames().filter(g=>g.epoch>=Math.max(tick,start)&&g.epoch<end&&g.status!=='final'&&
  (g.home===p.team||g.away===p.team)).length;
}
function marketPeriodRowV629(p,spec,tick=now()){
 if(!spec.ok)return {count:null,forecast:{available:false},partial:false};
 const countExact=marketKnownGames(p,spec.start,spec.end,tick);
 const partial=countExact===null&&!!spec.coverage.knownFixturesUsable&&spec.coverage.unresolvedTeams.includes(p.team);
 const count=partial?normalizedGames().filter(g=>g.epoch>=Math.max(tick,spec.start)&&g.epoch<spec.end&&g.status!=='final'&&(g.home===p.team||g.away===p.team)).length:countExact;
 const forecast=count!==null?prediction(p.id,spec.start,spec.days,true):{available:false};
 return {count,partial,forecast:forecast.available&&Number.isFinite(forecast.fp)&&forecast.games===count?forecast:{available:false}};
}
function marketWeekMatch(count,rule){
 if(rule==='any')return true;
 if(count===null)return false;
 if(/^eq:[0-6]$/.test(rule))return count===Number(rule.slice(3));
 if(/^min:[1-6]$/.test(rule))return count>=Number(rule.slice(4));
 return false;
}
// A verified NBA daily total is not an official personal Sports.ru credit.
// Never label the most recently observed final as a complete ET game day.
function marketNightStatus(tick=now()){
 if(!publicFeedValidated||LIVE?.mode!=='live_sync'||
    !Array.isArray(LIVE.schedule)||!Array.isArray(LIVE.games)||
    !Array.isArray(LIVE.rows)||S.roster.length!==10)return null;
 const eligible=(LIVE.games||[]).filter(g=>g?.status==='final'&&
    /^\d{4}-\d{2}-\d{2}$/.test(g.et_date||'')&&Number.isFinite(g.epoch)&&g.epoch<=tick);
 if(!eligible.length)return null;
 const latest=eligible.reduce((d,g)=>g.et_date>d?g.et_date:d,'');
 const expected=LIVE.schedule.filter(g=>g?.et_date===latest&&g.id);
 if(!expected.length)return null;
 const uniqueSchedule=new Set(expected.map(g=>String(g.id)));
 if(uniqueSchedule.size!==expected.length)return null;
 const byId=new Map(eligible.filter(g=>g.et_date===latest).map(g=>[String(g.id),g]));
 const seen=new Set(),teamsForGame=new Map(),fpRows=[];
 let duplicate=false;
 for(const row of LIVE.rows){
  const gid=String(row?.game_id||''),id=String(row?.id||'');
  if(!byId.has(gid)||!id)continue;
  const key=gid+'|'+id;
  if(seen.has(key)){duplicate=true;break;}
  seen.add(key);
  if(row.played!==true)continue;
  if(!Number.isFinite(row.fp)||!row.team){duplicate=true;break;}
  const t=teamsForGame.get(gid)||new Map();
  t.set(row.team,(t.get(row.team)||0)+1);teamsForGame.set(gid,t);
  fpRows.push(row);
 }
 if(duplicate)return {date:latest,complete:false,reason:'Дубли или некорректные FP',expected:expected.length,confirmed:0,played:0,fp:null};
 let confirmed=0;
 for(const g of expected){
  const key=String(g.id),final=byId.get(key),members=teamsForGame.get(key);
  if(final?.status!=='final'||final.home!==g.home||final.away!==g.away||
    !members||members.get(g.home)<5||members.get(g.away)<5)continue;
  confirmed++;
 }
 const complete=confirmed===expected.length;
 const roster=new Set(S.roster);
 const included=fpRows.filter(row=>roster.has(row.id)&&uniqueSchedule.has(String(row.game_id)));
 const result={date:latest,complete,reason:complete?'Игровой день полностью сверён':'Не все игры завершены и сверены',
  expected:expected.length,confirmed,played:included.length,
  fp:complete?included.reduce((sum,row)=>sum+row.fp,0):null,
  updatedAt:LIVE.updated_at_utc,creditedBySportsRu:false};
 return result;
}
function marketRecentRosterFP(){return marketNightStatus();}
function playerList(){
 let rows=BASE.players.filter(p=>(UI.position==='all'||p.pos===UI.position)&&(UI.club==='all'||p.team===UI.club));
 const q=UI.search.trim().toLocaleLowerCase('ru-RU');
 if(q)rows=rows.filter(p=>(p.name+' '+p.english+' '+p.team).toLocaleLowerCase('ru-RU').includes(q));
 if(S.roster.length===10){
  if(UI.marketView==='mine')rows=rows.filter(p=>S.roster.includes(p.id));
  if(UI.marketView==='candidates')rows=rows.filter(canReplaceWith);
  if(UI.marketView==='candidates'&&UI.marketFocusPlayer&&S.roster.includes(UI.marketFocusPlayer)){
   const focus=P[UI.marketFocusPlayer];
   rows=rows.filter(p=>p.pos===focus.pos&&p.id!==focus.id&&
    prices(p.id)<=S.cash+prices(focus.id)&&
    hardCheck(S.roster.map(id=>id===focus.id?p.id:id)).valid);
  }
 }
 const spec=marketWindowSpec(),weeks=marketWeeks();
 rows=rows.filter(p=>weeks.every((w,i)=>marketWeekMatch(
   marketKnownGames(p,w.start,w.end),UI.marketWeekFilters?.[i]||'any')));
 function key(p){
  if(UI.sort==='price')return Number.isFinite(prices(p.id))?prices(p.id):-1e12;
  if(UI.sort==='expert')return p.expert_pop??-1;
  if(UI.sort==='historic')return p.history.at(-1)?.fp_avg??-1;
  if(UI.sort==='minutes')return p.minutes_projection??-1;
  const row=marketPeriodRowV629(p,spec);
  // Never promote partial FP above complete FP in the normal ranking.
  if(row.partial)return -1e11+(UI.sort==='games'?(row.count??0):(row.forecast.available?row.forecast.fp:-1e6));
  if(UI.sort==='games')return row.count??-1e12;
  return row.forecast.available&&Number.isFinite(row.forecast.fp)?row.forecast.fp:-1e12;
 }
 const keys=new Map(rows.map(p=>[p.id,key(p)]));
 rows.sort((a,b)=>keys.get(b.id)-keys.get(a.id)||a.name.localeCompare(b.name,'ru'));
 return rows;
}
function playersPage(){
 const options=POS.map(p=>`<option value="${p}" ${UI.position===p?'selected':''}>${p} — ${esc(POSRU[p])}</option>`).join('');
 const clubs=[...new Set(BASE.players.map(x=>x.team))].sort().map(x=>`<option value="${esc(x)}" ${UI.club===x?'selected':''}>${esc(x)}</option>`).join('');
 const full=S.roster.length===10;
 const spec=marketWindowSpec(),weeks=marketWeeks();
 const initialDate=marketISO(now()),endDate=marketISO(now()+6*MARKET_DAY);
 const rows=playerList(),visible=rows.slice(0,UI.marketLimit);
 const cards=visible.map(p=>{
  const {forecast,count,partial}=marketPeriodRowV629(p,spec);
  const weekly=weeks.map(w=>marketKnownGames(p,w.start,w.end));
  const mine=S.roster.includes(p.id);
  return `<article class="market-item ${mine?'market-owned':''}"><div class="market-identity"><button class="ghost personname" data-player="${esc(p.id)}">${esc(p.name)}</button><span class="market-club">${esc(p.team)} · ${esc(p.pos)}</span><span class="market-week-counts" title="Известные оставшиеся матчи: текущая неделя и следующие две, по московскому календарю">${weekly.map((n,i)=>`<span title="Неделя ${i+1}: ${n===null?'календарь неполный':n+' матчей'}">Н${i+1} <b>${n===null?'н/д':n}</b></span>`).join('')}</span></div>
   <div class="market-stat"><b>${round(prices(p.id))}</b><small>${esc(sportsPriceLabel(p.id))}</small></div>
   <div class="market-stat"><b>${count===null?'н/д':count}</b><small>${partial?'назначено · неполно':'игры / период'}</small></div>
   <div class="market-stat market-projected"><b>${forecast.available&&Number.isFinite(forecast.fp)&&forecast.games===count?round(forecast.fp,1):'н/д'}</b><small>${partial?'FP · назначенные':'прогноз FP'}</small></div>
   <button class="market-compare" aria-label="${UI.compare.includes(p.id)?'Убрать из сравнения':'Добавить в сравнение'} ${esc(p.name)}" data-compare="${esc(p.id)}">${UI.compare.includes(p.id)?'✓':'+'}</button></article>`;
 }).join('');
 return header('Игроки','Найти кандидата','Количество матчей — по календарю МСК; прогноз FP — только для доступного подтверждённого окна.')+
 `<div class="card"><div class="market-quick-filters" role="group" aria-label="Кого показывать">
 <button data-market-view="candidates" ${!full?'disabled':''} class="${UI.marketView==='candidates'&&full?'selected':''}" aria-pressed="${UI.marketView==='candidates'&&full}">Возможные замены</button>
 <button data-market-view="mine" ${!full?'disabled':''} class="${UI.marketView==='mine'&&full?'selected':''}" aria-pressed="${UI.marketView==='mine'&&full}">Моя десятка</button>
 <button data-market-view="all" class="${UI.marketView==='all'||!full?'selected':''}" aria-pressed="${UI.marketView==='all'||!full}">Все игроки</button></div>
 ${UI.marketFocusPlayer&&S.roster.includes(UI.marketFocusPlayer)?`<div class="intent-context"><span>Подбор для <b>${esc(P[UI.marketFocusPlayer]?.name||UI.marketFocusPlayer)}</b> · ${esc(P[UI.marketFocusPlayer]?.pos||'')}</span><button type="button" class="button" data-player-intent="replace" data-intent-player="${esc(UI.marketFocusPlayer)}">К расчёту замены</button><button type="button" class="ghost" data-clear-intent="players">Сбросить</button></div>`:''}
 <div class="toolbar market-main-controls"><label class="market-search">Поиск<input id="search" type="search" placeholder="Имя игрока или клуб" value="${esc(UI.search)}"></label>
 <label>Период<select id="market-period"><option value="preset" ${UI.marketPeriod==='preset'?'selected':''}>Быстрый период</option><option value="days" ${UI.marketPeriod==='days'?'selected':''}>Количество дней</option><option value="dates" ${UI.marketPeriod==='dates'?'selected':''}>По датам</option></select></label>
 ${UI.marketPeriod==='preset'? `<label>Дней<select id="window">${[7,14,28].map(d=>`<option value="${d}" ${UI.window===d?'selected':''}>${d} дней</option>`).join('')}</select></label>`:
 UI.marketPeriod==='days'?`<label>Дней (1–28)<input id="market-days" type="number" min="1" max="28" step="1" value="${UI.marketDays}"></label>`:
 `<label>От<input id="market-from" type="date" min="${initialDate}" value="${UI.marketFrom||initialDate}"></label><label>До (включительно)<input id="market-to" type="date" min="${initialDate}" value="${UI.marketTo||endDate}"></label>`}
 <label>Ранжировать<select id="sort"><option value="week" ${UI.sort==='week'?'selected':''}>По прогнозу FP</option><option value="games" ${UI.sort==='games'?'selected':''}>По числу игр</option><option value="price" ${UI.sort==='price'?'selected':''}>По цене</option><option value="historic" ${UI.sort==='historic'?'selected':''}>По FP/матч 25/26</option></select></label></div>
 <div class="market-week-controls" role="group" aria-label="Матчи по трём календарным неделям">
 <span class="market-week-caption">Игровые недели · Пн 15:00 МСК (конец не включён)</span>
 ${weeks.map((w,i)=>`<label>Н${i+1} · ${marketISO(w.calendarStart).slice(5)}–${marketISO(w.end).slice(5)} 15:00
 <select id="market-week-${i}"><option value="any" ${UI.marketWeekFilters[i]==='any'?'selected':''}>Любое число</option>
 ${[0,1,2,3,4,5,6].map(n=>`<option value="eq:${n}" ${UI.marketWeekFilters[i]==='eq:'+n?'selected':''}>Ровно ${n}</option>`).join('')}
 ${[1,2,3,4,5,6].map(n=>`<option value="min:${n}" ${UI.marketWeekFilters[i]==='min:'+n?'selected':''}>От ${n}</option>`).join('')}</select></label>`).join('')}
 </div>
 ${!spec.ok?`<div class="info warning" role="status">${esc(spec.reason)}</div>`:
 !spec.coverage.ok?`<div class="info warning" role="status">${esc(spec.coverage.reason)}. ${spec.coverage.knownFixturesUsable?'Для затронутых клубов показываем только назначенные игры и FP по ним; полные прогнозы выше неполных при сортировке по FP/играм.':'Не подменяем пропуски календаря нулями.'} ${shortWindowButtonV629()}</div>`:''}
 ${weeks.some(w=>!calendarCoverage(w.start,(w.end-w.start-1)/MARKET_DAY).ok)?'<p class="small">Некоторые недели содержат незакреплённые игры NBA Cup либо данные календаря устарели. Для клубов с неопределённым числом игр точные недельные фильтры показывают «н/д», не ноль матчей.</p>':''}
 <button type="button" class="ghost market-advanced-toggle" data-action="market-advanced" aria-expanded="${UI.marketAdvanced}">${UI.marketAdvanced?'Скрыть фильтры':'Фильтры по позиции и клубу'}</button>
 ${UI.marketAdvanced?`<div class="toolbar market-advanced"><label>Позиция<select id="pos"><option value="all">Любая позиция</option>${options}</select></label><label>Клуб<select id="club"><option value="all">Все клубы</option>${clubs}</select></label></div>`:''}
 ${full&&UI.marketView==='candidates'?'<p class="small">Показаны игроки, которых можно условно приобрести, продав одного игрока той же позиции при текущей кассе и расчётных ценах. Блокировки, статус и реальную стоимость нужно проверить на Sports.ru.</p>':''}
 ${UI.compare.length?`<div class="market-compare-bar">${UI.compare.map(id=>`<button data-uncompare="${esc(id)}">× ${esc(P[id]?.name||id)}</button>`).join('')}<button class="primary" data-action="compare">Сравнить (${UI.compare.length})</button></div>`:'<p class="small">Сравнение: отметьте 2–4 игроков кнопкой «+» справа.</p>'}
 ${sportsCatalogCandidates()}
 <div class="market-items" aria-label="Игроки">${cards||'<p class="empty">Для заданных условий игроков не найдено. Попробуйте другой фильтр.</p>'}</div>
 <div class="market-footer"><span class="small">Показано ${visible.length} из ${rows.length}. «н/д» — нет подтверждённого прогноза, не 0 FP.</span>${rows.length>visible.length?`<button class="button" data-action="market-more">Показать ещё ${Math.min(50,rows.length-visible.length)}</button>`:''}</div>
 </div>`;
}
function playerModal(id){const p=P[id];if(!p)return '';const tick=now(),recent=playerActual(id);const hist=p.history||[];const nbaHist=NBA_HISTORY?.players?.[id]||[];const pred7=prediction(id,tick,7-1/86400000,true),pred14=prediction(id,tick,14-1/86400000,true);const futures=futureGames(id,tick,14);const minutesGuide=p.minutes_projection!=null&&Number.isFinite(Number(p.minutes_projection))&&Number(p.minutes_projection)>0&&Number(p.minutes_projection)<=48?Number(p.minutes_projection):null;
 return `<div class="titledetail"><div><div class="eyebrow">${p.team} · ${p.pos}</div><h2 style="margin:4px 0">${esc(p.name)}</h2><div class="small">${esc(p.english)}</div></div><button class="close" data-action="close-modal" aria-label="Закрыть">×</button></div><div class="tagline"><span class="tag">${esc(sportsPriceLabel(id))}: ${round(prices(id))}</span><span class="tag">КЭ: ${p.expert_pop!=null?round(p.expert_pop,1)+'%':'—'}</span>${displayRisk(p)}</div><div class="grid stats-mini player-v629-stats">
 <div><span class="stat-label">FP / 7 дней</span><strong>${pred7.available&&Number.isFinite(pred7.fp)?round(pred7.fp,1):'н/д'}</strong><small>${Number.isInteger(pred7.games)?pred7.games+' игр'+(pred7.partialCalendar?' · назначенные':''):'Игры н/д'} · ${esc(forecastCoverageLabelV629(pred7))}</small></div>
 <div><span class="stat-label">FP / 14 дней</span><strong>${pred14.available&&Number.isFinite(pred14.fp)?round(pred14.fp,1):'н/д'}</strong><small>${Number.isInteger(pred14.games)?pred14.games+' игр'+(pred14.partialCalendar?' · назначенные':''):'Игры н/д'} · ${esc(forecastCoverageLabelV629(pred14))}</small></div>
 <div><span class="stat-label">FP при выходе</span><strong>${futures[0]&&Number.isFinite(learnedMean(p,futures[0]))?approx(learnedMean(p,futures[0])):'н/д'}</strong><small>${futures[0]&&researchForGame(p,futures[0])?'Матчевая модель':futures[0]&&Number.isFinite(learnedMean(p,futures[0]))?'Резервная оценка':'Нет оценки ближайшей игры'}</small></div>
 <div><span class="stat-label">Мин/матч · ориентир*</span><strong>${minutesGuide===null?'н/д':round(minutesGuide,0)}</strong><small>Базовый каталог</small></div></div>
 ${pred7.partialCalendar||pred14.partialCalendar?'<p class="small warntext">FP по назначенным матчам — неполный прогноз за период NBA Cup.</p>':''}
 <p class="player-minutes-disclaimer">* Ориентир минут из базового каталога (не подтверждён как поматчевый прогноз). Доступность и роль могут измениться.</p>
 ${(()=>{const m=publicFeedValidated?recent.filter(r=>Number.isFinite(r.minutes)&&r.minutes>0).slice(-5):[];return m.length?'<p class="player-recent-minutes">Фактически: '+round(m.reduce((a,r)=>a+r.minutes,0)/m.length,1)+' мин в среднем за '+m.length+' посл. сыгранных матчей NBA.</p>':'';})()}
 ${futures[0]?'<div class="player-next-fixture"><span>Ближайшая известная игра</span><b>'+esc(futures[0].home===p.team?futures[0].away+' дома':'@ '+futures[0].home)+' · '+dateText(futures[0].epoch)+' МСК</b><small>Блокировка: '+dateText(futures[0].epoch-30*60000)+' МСК'+(tick>=futures[0].epoch-30*60000?' · уже наступила':'')+'</small></div>':'<p class="small">Ближайшая игра не подтверждена.</p>'}
 <div class="player-decision-actions" role="group" aria-label="Действия с игроком">${S.roster.includes(id)?`<button type="button" class="primary" data-player-intent="replace" data-intent-player="${esc(id)}">Подобрать замену</button>`:`<button type="button" class="primary" data-player-intent="players" data-intent-player="${esc(id)}">Похожие кандидаты</button>`}<button type="button" class="button" data-player-intent="calendar" data-intent-player="${esc(id)}">Ближайшие игры</button></div>
 ${sportsPlayerReference(id)}
 ${playerModelPanel(p,futures)}
 <details class="player-modal-deep"><summary>Статистика и календарь</summary><div class="player-modal-deep-content"><h3>История fantasy за три сезона</h3>${p.history_identity_note?`<p class="info warning">${esc(p.history_identity_note)}</p>`:''}<div class="tablewrap"><table><thead><tr><th>Сезон</th><th>Клуб</th><th class="num">Игры</th><th class="num">Всего FP</th><th class="num">FP/матч</th><th>Поматчевые</th></tr></thead><tbody>${hist.map(h=>`<tr><td>${h.season}</td><td>${esc(h.team)}</td><td class="num">${h.games}</td><td class="num">${round(h.total)}</td><td class="num">${h.fp_avg??'—'}</td><td>${h.log_valid?'<span class="pill good">полный ряд</span>':'<span class="pill warn">частично</span>'}</td></tr>`).join('')||'<tr><td colspan="6">История отсутствует</td></tr>'}</tbody></table></div>
 <h3 class="subheading">Текущий сезон · реальные матчи</h3>${recent.length?`<div class="tablewrap"><table><thead><tr><th>Дата МСК</th><th>Мин.</th><th class="num">PTS</th><th class="num">REB</th><th class="num">AST</th><th class="num">FP</th></tr></thead><tbody>${recent.slice(-10).reverse().map(r=>`<tr><td>${dateText(r.utc)}</td><td>${round(r.minutes,0)}</td><td class="num">${r.box?.pts??'—'}</td><td class="num">${r.box?.reb??'—'}</td><td class="num">${r.box?.ast??'—'}</td><td class="num"><b>${round(r.fp)}</b></td></tr>`).join('')}</tbody></table></div>`:'<div class="info">В загруженной NBA-статистике ещё нет сыгранных матчей. Это не подтверждение отсутствия игр.</div>'}
 <h3 class="subheading">Ближайший календарь</h3>${futures.length?futures.map(g=>`<div class="lined">${dateText(g.epoch)} · <b>${g.home===p.team?g.away+' дома':'@'+g.home+' в гостях'}</b> · ${approx(learnedMean(p,g))} FP при выходе · вероятность участия (модель) ${round(probability(p,g)*100)}%</div>`).join(''):'<p>Пока нет загруженного расписания на следующие 14 дней.</p>'}
 </div></details><details class="player-modal-medical"><summary>Статус игрока вручную</summary><div class="player-modal-medical-content"><div class="toolbar"><label>Ручной статус<select id="medical" data-id="${p.id}"><option value="default" ${(S.medical[id]||'default')==='default'?'selected':''}>Без подтверждённой поправки</option><option value="available" ${S.medical[id]==='available'?'selected':''}>Могу подтвердить готовность</option><option value="questionable" ${S.medical[id]==='questionable'?'selected':''}>Сомнительный / сниженный шанс</option><option value="out" ${S.medical[id]==='out'?'selected':''}>Подтверждён OUT</option></select></label></div><div class="info warning">Влияет только на ваш расчёт. Telegram не меняет статус автоматически.</div>${p.news?`<details><summary>Ранний контекст (${esc(p.news_date||'дата неизвестна')})</summary><p>${esc(p.news)}</p></details>`:''}</div></details>`;
}
// Same selected window and calendar guard as the player market.
function forecastCoverageLabelV629(f){
 if(!f?.available||!Number.isFinite(f.fp)||!Number.isInteger(f.games)||f.games<0||
    !Number.isInteger(f.modelGames)||f.modelGames<0||!Number.isInteger(f.fallbackGames)||f.fallbackGames<0||
    f.modelGames+f.fallbackGames!==f.games)return 'покрытие н/д';
 return f.games===0?'нет матчей':f.modelGames+'/'+f.games+' модель · '+f.fallbackGames+' резерв';
}
function marketComparisonV629(ids,tick=now()){
 const spec=marketWindowSpec(tick),weeks=marketWeeks(tick);
 const seen=new Set(),rows=[];
 for(const id of ids){
  const p=P[id];if(!p||seen.has(id))continue;seen.add(id);
  const {count:games,forecast,partial}=marketPeriodRowV629(p,spec,tick);
  rows.push({id,p,games,forecast,partial,weekly:weeks.map(w=>marketKnownGames(p,w.start,w.end,tick))});
 }
 return {spec,weeks,rows};
}
function compareModal(){
 const tick=now(),{spec,weeks,rows}=marketComparisonV629(UI.compare,tick);
 const selected=spec.ok?marketISO(spec.start)+' — '+marketISO(spec.end-1):'Период не задан';
 const status=!spec.ok?spec.reason:!spec.coverage.ok?spec.coverage.reason:'Один период для всех выбранных игроков';
 const known=n=>n===null?'н/д':String(n);
 const cards=rows.map(({id,p,games,forecast,partial,weekly})=>{
  const previous=p.history?.find(h=>h.season==='2025/26')?.fp_avg;
  return `<article class="compare-v629-player" data-compare-player="${esc(id)}"><div class="compare-v629-name"><b>${esc(p.name)}</b><span>${esc(p.team)} · ${esc(p.pos)}</span></div>
   <div class="compare-v629-primary"><div><span>${partial?'FP · назначенные':'Прогноз FP'}</span><strong data-compare-fp>${forecast.available?round(forecast.fp,1):'н/д'}</strong></div><div><span>${partial?'Назначено':'Матчи'}</span><strong data-compare-games>${known(games)}</strong></div></div>
   <div class="compare-v629-coverage" data-compare-coverage>${partial?'Неполный календарь · ':''}${esc(forecastCoverageLabelV629(forecast))}</div>
   <div class="compare-v629-weeks">${weekly.map((n,i)=>`<div title="${esc(marketISO(weeks[i].calendarStart)+' 15:00 — '+marketISO(weeks[i].end)+' 15:00 МСК (конец не включён)')}"><span>Н${i+1}</span><b data-compare-week="${i+1}">${known(n)}</b></div>`).join('')}</div>
   <div class="compare-v629-meta"><span>Цена* <b>${round(prices(id))}</b></span><span>FP/игра 25/26 <b>${typeof previous==='number'&&Number.isFinite(previous)?round(previous,1):'н/д'}</b></span><span>КЭ <b>${p.expert_pop==null?'н/д':round(p.expert_pop,1)+'%'}</b></span></div>
  </article>`;
 }).join('');
 return `<div class="titledetail"><div><div class="eyebrow">Игроки · выбранный период</div><h2>Сравнение ${rows.length} игроков</h2></div><button class="close" data-action="close-modal" aria-label="Закрыть сравнение">×</button></div>
 <div class="compare-v629-period" data-compare-period><b>${esc(spec.ok?spec.label:'Неверный период')}</b><span>${esc(selected)} · МСК</span></div>
 <p class="small ${spec.ok&&spec.coverage.ok?'':'warntext'}">${esc(status)}. Н1 — остаток текущей игровой недели, Н2 и Н3 — следующие. Граница Пн 15:00 МСК, конец не включён.</p>
 ${spec.ok&&spec.mode==='days'?`<p class="small">Точное окно: ${dateText(spec.start)} — ${dateText(spec.end)} МСК (конец не включён).</p>`:''}
 ${spec.ok&&!spec.coverage.ok&&verifiedShortDaysV629(tick)?`<div class="short-window-choice"><p class="small">Можно явно сменить период для списка и сравнения. Недельные числа для затронутых клубов остаются н/д, если точное количество игр неизвестно.</p>${shortWindowButtonV629(tick)}</div>`:''}
 <div class="compare-v629-grid">${cards}</div>
 <p class="small">Модель / резерв — покрытие оценками, не точность. «н/д» не означает ноль игр или FP. Цена* — расчётная или введённая вручную; проверь Sports.ru.</p>`;
}
function teamCalendarQuick(){
 const days=UI.calendarTeamDays;
 const complete=calendarCoverage(now(),days);
 const members=S.roster.map(id=>P[id]).filter(Boolean);
 if(!members.length)return '<div class="card"><p>Чтобы увидеть расписание своей десятки, сначала сохраните состав на странице «Команда».</p><button class="button" data-tabto="overview">Перейти к команде</button></div>';
 const cards=members.map(p=>({p,games:futureGames(p.id,now(),days)}));
 const focused=UI.calendarFocusPlayer&&S.roster.includes(UI.calendarFocusPlayer)?UI.calendarFocusPlayer:null;
 if(focused)cards.sort((a,b)=>(a.p.id===focused?-1:0)-(b.p.id===focused?-1:0));
 cards.sort((a,b)=>(focused?(a.p.id===focused?-1:b.p.id===focused?1:0):0)||b.games.length-a.games.length||a.p.name.localeCompare(b.p.name,'ru'));
 const playerGames=cards.reduce((sum,x)=>sum+x.games.length,0);
 const distinct=new Set(cards.flatMap(x=>x.games.map(g=>g.id||g.home+'-'+g.away+'-'+g.epoch))).size;
 return `<div class="card calendar-quick-card"><div class="titledetail"><div><h2>Игры моей десятки</h2><p class="small">Матчи за ${days} дней · время МСК, игровой тур определяется датой NBA (ET).</p></div></div>
 ${focused?`<div class="intent-context"><span>Ближайшие матчи: <b>${esc(P[focused]?.name||focused)}</b> — первый в списке</span><button type="button" class="button" data-player-intent="replace" data-intent-player="${esc(focused)}">Подобрать замену</button><button type="button" class="ghost" data-clear-intent="calendar">Все десять</button></div>`:''}
 <div class="calendar-quick-switch" role="group" aria-label="Длина периода">${[7,14,21,28].map(d=>`<button type="button" data-team-days="${d}" class="${days===d?'selected':''}" aria-pressed="${days===d}">${d} дней</button>`).join('')}</div>
 ${complete.ok?`<div class="calendar-quick-summary"><div><strong>${playerGames}</strong><span>игроко-матчей у десятки</span></div><div><strong>${distinct}</strong><span>разных матчей NBA</span></div></div>`:
 `<div class="info warning" role="status"><b>Количество игр не подтверждено.</b> ${esc(complete.reason)}. Не воспринимайте неполный календарь как 0 игр.</div>`}
 <div class="calendar-team-list">${cards.map(({p,games})=>{
  const forecast=prediction(p.id,now(),days);
  const scheduleContext=window.NBACalendarContext?.describe(normalizedGames(),p.team,now(),now()+days*86400000,complete.ok);
  const restLabel=scheduleContext?.ready?`${scheduleContext.b2b} B2B · ${scheduleContext.shortRest} с 1 днём отдыха${scheduleContext.unknownRest?' · отдых не везде известен':''}`:'Ритм игр н/д';
  const preview=games.slice(0,3).map(g=>`${dateText(g.epoch)} · ${g.home===p.team?'против '+g.away:'@ '+g.home}`).join(' | ');
  return `<div class="calendar-team-row"><button type="button" class="ghost personname" data-player="${esc(p.id)}">${esc(p.name)}</button><span class="calendar-team-meta">${esc(p.pos)} · ${esc(p.team)}</span>
   <strong class="calendar-team-games">${complete.ok?games.length:'н/д'} <small>игр</small></strong>
   <span class="calendar-team-next">${preview?esc(preview):complete.ok?'Нет матчей в этом периоде':'Проверьте расписание после обновления'}</span>
   <span class="calendar-team-forecast">${forecast.available?round(forecast.fp,1)+' FP · модель':'прогноз н/д'}<small class="calendar-rest-hint">${esc(restLabel)}</small></span></div>`;
 }).join('')}</div>
 <div class="horizontal" style="margin-top:16px"><button class="primary" data-tabto="planner">Сравнить замены на период</button><span class="small">Игр больше не значит автоматически больше FP: учитываются минуты и участие.</span></div></div>`;
}
function calendarPage(){
 const full=UI.calendarQuick==='full',difficulty=UI.calendarQuick==='difficulty';
 const mode=UI.calendarMode==='window'?'window':'tours';
 return header('Календарь','Игры и игровые окна','Ближайшие матчи своих игроков — сначала. Подробный календарь всех клубов доступен отдельно.')+
 '<p class="calendar-novice-hint"><b>Как читать:</b> больше игр означает больше потенциальных выходов, но не гарантирует больше FP. <b>B2B</b> — два матча подряд по календарным дням NBA: это фактор нагрузки, а не доказанная потеря FP. Во вкладке «Сложность» отдельно показаны общий контекст соперника и поправки по позиции.</p>'+
 `<div class="view-switch calendar-page-switch" role="group" aria-label="Представление календаря"><button type="button" data-calendar-quick="team" class="${!full&&!difficulty?'selected':''}" aria-pressed="${!full&&!difficulty}">Мои игроки</button><button type="button" data-calendar-quick="full" class="${full?'selected':''}" aria-pressed="${full}">Все клубы и туры</button><button type="button" data-calendar-quick="difficulty" class="${difficulty?'selected':''}" aria-pressed="${difficulty}">Сложность соперников</button></div>`+
 (difficulty?difficultyPage():full?`<div class="card calendar-mode-picker"><div class="horizontal" style="align-items:center"><label class="compact" for="cal-view">Подробный календарь<select id="cal-view"><option value="tours" ${mode==='tours'?'selected':''}>По турам NBA (ET)</option><option value="window" ${mode==='window'?'selected':''}>Произвольный диапазон</option></select></label><span class="small">Ночные игры понедельника МСК могут принадлежать воскресному туру NBA (ET). Время матчей — МСК.</span></div></div>`+(mode==='tours'?calendarToursPage():calendarWindowPage()):teamCalendarQuick());
}
function calendarPeriodTable(groups,mode){
 const T=window.NBACalendarTours;
 const gs=normalizedGames(),owned=new Set(S.roster.map(id=>P[id]?.team));
 const teams=BASE.teams.filter(t=>!UI.calendarOwn||owned.has(t.team)).map(t=>t.team).sort();
 const matrix=T.buildMatrix(gs,teams,groups);
 const sort=UI.calendarTourSort;
 const rows=matrix.rows.sort((a,b)=>sort==='games'?b.total-a.total||a.team.localeCompare(b.team):
   sort==='fewest'?a.total-b.total||a.team.localeCompare(b.team):a.team.localeCompare(b.team));
 const todayET=T.dayKeyET(now()),totalDays=groups.reduce((sum,x)=>sum+x.days.length,0);
 const from=groups[0].labelStart,to=groups.at(-1).labelEnd;
 const dm=key=>key.slice(8,10)+'.'+key.slice(5,7);
 const dated=(from,to)=>dm(from)+'–'+dm(to);
 const sumCls=n=>n===0?'zero':n<3?'low':n===3?'medium':'high';
 const nCell=n=>`<td class="tour-sum ${sumCls(n)}" title="${n} игр в туре"><b>${n}</b></td>`;
 const dateLabel=key=>{
  const week=new Date(key+'T12:00:00Z').toLocaleDateString('ru-RU',{timeZone:'UTC',weekday:'short'});
  return esc(week)+' '+dm(key);
 };
 const rowCells=row=>row.parts.map(part=>{
   const cells=part.days.map(day=>{
     const current=day.key===todayET;
     const matches=day.games.map(g=>{
       const title=(g.away?'В гостях':'Дома')+' с '+g.opponent+' · '+dm(g.etDate)+' (дата NBA) · '+
                   dm(g.moscowDate)+' '+g.time+' МСК'+(g.b2b?' · B2B':'');
       return `<span class="tour-fixture ${g.b2b?'tour-b2b':''}" title="${esc(title)}">`+
        `<span class="tour-opponent">${g.away?'@':''}${esc(g.opponent)}</span>`+
        `<span class="tour-fixture-clock">${esc(g.time)}${g.moscowNextDay?'<sup title="Следующий день по Москве">+1</sup>':''}</span></span>`;
     }).join('');
     return `<td class="tour-day ${current?'tour-today':''}" data-day-et="${day.key}" title="Дата NBA ${day.key}">${matches||'<span class="tour-empty">·</span>'}</td>`;
   }).join('');
   return cells+(mode==='tours'?nCell(part.count):'');
 }).join('');
 const renderedRows=rows.map((r,i)=>`<tr class="${owned.has(r.team)?'mine':''}" data-team="${esc(r.team)}" data-period-total="${r.total}">`+
  `<th scope="row" class="stickycol tour-team" title="${esc(CLUBS[r.team]||r.team)}"><strong>${esc(r.team)}</strong><small>${esc(CLUBS[r.team]||r.team)}</small></th>`+
  `<td class="tour-total tour-sticky-total" title="${r.total} игр за весь выбранный период"><b>${r.total}</b></td>`+
  rowCells(r)+'</tr>').join('');
 const groupHeaders=groups.map(g=>`<th colspan="${g.days.length+(mode==='tours'?1:0)}" scope="colgroup" class="tour-group ${g.days.some(d=>d.key===todayET)?'tour-current':''}">`+
   `${mode==='tours'?'Тур '+g.number:'Выбранное окно'} <small>${dated(g.labelStart,g.labelEnd)}</small></th>`).join('');
 const dates=groups.map(g=>g.days.map(d=>`<th class="tour-date ${d.key===todayET?'tour-today':''}" scope="col" title="Игровая дата NBA, США (ET)">${dateLabel(d.key)}</th>`).join('')+
  (mode==='tours'?'<th class="tour-sum-head" scope="col" title="Число игр команды в туре">Игр</th>':'')).join('');
 const firstTime=Date.parse(from+'T12:00:00Z');
 const endTime=Date.parse(T.addDays(to,1)+'T12:00:00Z');
 const qualityFrom=Math.max(firstTime,Date.parse('2026-10-20T00:00:00Z'));
 const quality=calendarCoverage(qualityFrom,(endTime-qualityFrom)/T.DAY);
 const draftInWindow=[...S.draft].sort((a,b)=>a.epoch-b.epoch)
   .filter(x=>{const d=T.dayKeyET(x.epoch);return d&&d>=from&&d<=to;});
 return `<div class="tour-range-stats" role="status"><span><b>${totalDays}</b> ${totalDays===1?'день':'дней'} · ${dated(from,to)} (даты NBA)</span>`+
 `<span><b>${matrix.actualUniqueGames}</b> матчей в расписании · <b>${matrix.rows.length}</b> команд</span>`+
 `<span>Сортировка: <b>${sort==='games'?'по количеству игр ↓':sort==='fewest'?'по количеству игр ↑':'по названию'}</b></span></div>`+
 `<div class="small tour-swipe-hint">Вся сумма игр — сразу после команды. По вертикали таблица не прокручивается отдельно, по горизонтали можно листать даты →</div>`+
 `<div class="tablewrap tour-scroller" role="region" tabindex="0" aria-label="Календарь NBA, 30 команд. Горизонтальная прокрутка дат, без отдельной вертикальной прокрутки.">`+
 `<table class="calendar tour-table tour-table-compact"><thead><tr><th rowspan="2" scope="col" class="stickycol tour-head-team">Команда</th>`+
 `<th rowspan="2" scope="col" class="tour-grand-head tour-sticky-total">Всего<br>игр</th>${groupHeaders}</tr><tr>${dates}</tr></thead>`+
 `<tbody>${renderedRows||'<tr><td colspan="4">Укажи клубы в составе либо отключи фильтр</td></tr>'}</tbody></table></div>`+
 `<div class="tour-legend"><span class="tour-legend-cell high">4+ игр в туре</span>`+
 `<span class="tour-legend-cell medium">3 игры</span><span class="tour-legend-cell low">1–2 игры</span>`+
 `<span class="tour-legend-cell zero">0 игр</span><span class="small">@ — выезд · +1 рядом со временем = следующий календарный день в Москве · B2B — матчи подряд.</span></div>`+
 `<div class="info ${quality.ok?'':'warning'}"><b>Источник:</b> ${esc(quality.reason)}. <a href="https://github.com/mih98967-afk/nba-season-lab-data/blob/main/data/schedule.json" rel="noopener noreferrer" target="_blank">Проверенный календарь NBA/ESPN</a>. Неопределённые матчи NBA Cup не выдумываются.</div>`+
 `<div class="small" style="margin-top:12px">Номер тура — отображение недели Пн–Вс по дате NBA (ET), начиная с 19.10.2026; официальный зачёт Sports.ru этим не подтверждается. Таблица не изменяет дедлайны, блокировки, трансферы или FP.</div>`+
 `${S.draft.length?`<div class="schedule-plan"><b>Черновик в выбранном периоде</b>${draftInWindow.map(x=>`<span class="tag">${dateText(x.epoch)} · ${esc(P[x.out]?.name)} → ${esc(P[x.in_]?.name)}</span>`).join('')||'<span class="small">Запланированных замен в периоде нет</span>'}</div>`:''}`;
}
function calendarSortControl(){
 return `<label>Сортировать команды<select id="cal-tour-sort"><option value="games" ${UI.calendarTourSort==='games'?'selected':''}>Больше игр за период — выше</option><option value="fewest" ${UI.calendarTourSort==='fewest'?'selected':''}>Меньше игр за период — выше</option><option value="name" ${UI.calendarTourSort==='name'?'selected':''}>По алфавиту</option></select></label>`;
}
function calendarOwnedControl(){
 return `<label class="horizontal tour-own"><input type="checkbox" id="cal-own" ${UI.calendarOwn?'checked':''} style="width:auto;margin:0"> Только клубы моего состава</label>`;
}
function calendarToursPage(){
 const T=window.NBACalendarTours;
 if(!T)return '<div class="info warning">Не удалось загрузить модуль календаря. Обнови страницу.</div>';
 const current=clamp(T.tourNumber(now())||1,1,T.seasonTourCount());
 const count=clamp(Number(UI.calendarTourCount)||3,1,12);
 const max=T.seasonTourCount(),maxStart=Math.max(1,max-count+1);
 const start=clamp(Number(UI.calendarTour)||current,1,maxStart);
 const groups=T.tourRange(start,count);
 const dated=g=>g.labelStart.slice(8,10)+'.'+g.labelStart.slice(5,7)+'–'+g.labelEnd.slice(8,10)+'.'+g.labelEnd.slice(5,7);
 const tourOptions=Array.from({length:maxStart},(_,i)=>i+1).map(n=>{
   const t=T.tourRange(n,1)[0];return `<option value="${n}" ${n===start?'selected':''}>Тур ${n} · ${dated(t)}</option>`;
 }).join('');
 return `<div class="card tour-card"><div class="toolbar tour-controls">`+
 `<label>Начальный тур<select id="cal-tour-first">${tourOptions}</select></label>`+
 `<label>Сколько туров<select id="cal-tour-count">${Array.from({length:12},(_,i)=>i+1).map(n=>`<option value="${n}" ${n===count?'selected':''}>${n}</option>`).join('')}</select></label>`+
 calendarSortControl()+calendarOwnedControl()+`</div>`+
 `<div class="horizontal tour-nav"><button type="button" class="button" data-action="cal-prev-tours" ${start===1?'disabled':''}>← Назад</button>`+
 `<button type="button" class="button" data-action="cal-current-tours">Текущий</button>`+
 `<button type="button" class="button" data-action="cal-next-tours" ${start>=maxStart?'disabled':''}>Вперёд →</button>`+
 `<span class="small">Туры ${start}–${start+count-1} из ${max}</span></div>`+
 calendarPeriodTable(groups,'tours')+`</div>`;
}
function calendarWindowPage(){
 const T=window.NBACalendarTours;
 if(!T)return '<div class="info warning">Не удалось загрузить модуль календаря. Обнови страницу.</div>';
 if(!UI.calendarStart||!Number.isFinite(T.daysBetween(UI.calendarStart,UI.calendarStart)))
   UI.calendarStart=T.dayKeyET(now());
 const start=UI.calendarStart<T.FIRST_DATE?T.FIRST_DATE:UI.calendarStart>T.LAST_DATE?T.LAST_DATE:UI.calendarStart;
 UI.calendarStart=start;
 const maxDays=Math.min(T.MAX_WINDOW_DAYS,T.daysBetween(start,T.LAST_DATE)+1);
 const requested=clamp(Math.round(Number(UI.calendarDays)||14),1,maxDays);
 const endCandidate=UI.calendarEnd&&Number.isFinite(T.daysBetween(start,UI.calendarEnd))?UI.calendarEnd:T.addDays(start,requested-1);
 const end=endCandidate<start?start:endCandidate>T.LAST_DATE?T.LAST_DATE:endCandidate;
 const days=Math.min(maxDays,T.daysBetween(start,end)+1);
 UI.calendarEnd=end;UI.calendarDays=days;
 const groups=T.dateRange(start,end);
 return `<div class="card tour-card"><div class="toolbar tour-controls">`+
 `<label>Дата с (NBA, США)<input type="date" id="cal-start" min="${T.FIRST_DATE}" max="${T.LAST_DATE}" value="${start}"></label>`+
 `<label>Дата по (NBA, США)<input type="date" id="cal-end" min="${start}" max="${T.LAST_DATE}" value="${end}"></label>`+
 `<label>Длина окна, дней<input type="number" id="cal-days" min="1" max="${maxDays}" step="1" value="${days}" title="От 1 до ${maxDays} дней"></label>`+
 calendarSortControl()+calendarOwnedControl()+`</div>`+
 `<div class="horizontal tour-nav"><button type="button" class="button" data-action="cal-prev-window" ${start<=T.FIRST_DATE?'disabled':''}>← Предыдущее окно</button>`+
 `<button type="button" class="button" data-action="cal-next-window" ${end>=T.LAST_DATE?'disabled':''}>Следующее окно →</button>`+
 `<span class="small">Можно указать любые даты или количество дней — до конца регулярного сезона.</span></div>`+
 calendarPeriodTable(groups,'window')+`</div>`;
}
function allowedIds(out,owned=S.roster){
 if(!out||!P[out])return [];
 const available=planResult(S.draft).cash;
 const fits=p=>Number.isFinite(prices(p.id))&&prices(p.id)<=available+prices(out)&&owned.filter(id=>id!==out&&P[id]?.team===p.team).length<2;
 return BASE.players.filter(p=>p.id!==out&&p.pos===P[out].pos&&!owned.includes(p.id)).sort((a,b)=>{
  const fa=fits(a),fb=fits(b);if(fa!==fb)return fa?-1:1;
  const from=Math.max(now(),Number.isFinite(UI.plannerWhen)?UI.plannerWhen:now());
  const av=prediction(a.id,from,14).fp||0,bv=prediction(b.id,from,14).fp||0;
  return bv-av;
 });
}
function planResult(draft){
 const fresh=!!CALENDAR&&CALENDAR.status==='verified_public_calendar_with_known_gaps'
   &&Number.isFinite(Date.parse(CALENDAR.updated_at_utc))
   &&now()-Date.parse(CALENDAR.updated_at_utc)<=72*3600000;
 const coverageOk=fresh&&draft.every(t=>Number.isFinite(t.epoch)&&calendarCoverage(t.epoch,1).ok);
 const guard=window.NBATransferGuard,tick=now();
 const checked=guard.validate({players:P,roster:S.roster,cash:S.cash,executed:S.executed,draft,
  games:normalizedGames(),scheduleVerified:coverageOk,nowEpoch:tick});
 const imported=importedQuotaCountsV629(S,draft,tick,guard);
 // The owner specifies Monday 15:00 MSK. Do not authorize a fourth move
 // merely because the legacy alternate midnight hypothesis permits it.
 if(!imported){
  const keys=new Set(draft.filter(t=>Number.isFinite(t.epoch)).map(t=>guard.weekKey(t.epoch,15)));
  if([...keys].some(k=>(checked.quotaUpperBounds?.monday15?.[k]||0)>3)){
   checked.errors=[...new Set([...checked.errors,'Превышена или не подтверждена квота трёх замен по Пн 15:00 МСК'])];checked.valid=false;checked.verified=false;
  }
  return checked;
 }
 const extra=imported.ok?imported.violations:(draft.length?[imported.reason]:[]);
 if(imported.ok){
  checked.used=imported.min15;checked.alternateQuotaWeeks=imported.min00;
  checked.quotaUpperBounds={monday15:imported.max15,monday00:imported.max00};
 }
 checked.errors=[...new Set([...checked.errors,...extra])];
 checked.valid=checked.valid&&!extra.length;checked.verified=false;checked.requiresCheck=true;
 checked.warnings=[...new Set([...checked.warnings,imported.ok?'Квота по ручной отметке Sports.ru и записанным заменам; точный сброс не подтверждён':imported.reason])];
 return checked;
}
function plannedMean(ids,draft,days){const next=now(),horizon=next+days*86400000;if(!calendarCoverage(next,days).ok)return NaN;let sum=0;const allGames=normalizedGames().filter(g=>g.epoch>=next&&g.epoch<horizon&&g.status!=='final');
 for(const g of allGames){let own=[...ids];for(const t of [...draft].sort((a,b)=>a.epoch-b.epoch)){if(t.epoch<=g.epoch-30*60000){const idx=own.indexOf(t.out);if(idx>=0)own[idx]=t.in_;}}for(const id of own){const p=P[id];if(!p)return NaN;if(!(p.team===g.home||p.team===g.away))continue;const mu=learnedMean(p,g),q=probability(p,g);if(![mu,q].every(Number.isFinite))return NaN;sum+=mu*q;}}
 return sum;}
function rangeMean(ids,draft,start,end,assignedPreview=false){
 if(end<=start)return 0;
 const coverage=calendarCoverage(start,(end-start)/86400000);
 if(!coverage.ok&&!(assignedPreview===true&&coverage.knownFixturesUsable===true))return NaN;
 let sum=0, moves=[...draft].sort((a,b)=>a.epoch-b.epoch);
 for(const g of normalizedGames()){
  if(g.epoch<start||g.epoch>=end||g.status==='final')continue;
  const owning=[...ids];
  for(const t of moves){if(t.epoch>g.epoch-30*60000)break;let slot=owning.indexOf(t.out);if(slot>=0)owning[slot]=t.in_;}
  for(const id of owning){const p=P[id];if(!p)return NaN;if(p.team===g.home||p.team===g.away){const mu=learnedMean(p,g),q=probability(p,g);if(![mu,q].every(Number.isFinite))return NaN;sum+=mu*q;}}
 }
 return sum;
}
function prefetchPlannerHistory(){
 if(S.modelMode!=='validated'||!HISTORY_INDEX)return;
 const ids=[...new Set([...S.roster,...S.draft.map(x=>x.in_),UI.plannerIn].filter(Boolean))].slice(0,18);
 for(const pid of ids)scheduleHistory(pid);
}
function plannerModelCoverage(){return S.roster.filter(id=>validatedModelSignal(P[id])).length;}
function planWorlds(draft,days,samples=850){
 // Paired simulations use identical player-game events in baseline and plan.
 // Thus unchanged players cancel in the gain distribution, eliminating bogus noise.
 const start=now(),end=start+days*86400000;
 const games=normalizedGames().filter(g=>g.epoch>=start&&g.epoch<end&&g.status!=='final');
 const moves=[...draft].sort((a,b)=>a.epoch-b.epoch);
 if(S.roster.some(id=>!P[id])||moves.some(m=>!P[m.out]||!P[m.in_]))return null;
 const owningAt=(g,withMoves)=>{let ids=[...S.roster];if(withMoves)for(const t of moves){if(t.epoch>g.epoch-30*60000)break;const i=ids.indexOf(t.out);if(i>=0)ids[i]=t.in_;}return ids.filter(id=>P[id]&&(P[id].team===g.home||P[id].team===g.away));};
 const noiseCache=new Map(),events=[];
 for(const g of games){const baseline=new Set(owningAt(g,false)),planned=new Set(owningAt(g,true));
  for(const pid of new Set([...baseline,...planned])){
   const p=P[pid],mu=learnedMean(p,g),q=probability(p,g);
   if(p.catalog_extension)return null;
   if(![mu,q].every(Number.isFinite))return null;
   if(!noiseCache.has(pid)){
    const empirical=(p.noise||[]).filter(Number.isFinite);
    const average=empirical.length?empirical.reduce((a,b)=>a+b,0)/empirical.length:0;
    noiseCache.set(pid,{values:empirical.map(v=>v-average),sd:Math.max(5,(p.mean_if_play||15)*.45)});
   }
   events.push({pid,mu,q,base:baseline.has(pid),plan:planned.has(pid),noise:noiseCache.get(pid)});
  }
 }
 let seed=(227333+Math.floor(start/86400000)+days*17+events.length*13)>>>0;
 const rand=()=>{seed^=seed<<13;seed^=seed>>>17;seed^=seed<<5;return (seed>>>0)/4294967296;};
 const a=[],b=[],gains=[];
 for(let i=0;i<samples;i++){
  let baseline=0,planned=0;const individual=new Map();
  for(const e of events){
   if(!individual.has(e.pid))individual.set(e.pid,(rand()-.5)*.20);
   if(rand()>=clamp(e.q+individual.get(e.pid),0,1))continue;
   const z=e.noise.values;
   const residual=z.length?z[Math.floor(rand()*z.length)]:(rand()+rand()+rand()+rand()-2)*e.noise.sd;
   const value=e.mu+residual;
   if(e.base)baseline+=value;
   if(e.plan)planned+=value;
  }
  a.push(baseline);b.push(planned);gains.push(planned-baseline);
 }
 const stats=v=>{v.sort((x,y)=>x-y);return {lo:v[Math.floor((v.length-1)*.10)],mid:v[Math.floor((v.length-1)*.50)],hi:v[Math.floor((v.length-1)*.90)]};};
 const wins=gains.filter(v=>v>0).length;const ties=gains.filter(v=>Math.abs(v)<.000001).length;
 return {base:stats(a),plan:stats(b),gain:stats(gains),probBetter:wins/samples,
  games:games.length,playerGameEvents:events.length,n:samples,coverageEnd:Math.max(...normalizedGames().map(g=>g.epoch),0),
  caution:'Сценарные P10–P90: не откалиброванная вероятность результата недели'};
}
function planningControls(){
 const experimental=MODEL_V2?.schema_version===2&&MODEL_V2.status==='validated_for_conditional_game';
 const coverage=plannerModelCoverage();
 return `<div class="card plan-settings"><div class="titledetail"><h2>Как считать ожидаемые FP</h2><span class="pill">Сценарии, не медицинский прогноз</span></div>
 <div class="formgrid"><label>Модель FP и участия<select id="model-mode"><option value="current" ${(S.modelMode||'current')==='current'?'selected':''}>Основная модель релиза</option><option value="research" ${S.modelMode==='research'?'selected':''} ${!FORECAST_STORE?.ok?'disabled':''}>Новая матчевая модель FP + P(play)</option><option value="legacy" ${S.modelMode==='legacy'?'selected':''}>Прежняя формула — для сравнения</option><option value="validated" ${S.modelMode==='validated'?'selected':''} ${!experimental?'disabled':''}>Историческая модель v2 — исследование</option></select></label>
 <label>Риск пропуска<select id="risk-mode"><option value="baseline" ${S.riskMode==='baseline'?'selected':''}>Базовое допущение</option><option value="cautious" ${S.riskMode==='cautious'?'selected':''}>Осторожнее: −15 п.п.</option><option value="allplay" ${S.riskMode==='allplay'?'selected':''}>Все сыграют (кроме ручного OUT)</option></select></label></div>
 <p class="small">Новая модель отдельно оценивает FP при выходе и вероятность участия. Матчевые диапазоны 50/80/95% доступны в карточке игрока. ${S.modelMode==='validated'?'Для прежней модели v2 загружена история '+coverage+' из '+S.roster.length+' игроков. ':''}При отсутствии поддержанной оценки используется явно обозначенный прежний расчёт. Диапазон суммы недели ещё не калиброван, а преимущество замен в реальной игре пока не доказано. Telegram не меняет вероятности.</p></div>`;
}
function scenarioPanel(draft,checked){
 if(!checked.valid||S.roster.length!==10)return '';
 const scenarios=[7,14,28].map(days=>{
  const coverage=calendarCoverage(now(),days);
  return {days,coverage,base:coverage.ok?plannedMean(S.roster,[],days):null,
          plan:coverage.ok?plannedMean(S.roster,draft,days):null,
          distribution:coverage.ok?planWorlds(draft,days):null};
 });
 return `<div class="card"><h2>Прирост и неопределённость</h2><div class="tablewrap"><table><thead><tr><th>Окно</th><th>Без замен</th><th>С планом</th><th>Разница</th><th>Сценарный P10–P90 разницы</th></tr></thead><tbody>${scenarios.map(x=>{
  if(!x.coverage.ok)return `<tr><td>${x.days} дней</td><td colspan="4" class="small">Недостаточно расписания: ${esc(x.coverage.reason)}</td></tr>`;
  if(!x.distribution||![x.base,x.plan].every(Number.isFinite))return `<tr><td>${x.days} дней</td><td colspan="4" class="small">Не все игроко-матчи имеют подтверждённый прогноз. Сумма и сценарный диапазон не рассчитаны.</td></tr>`;
  const gain=x.plan-x.base;
  return `<tr><td>${x.days} дней</td><td>${round(x.base,1)}</td><td>${round(x.plan,1)}</td><td class="${gain>=0?'delta-plus':'delta-minus'}"><b>${gain>=0?'+':''}${round(gain,1)} FP</b></td><td>${round(x.distribution.gain.lo)}…${round(x.distribution.gain.hi)} FP</td></tr>`;
 }).join('')}</tbody></table></div><p class="small">Одинаковые случайные исходы используются для сравнения KEEP и TRANSFER. Диапазоны — модельные сценарии, не откалиброванные 80%-е вероятностные интервалы. Неучтённая стоимость третьей замены остаётся ограничением.</p>${scenarios.filter(x=>!x.coverage.ok).map(x=>`<div class="info warning">${x.days} дней: ${esc(x.coverage.reason)}. Прирост FP не рассчитывается.</div>`).join('')}</div>`;
}
function shortlistPanel(out,when,available){
 if(!window.NBAShortlist || S.roster.length!==10)return '';
 const current=planResult(S.draft);
 if(!planningPriceCheck().ready)return plannerPriceStatus();
 const base={
  out,available,players:P,candidates:BASE.players,
  draft:S.draft,cash:current.cash,whenEpoch:when,nowEpoch:now(),max:5,
  priceOf:id=>scenarioPrice(id,id===out?UI.plannerSell:null),
  validateDraft:planResult,
  coverage:calendarCoverage,
  project:(moves,start,end)=>rangeMean(S.roster,moves,start,end),
  countGames:(id,start,days)=>futureGames(id,start,days).filter(g=>g.epoch>=start+30*60000).length
 };
 const ranked=window.NBAShortlist.rank(base);
 if(!ranked.ready)return `<div class="info warning" style="margin-top:12px"><b>Альтернативы пока не рассчитаны.</b> ${esc(ranked.reason)}</div>`;
 const quota=quotaSnapshotForStateV629(Math.max(now(),when));
 const remaining=quota?.known?Math.max(0,3-(current.used[moscowWeek(when)]||0)):null;
 const rows=ranked.rows.map(x=>{
  const p=P[x.id];const gain=v=>`<span class="${v>=0?'delta-plus':'delta-minus'}">${v>=0?'+':''}${round(v,1)} FP</span>`;
  const risk=S.medical[x.id]==='out'?'Ручной OUT':S.medical[x.id]==='questionable'?'Ручной статус: под вопросом':p.risk>=3?'Проверить статус':'Статус не подтверждён';
  return `<tr><td><b>${esc(p.name)}</b><div class="small">${esc(p.team)} · ${esc(risk)}</div></td><td>${round(x.price)}<div class="small">${esc(sportsPriceLabel(x.id))}</div></td><td>${x.games7} / ${x.games14}</td><td>${gain(x.gain7)}</td><td>${gain(x.gain14)}</td><td><button class="ghost" data-shortlist="${esc(x.id)}">Подставить</button></td></tr>`;
 }).join('');
 return `<div class="shortlist-panel" style="margin-top:18px"><div class="titledetail"><h3>Проверить альтернативы</h3><span class="small">Оценка замен (Пн 15:00): ${remaining===null?'н/д':remaining+'/3'} · проверьте Sports.ru</span></div>
 <p class="small">Тот же слот, бюджет и лимит команд. Разница FP рассчитана с выбранного момента замены относительно KEEP, с учётом уже существующего черновика. ${SPORTS_REFERENCE?'Цены из датированного среза':'Цены приблизительные'}; покупка всегда проверяется на Sports.ru.</p>
 ${rows?`<div class="tablewrap"><table><thead><tr><th>Кандидат</th><th>Цена</th><th>Игр 7/14 дней</th><th>Δ 7 дней</th><th>Δ 14 дней</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`:'<div class="info warning">Нет условно допустимых кандидатов. Сохранение игрока (KEEP) — допустимое решение.</div>'}
 <div class="small" style="margin-top:8px">${ranked.eligible} условно допустимых из ${ranked.checked} рассмотренных. Это сценарные оценки, не доказанные вероятности и не гарантия выгодного трансфера. Если нет положительной разницы — KEEP.</div></div>`;
}
function chainSignature(){return JSON.stringify({r:S.roster,d:S.draft,c:S.cash,e:S.executed,origin:S.rosterOrigin,openingQuota:S.openingQuota,
 p:S.prices,priceManualReference:S.priceManualReference,sportsRef:SPORTS_REFERENCE?.source_sha256,t:S.teamOverrides,m:S.medical,live:LIVE.updated_at_utc,cal:CALENDAR?.updated_at_utc,
 official:OFFICIAL_FEED?.updated_at_utc,forecastIssued:MODEL_FORECASTS?.issued_at_utc,forecastModel:MODEL_FORECASTS?.model_manifest_sha256,forecastSource:MODEL_FORECASTS?.source_manifest_sha256,
 model:S.modelMode,risk:S.riskMode});}
function chainPanel(out,when){
 if(!window.NBAChainPlanner||S.roster.length!==10)return '';
 const readiness=advicePreflight(UI.chainDays,when);
 const result=readiness.ready&&UI.chainResult?.signature===chainSignature()?UI.chainResult:null;
 const gain=n=>`<strong class="${n>=0?'delta-plus':'delta-minus'}">${n>=0?'+':''}${round(n,1)} FP</strong>`;
 const kind={keep:'KEEP · сохранить игрока',now:'Одна замена в выбранный момент',later:'Одна замена позже',chain:'Цепочка из двух замен'};
 const resultHtml=!result?'':!result.ready?
  `<div class="info warning" role="status">${esc(result.reason)}</div>`:
  `<div class="chain-results" role="status"><p class="small">Прогноз от ${dateText(result.start)} на ${result.horizonDays} дней. Базовый сценарий KEEP: ${round(result.baseline,1)} FP всей команды. Вариантов проверено: ${result.tested} (в финале подробно сравнено: ${result.eligible}).</p>
   ${result.routes.map((route,i)=>`<div class="chain-route"><div class="horizontal" style="justify-content:space-between"><span class="pill">${esc(kind[route.kind]||route.kind)}</span>${gain(route.gain)}</div>
    ${route.moves.length?`<div class="small">После условного резерва ${result.opportunityPenalty} FP на замену: ${gain(route.net)}. Ходов: ${route.moves.length}. Касса по неизменным ценам: ${round(route.cash)}.</div>`:'<div class="small">Ноль дополнительных ходов. Сохранение состава — полноценный вариант.</div>'}
    ${route.moves.map((m,j)=>`<div class="chain-step"><b>${j+1}.</b> ${esc(P[m.out]?.name||m.out)} → <b>${esc(P[m.in_]?.name||m.in_)}</b> <span class="small">${dateText(m.epoch)} МСК · ${round(m.sell)} → ${round(m.buy)}</span></div>`).join('')}
    <div class="chain-weeks">${route.weekly.map(w=>`<span class="chain-week">С ${esc(w.week)}: ${w.gain==null?'н/д':(w.gain>=0?'+':'')+round(w.gain,1)} FP</span>`).join('')}</div>
    ${route.warnings.length?`<div class="small warntext">Нужна проверка: ${esc(route.warnings.slice(0,3).join(' · '))}</div>`:''}
    ${route.moves.length?`<button class="button chain-copy" data-chain-apply="${i}">Добавить ${route.moves.length===1?'шаг':'оба шага'} в черновик</button>`:''}</div>`).join('')}
   <p class="small">Сравниваем только сценарии для выбранного слота; это не глобальная оптимизация десятки. Существующие трансферы в черновике учтены. Будущие цены и время разблокировки неизвестны, FP и резервы замены — сценарные оценки, а не гарантии.</p></div>`;
 return `<div class="card chain-panel" id="chain-panel"><div class="titledetail"><h2>Когда выгоднее менять: сейчас или позже?</h2><span class="pill">Без автоматических трансферов</span></div>
  <p>Сравните KEEP, покупку сейчас, ожидание и двухшаговую цепочку. Доступные ходы и лимит команд проверяются на каждой стадии. Условная цена сохранённого хода помогает не менять игрока ради небольшого преимущества.</p>
  <div class="formgrid"><label>Горизонт оценки<select id="chain-days">${[14,21,28].map(n=>`<option value="${n}" ${UI.chainDays===n?'selected':''}>${n} дней</option>`).join('')}</select></label>
  <label>Резерв одного трансфера<select id="chain-penalty">${[0,4,8].map(n=>`<option value="${n}" ${UI.chainPenalty===n?'selected':''}>${n===0?'0 FP · максимальный риск':n===4?'4 FP · баланс':'8 FP · беречь ходы'}</option>`).join('')}</select></label></div>
  ${!readiness.ready?`<div class="info warning" role="status">Рекомендации заблокированы: ${esc(readiness.reasons.slice(0,2).join(' '))}</div>`:''}
  <div class="toolbar"><button class="primary" data-action="calculate-chains" ${readiness.ready?'':'disabled'}>Сравнить цепочки для ${esc(P[out]?.name||'игрока')}</button><span class="small">Старт: ${dateText(when)} МСК</span></div>
  ${resultHtml}<div class="small">* Резерв хода — не реальный штраф Sports.ru и не доказанная оптимальная стоимость замены. Он влияет только на сортировку стратегий. Цены будущих игроков моделируются по текущей оценке.</div></div>`;
}
function scenarioScorePlayer(id,start,end){
 const p=P[id];if(!p)return NaN;
 let total=0;
 for(const g of normalizedGames()){
  if(g.status==='final'||g.epoch<start||g.epoch>=end)continue;
  if(g.home!==p.team&&g.away!==p.team)continue;
  const mu=learnedMean(p,g),chance=probability(p,g);
  if(!Number.isFinite(mu)||!Number.isFinite(chance))return NaN;
  total+=mu*chance;
 }
 return total;
}
function budgetSignature(){
 return chainSignature()+JSON.stringify({pos:UI.budgetPosition,target:UI.budgetTarget,
  out:UI.budgetOut,buy:UI.budgetBuy,days:UI.budgetDays,
  penalty:UI.budgetPenalty,moves:UI.budgetMoves,when:UI.plannerWhen});
}
function budgetPanel(){
 if(!window.NBABudgetPackage||S.roster.length!==10)return '';
 const checked=planResult(S.draft),owned=checked.valid?checked.roster:S.roster;
 const t=Number.isFinite(UI.plannerWhen)?UI.plannerWhen:now()+20*60000;
 const week=moscowWeek(t),quotaAtPlan=quotaSnapshotForStateV629(t);
 const remaining=quotaAtPlan?.known?Math.max(0,3-(checked.used?.[week]||0)):null;
 const options=BASE.players.filter(p=>p&&!owned.includes(p.id)&&(p.forecast&&p.legacy_seed_use_allowed!==false||futureGames(p.id,now(),UI.budgetDays).some(g=>researchForGame(p,g)))&&
  (UI.budgetPosition==='all'||p.pos===UI.budgetPosition))
  .sort((a,b)=>prices(b.id)-prices(a.id)||a.name.localeCompare(b.name));
 const selected=options.some(p=>p.id===UI.budgetTarget)?UI.budgetTarget:null;
 const target=selected?P[selected]:null;
 const outs=target?owned.filter(id=>P[id]?.pos===target.pos):[];
 const out=outs.includes(UI.budgetOut)?UI.budgetOut:'auto';
 const buy=UI.budgetBuy!=null?UI.budgetBuy:(target?prices(target.id):null);
 const deficits=target&&checked.valid?outs.filter(id=>out==='auto'||out===id)
  .map(id=>({id,short:Math.max(0,buy-checked.cash-prices(id))})):[];
 const readiness=advicePreflight(UI.budgetDays,t);
 const result=readiness.ready&&UI.budgetResult?.signature===budgetSignature()?UI.budgetResult:null;
 const routes=result?.ready?result.routes:[];
 const signed=n=>`<strong class="${n>=0?'delta-plus':'delta-minus'}">${n>=0?'+':''}${round(n,1)} FP</strong>`;
 const detail=!result?'':!result.ready?
  `<div class="info warning" role="status">${esc(result.reason)}${result.requiredByOut?.length?`<div class="small">Нужно дополнительно: ${result.requiredByOut.map(v=>esc(P[v.out]?.name||v.out)+': '+round(v.deficit)).join(' · ')}</div>`:''}</div>`:
  `<div class="budget-results" role="status">${routes.length&&routes[0].net<=0?'<div class="info warning"><b>KEEP выглядит выгоднее.</b> Цель можно профинансировать, но найденные пакеты теряют ожидаемые FP или не оправдывают расход ходов.</div>':''}<p class="small">KEEP: ${round(result.baseline,1)} FP за ${result.horizonDays} дней. Оценочно доступно ходов по журналу (граница Пн 15:00): ${remaining===null?'н/д · часы прежних замен неизвестны':result.remaining}; фактическую квоту проверьте на Sports.ru. Найдено допустимых пакетов при полной проверке: ${result.eligible}. Ограниченный поиск — не гарантия глобального оптимума.</p>
    ${routes.map((r,i)=>`<div class="budget-route"><div class="horizontal" style="justify-content:space-between;gap:10px"><b>${r.moves.length===1?'Прямая покупка':r.moves.length===2?'Покупка + 1 замена для бюджета':'Покупка + 2 замены для бюджета'}</b>${signed(r.gain)}</div>
      <div class="small">С резервом ${UI.budgetPenalty} FP за ход: ${signed(r.net)} · ходов ${r.moves.length} · касса после ${round(r.cash)}</div>
      ${r.moves.map((m,j)=>`<div class="budget-step"><span class="budget-step-index">${j+1}</span><div><b>${j===r.moves.length-1?'Целевая покупка':'Сначала освободить бюджет'}</b><div>${esc(P[m.out]?.name||m.out)} → <b>${esc(P[m.in_]?.name||m.in_)}</b></div><div class="small">${round(m.sell)} → ${round(m.buy)} · касса после ${round(r.stepCash?.[j])} · ${dateText(m.epoch)} МСК</div></div></div>`).join('')}
      <div class="small">Разница FP сравнивается с KEEP всей десятки, включая уже существующий черновик. Суммарные FP всей команды, а не только дорогого игрока.</div>
      ${r.warnings?.length?`<div class="small warntext">Проверьте: ${esc(r.warnings.slice(0,3).join(' · '))}</div>`:''}
      <button class="button" data-budget-apply="${i}">Добавить все ${r.moves.length} шага в черновик</button></div>`).join('')}
    <p class="small">${esc(result.disclaimer)}</p></div>`;
 return `<div class="card budget-panel" id="budget-panel"><div class="titledetail"><h2>Хочу дорогого игрока — как освободить бюджет?</h2><span class="pill">Новый режим · v6.4</span></div>
  <p class="small">Укажите обязательную покупку, и сервис подберёт, кого ещё заменить сейчас, чтобы хватило денег. Можно предложить обе продажи автоматически или самому выбрать, с кем расстаться ради цели. <b>Все ходы идут в указанное ниже время — сначала освобождение бюджета, затем покупка.</b></p>
  <div class="formgrid">
    <label>Позиция цели<select id="budget-position">${['all',...POS].map(pos=>`<option value="${pos}" ${pos===UI.budgetPosition?'selected':''}>${pos==='all'?'Любая позиция':pos+' · '+POSRU[pos]}</option>`).join('')}</select></label>
    <label>Кого хочу купить<select id="budget-target"><option value="">Выбери игрока IN</option>${options.map(p=>`<option value="${p.id}" ${selected===p.id?'selected':''}>${esc(p.name)} · ${p.pos} · ${p.team} · ${round(prices(p.id))}</option>`).join('')}</select></label>
    <label>Кого продать в этом слоте<select id="budget-out" ${target?'':'disabled'}><option value="auto" ${out==='auto'?'selected':''}>Подбери автоматически</option>${outs.map(id=>`<option value="${id}" ${out===id?'selected':''}>${esc(P[id].name)} · оценка ${round(prices(id))}</option>`).join('')}</select></label>
    <label>Цена целевой покупки (Sports.ru)<input id="budget-buy" type="number" min="0" step="1" ${target?'':'disabled'} value="${buy==null?'':Number.isFinite(buy)?buy:''}"></label>
    <label>Момент выполнения пакета (МСК)<input id="budget-when" type="datetime-local" value="${moscowInput(t)}"></label>
    <label>Максимум новых ходов (включая цель)<select id="budget-moves">${[1,2,3].map(n=>`<option value="${n}" ${UI.budgetMoves===n?'selected':''}>${n} ${n===1?'ход':'хода'}</option>`).join('')}</select></label>
    <label>Оценивать за<select id="budget-days">${[7,14,21,28].map(n=>`<option value="${n}" ${UI.budgetDays===n?'selected':''}>${n} дней</option>`).join('')}</select></label>
    <label>Резерв за потраченный ход<select id="budget-penalty">${[0,4,8].map(n=>`<option value="${n}" ${UI.budgetPenalty===n?'selected':''}>${n} FP ${n===0?'· не беречь':n===4?'· баланс':'· беречь ходы'}</option>`).join('')}</select></label>
  </div>
  ${target?`<div class="info budget-need"><b>Касса по текущему черновику: ${round(checked.cash)}.</b> Цель стоит ${round(buy)}.${deficits.length?`<div>Не хватает при продаже выбранного игрока: ${deficits.map(d=>`${esc(P[d.id]?.name||d.id)} — ${round(d.short)}`).join(' · ')}.</div>`:''}<div class="small">Цены остальных игроков берутся из раздела «Данные» (или расчётно). Проверьте их на Sports.ru.</div></div>`:''}
  ${!readiness.ready?`<div class="info warning" role="status">Рекомендации заблокированы: ${esc(readiness.reasons.slice(0,2).join(' '))}</div>`:''}
  <div class="toolbar"><button class="primary" data-action="calculate-budget" ${!readiness.ready||!target||remaining===0?'disabled':''}>Найти пакеты под покупку</button><span class="small">По журналу: ${remaining===null?'н/д': 'до '+remaining+'/3'} (гипотеза Пн 15:00) · реальный остаток — Sports.ru · ${dateText(t)} МСК</span></div>
  ${detail}<p class="small">Черновик не совершает трансферы. Если цены на Sports.ru отличаются, обновите их и пересчитайте. Цена цели в этом поле используется только для сценария, не меняя профиль.</p></div>`;
}
function calculateBudget(){
 if(!window.NBABudgetPackage)return showMsg('Модуль финансирования покупки недоступен.');
 const t=moscowEpoch(document.getElementById('budget-when')?.value);
 if(!Number.isFinite(t))return showMsg('Укажите момент замены по Москве.');
 const readiness=advicePreflight(UI.budgetDays,t);
 if(!readiness.ready){UI.budgetResult=null;return showMsg('Рекомендации заблокированы: '+readiness.reasons.slice(0,2).join(' '));}
 const target=document.getElementById('budget-target')?.value;
 if(!P[target])return showMsg('Выбери игрока, которого хочешь купить.');
 const buy=num(document.getElementById('budget-buy')?.value);
 if(!Number.isFinite(buy)||buy<0)return showMsg('Впишите фактическую цену целевой покупки.');
 if(!Number.isFinite(scenarioPrice(target,buy)))return showMsg('Цена целевой покупки недоступна или не совпадает со срезом Sports.ru.');
 UI.plannerWhen=t;UI.budgetTarget=target;UI.budgetBuy=buy;
 const forced=UI.budgetOut!=='auto'?UI.budgetOut:null;
 const games=normalizedGames();
 const atLock=(id,when)=>games.some(g=>g.status!=='final'&&
  (g.home===P[id]?.team||g.away===P[id]?.team)&&
  when>=g.epoch-30*60000&&when<g.epoch);
 const r=window.NBABudgetPackage.solve({players:P,roster:S.roster,candidates:BASE.players,
  existingDraft:S.draft,nowEpoch:now(),whenEpoch:t,targetId:target,
  forcedOutId:forced,maxMoves:UI.budgetMoves,horizonDays:UI.budgetDays,
  opportunityPenalty:UI.budgetPenalty,
  priceOf:id=>scenarioPrice(id,id===target?buy:null),validateDraft:planResult,
  coverage:calendarCoverage,scorePlayer:scenarioScorePlayer,
  project:(moves,start,end)=>rangeMean(S.roster,moves,start,end),
  isCandidateAvailable:id=>S.medical[id]!=='out',isBlocked:atLock});
 r.signature=budgetSignature();UI.budgetResult=r;
 view();document.getElementById('budget-panel')?.scrollIntoView?.({behavior:'smooth',block:'start'});
}
function applyBudget(index){
 const readiness=advicePreflight(UI.budgetDays,UI.budgetResult?.start??now());
 if(!readiness.ready)return showMsg('Рекомендации заблокированы: '+readiness.reasons.slice(0,2).join(' '));
 const r=UI.budgetResult;
 if(!r?.ready||r.signature!==budgetSignature())return showMsg('Данные изменились — пересчитайте пакет.');
 const route=r.routes?.[index];
 if(!route?.moves?.length)return showMsg('Нет выбранных замен для добавления.');
 if(route.moves.some(m=>m.epoch<now()-60000))return showMsg('Время уже прошло — пересчитайте план.');
 if(!calendarCoverage(r.start,r.horizonDays).ok)return showMsg('Календарь изменился — пересчитайте пакет.');
 const checked=planResult([...S.draft,...route.moves]);
 if(!checked.valid)return showMsg('Пакет более не допустим: '+checked.errors.join(' · '));
 const summary=route.moves.map((m,i)=>`${i+1}. ${P[m.out]?.name||m.out} → ${P[m.in_]?.name||m.in_} · ${round(m.sell)} → ${round(m.buy)}`).join('\n');
 if(!confirm('Добавить '+route.moves.length+' шаг(а) ТОЛЬКО В ЧЕРНОВИК?\n\n'+summary+'\n\nВыполните реальные замены на Sports.ru вручную, по порядку, проверяя цены и блокировки.'))return;
 S.draft.push(...route.moves);save();view();showMsg('Все шаги добавлены только в черновик. Реальных трансферов не совершено.');
}
function ownerMarketReadiness(route){
 if(!route?.moves?.length||!window.NBADecisionEvidence?.marketReadiness)return null;
 let priceArchive=null;
 try{priceArchive=window.NBAPriceEvidence?.read(localStorage)||null;}catch{}
 return window.NBADecisionEvidence.marketReadiness({route,nowEpoch:now(),
  priceArchive,cash:S.cash,draftCount:S.draft.length,
  weekKey:window.NBATransferGuard.weekKey});
}
function multiEvidence(route){
 // Read-only: a private price receipt is never copied to S or Firebase.
 if(!route?.moves?.length||!window.NBADecisionEvidence)return null;
 let archive=null,localError='';
 try{archive=window.NBAPriceEvidence?.read(localStorage)||null;}
 catch{localError='Локальный журнал цен недоступен';}
 const officialQuality=window.NBAOfficialStatus?.validate(OFFICIAL_FEED);
 const isFresh=!!officialQuality?.ok&&Number.isFinite(officialQuality.updatedAt)
   &&now()-officialQuality.updatedAt>=0&&now()-officialQuality.updatedAt<=12*3600000;
 const report=window.NBADecisionEvidence.audit({
  route,nowEpoch:now(),priceArchive:archive,
  officialReports:officialForPlayers([...new Set(route.moves.map(m=>m.in_))]),
  officialFeedValid:isFresh
 });
 if(report.ready&&localError)report.warnings.unshift(localError);
 return report;
}
function multiEvidenceHtml(route){
 const audit=multiEvidence(route);
 if(!audit?.ready)return '';
 const urgent=audit.entries.filter(x=>x.officialStatus==='out');
 const head=urgent.length
   ? 'Внимание: NBA OUT у покупаемого игрока — проверьте матч'
   : audit.counts.priceConflict
     ? 'Цена в плане отличается от последней ручной отметки Sports.ru'
     : 'Проверка цен и участия перед решением';
 const details=audit.entries.map(e=>{
  const name=esc(P[e.in_]?.name||e.in_);
  const quote=e.quoteStatus==='no_pair_snapshot'?'нет ручной отметки обеих цен':
   e.quoteStatus==='snapshot_disagrees_with_scenario'?
     `ручная цена ${round(e.manualSell)} → ${round(e.manualBuy)} отличается от плана ${round(e.scenarioSell)} → ${round(e.scenarioBuy)}`:
   e.quoteStatus==='old_matching_snapshot'?'ручная отметка старше часа':
   e.quoteStatus==='restored_snapshot_unverified'?'отметка восстановлена из файла, время не доказано':
     'ручная отметка совпадает с планом, но это не живая котировка';
  return `<div class="small">${name}: ${esc(quote)}${e.officialStatus?` · NBA ${esc(e.officialStatus.toUpperCase())} (${esc(dateText(e.officialTipEpoch))} МСК)` : ''}</div>`;
 }).join('');
 return `<details class="info warning" style="margin-top:8px"><summary><b>${head}</b></summary>
  ${details}${audit.warnings.map(w=>`<p class="small">${esc(w)}</p>`).join('')}
  <p class="small">Отметки цен локальные, будущие котировки и участие не гарантированы. Ни одна проверка не совершает замен.</p>
 </details>`;
}
function lastDecisionCoverageText(){
 try{
  const api=window.NBADecisionJournal;
  if(!api?.inspectCoverage)return '';
  const last=api.read(localStorage).entries.at(-1);
  if(!last)return '';
  const x=api.inspectCoverage(last,LIVE,{nowMs:now(),sourceVerified:publicFeedValidated});
  if(x.status==='PENDING_HORIZON')return '\u041f\u043e\u0441\u043b\u0435\u0434\u043d\u0438\u0439 \u0441\u043d\u0438\u043c\u043e\u043a: \u0440\u0435\u0437\u0443\u043b\u044c\u0442\u0430\u0442\u044b \u043e\u0436\u0438\u0434\u0430\u044e\u0442\u0441\u044f \u0434\u043e '+dateText(Date.parse(x.end_utc))+' \u041c\u0421\u041a.';
  if(x.status==='LEGACY_NO_FROZEN_SLATE')return '\u041f\u0440\u0435\u0434\u044b\u0434\u0443\u0449\u0438\u0439 \u0441\u043d\u0438\u043c\u043e\u043a \u043d\u0435 \u0441\u043e\u0434\u0435\u0440\u0436\u0438\u0442 \u0441\u043e\u0445\u0440\u0430\u043d\u0451\u043d\u043d\u043e\u0433\u043e \u043a\u0430\u043b\u0435\u043d\u0434\u0430\u0440\u044f; \u043f\u043e\u043b\u043d\u044b\u0439 \u0430\u043d\u0430\u043b\u0438\u0437 \u043d\u0435\u0434\u043e\u0441\u0442\u0443\u043f\u0435\u043d.';
  if(x.status==='SOURCE_UNVERIFIED')return '\u041d\u0435\u0442 \u043f\u043e\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0451\u043d\u043d\u043e\u0433\u043e NBA-\u0441\u0440\u0435\u0437\u0430 \u0434\u043b\u044f \u043f\u0440\u043e\u0432\u0435\u0440\u043a\u0438 \u0437\u0430\u0432\u0435\u0440\u0448\u0451\u043d\u043d\u043e\u0433\u043e \u043f\u0435\u0440\u0438\u043e\u0434\u0430.';
  if(x.status==='SCHEDULE_CHANGED_AFTER_CAPTURE')return '\u0420\u0430\u0441\u043f\u0438\u0441\u0430\u043d\u0438\u0435 \u0438\u0437\u043c\u0435\u043d\u0438\u043b\u043e\u0441\u044c \u043f\u043e\u0441\u043b\u0435 \u0437\u0430\u043f\u0438\u0441\u0438: \u0430\u0432\u0442\u043e\u043c\u0430\u0442\u0438\u0447\u0435\u0441\u043a\u043e\u0435 \u0441\u0440\u0430\u0432\u043d\u0435\u043d\u0438\u0435 \u0437\u0430\u0431\u043b\u043e\u043a\u0438\u0440\u043e\u0432\u0430\u043d\u043e.';
  if(x.status==='PLAYER_CLUB_TENURE_CONFLICT')return 'Обнаружено расхождение команды игрока с моментом прогноза. Сверка NBA заблокирована.';
  if(x.status==='UNVERIFIED_OWNERSHIP_PATH')return 'Сценарий содержит неоднозначную цепочку владения игроками. Сверка NBA заблокирована.';
  if(x.status==='INCOMPLETE_PUBLIC_OUTCOMES'){
   if(x.final_games_matched===0)return 'После окончания периода пока нет подтверждённых завершённых NBA-матчей из сохранённого календаря.';
   const r=x.routes?.[x.selected_index];
   if(r)return 'NBA-\u043f\u043e\u043a\u0440\u044b\u0442\u0438\u0435: '+r.observed_played_rows+' \u0441\u044b\u0433\u0440\u0430\u043d\u043d\u044b\u0445 \u0437\u0430\u043f\u0438\u0441\u0435\u0439 \u0438\u0437 '+r.expected_player_games_on_final_games+' \u0442\u0440\u0435\u0431\u0443\u0435\u043c\u044b\u0445; \u043f\u0440\u043e\u043f\u0443\u0441\u043a\u0438 \u043e\u0441\u0442\u0430\u044e\u0442\u0441\u044f \u043d\u0435\u0438\u0437\u0432\u0435\u0441\u0442\u043d\u044b\u043c\u0438, \u043d\u0435 \u043d\u0443\u043b\u0435\u0432\u044b\u043c\u0438.';
  }
  if(x.status==='NBA_PLAYED_ROWS_ONLY_NOT_OFFICIAL')return '\u0421\u044b\u0433\u0440\u0430\u043d\u043d\u044b\u0435 NBA-\u0441\u0442\u0440\u043e\u043a\u0438 \u0441\u043e\u0431\u0440\u0430\u043d\u044b, \u043d\u043e \u043e\u0444\u0438\u0446\u0438\u0430\u043b\u044c\u043d\u0430\u044f \u0432\u044b\u0433\u043e\u0434\u0430 \u043d\u0430 Sports.ru \u043d\u0435 \u0434\u043e\u043a\u0430\u0437\u0430\u043d\u0430.';
  return '\u041f\u0440\u043e\u0432\u0435\u0440\u043a\u0430 \u043f\u043e\u043a\u0430 \u043e\u0433\u0440\u0430\u043d\u0438\u0447\u0435\u043d\u0430 \u0434\u0430\u043d\u043d\u044b\u043c\u0438 NBA; \u0444\u0430\u043a\u0442\u0438\u0447\u0435\u0441\u043a\u0438\u0435 \u043a\u043e\u0442\u0438\u0440\u043e\u0432\u043a\u0438 \u0438 \u0437\u0430\u0447\u0451\u0442 Sports.ru \u043d\u0435 \u043f\u043e\u0434\u0442\u0432\u0435\u0440\u0436\u0434\u0435\u043d\u044b.';
 }catch{return '';}
}
function creditReviewPage(direction){
 const entry=creditReviewSelection().entry;
 if(!entry)return;
 const api=window.NBADecisionJournal;
 const total=api.differentialEvidence(entry).unique_sportsru_credit_requests.length;
 const pages=Math.max(1,Math.ceil(total/api.CREDIT_PAGE_SIZE));
 const next=Math.max(0,Math.min(pages-1,(UI.creditPage||0)+direction));
 if(next===(UI.creditPage||0))return;
 if(UI.creditDirty&&!confirm('\u041d\u0430 \u044d\u0442\u043e\u0439 \u0441\u0442\u0440\u0430\u043d\u0438\u0446\u0435 \u0435\u0441\u0442\u044c \u043d\u0435\u0441\u043e\u0445\u0440\u0430\u043d\u0451\u043d\u043d\u044b\u0435 FP. \u041f\u0435\u0440\u0435\u0439\u0442\u0438 \u0438 \u043e\u0442\u0431\u0440\u043e\u0441\u0438\u0442\u044c \u0438\u0445?'))return;
 UI.creditPage=next;UI.creditDirty=false;UI.creditPanelOpen=true;UI.journalPanelOpen=true;
 view();
}
// Every saved horizon is audited without reissuing its forecast or scoring
// Sports.ru from NBA rows. A decision-level count is NOT an independent test N.

// PR175: older frozen decisions remain reviewable after new snapshots are taken.
// Selection is ephemeral and cannot alter captured plans, stamps or credit IDs.
function creditReviewSelection(){
 const api=window.NBADecisionJournal;
 if(!api?.differentialEvidence)return {available:[],entry:null};
 const available=api.read(localStorage).entries.filter(e=>{
  try{return api.differentialEvidence(e).status==='FROZEN_MODEL_REQUEST_NOT_OFFICIAL';}
  catch{return false;}
 });
 return {available,entry:available.find(e=>e.captured_at_utc===UI.creditDecisionAt)||available.at(-1)||null};
}
function decisionJournalCreditHtml(){
 const api=window.NBADecisionJournal;
 if(!api?.creditReview)return '';
 const selection=creditReviewSelection();
 const entry=selection.entry;
 if(!entry)return '<p class="small">Пока нет сохранённых решений с поматчевым списком для сверки.</p>';
 const req=api.differentialEvidence(entry);
 const record=api.creditFind(localStorage,entry);
 const result=api.creditReview(entry,record,{nowMs:now()});
 const count=req.unique_sportsru_credit_requests.length;
 const savedAt=new Set(api.creditRead(localStorage).reviews.map(r=>r.captured_at_utc));
 const choices=selection.available.slice().reverse().map(e=>{
  const kind=e.scenario.routes[e.scenario.chosen_index]?.kind||'unknown';
  const title=dateText(Date.parse(e.captured_at_utc))+' МСК · '+e.scenario.horizon_days+
   ' дн. · '+kind.toUpperCase()+(savedAt.has(e.captured_at_utc)?' · сохранено':'');
  return `<option value="${esc(e.captured_at_utc)}" ${e===entry?'selected':''}>${esc(title)}</option>`;
 }).join('');
 const pageSize=api.CREDIT_PAGE_SIZE;
 const pageCount=Math.max(1,Math.ceil(count/pageSize));
 const page=Math.max(0,Math.min(pageCount-1,UI.creditPage||0));
 UI.creditPage=page;
 const first=page*pageSize,last=Math.min(count,first+pageSize);
 const existing=new Map((record?.rows||[]).map(r=>[r.game_id+'|'+r.player_id,r]));
 const lines=req.unique_sportsru_credit_requests.slice(first,last).map((r,j)=>{
  const i=first+j;
  const saved=existing.get(r.game_id+'|'+r.player_id);
  const status=saved?.participation_status||'unknown';
  const score=saved?.sportsru_credited_fp;
  const receipt=saved?.source_ref||'';
  const label=esc(P[r.player_id]?.name||r.player_id);
  const when=esc(dateText(Date.parse(r.tipoff_utc)));
  return `<tr><td>${label}<span class="small"> · ${when}</span></td>
   <td><select data-credit-status="${i}" aria-label="Участие ${label}">
    <option value="unknown" ${status==='unknown'?'selected':''}>Неизвестно</option>
    <option value="played" ${status==='played'?'selected':''}>Сыграл</option>
    <option value="official_dnp" ${status==='official_dnp'?'selected':''}>DNP по Sports.ru</option></select></td>
   <td><input type="number" step="0.01" min="-1000" max="1000" data-credit-fp="${i}"
    aria-label="FP Sports.ru ${label}" value="${score===null||score===undefined?'':esc(String(score))}"
    placeholder="н/д"></td>
   <td><input data-credit-source="${i}" maxlength="300" aria-label="Источник FP ${label}"
    value="${esc(receipt)}" placeholder="Ссылка или описание"></td></tr>`;
 }).join('');
 const manuallyComplete=(record?.rows||[]).filter(r=>
  Number.isFinite(r.sportsru_credited_fp)&&
  ['played','official_dnp'].includes(r.participation_status)&&
  r.source_ref?.length>3).length;
 const paging=pageCount>1?
  `<div class="credit-pagination"><span>\u0421\u0442\u0440\u0430\u043d\u0438\u0446\u0430 ${page+1} / ${pageCount} \u00b7 ${first+1}\u2013${last} \u0438\u0437 ${count}</span>
   <button type="button" class="ghost" data-action="journal-credit-page-prev" ${page===0?'disabled':''}>\u041d\u0430\u0437\u0430\u0434</button>
   <button type="button" class="ghost" data-action="journal-credit-page-next" ${page===pageCount-1?'disabled':''}>\u0414\u0430\u043b\u0435\u0435</button></div>`:'';
 const resultText=result.status==='MANUAL_CONDITIONAL_ONLY' 
  ?`Ручной условный расчёт против KEEP: <b>${round(result.selected_conditional_delta_fp)} FP</b>. Это не проверенный результат Sports.ru и не доказательство выполненной замены.`
  :result.status==='HORIZON_PENDING'?'Период ещё не завершился; расчёт результата недоступен.'
  :result.status==='KEEP_REFERENCE_ONLY'?'Выбран KEEP. Для него нет собственного выигрыша относительно KEEP.'
  :`Не хватает ${result.selected_missing??'н/д'} начислений для выбранного варианта.`;
 return `<details class="journal-credit-review" ${UI.creditPanelOpen?'open':''}><summary>Проверить начисления Sports.ru вручную · ${count} строк</summary>
 <label class="credit-review-picker">Сохранённое решение<select id="credit-review-snapshot" aria-label="Выбрать сохранённое решение">${choices}</select></label>
 <p class="small">Доступно ${selection.available.length} решений с frozen-календарём. Ручные FP относятся только к выбранному снимку, не меняют исходный журнал и не отправляются в облако. Ссылка на источник не является автоматической проверкой Sports.ru.</p>
 <p class="small">${resultText}</p>
 <p class="small">\u0421\u043e\u0445\u0440\u0430\u043d\u0435\u043d\u043e \u0432\u0440\u0443\u0447\u043d\u0443\u044e: ${manuallyComplete} / ${count} \u0441\u0442\u0440\u043e\u043a (\u043d\u0435 \u043f\u0440\u043e\u0432\u0435\u0440\u0435\u043d\u043e \u043d\u0435\u0437\u0430\u0432\u0438\u0441\u0438\u043c\u043e).</p>
 ${paging}
 ${pageCount>1?'<p class="small">\u0412\u0432\u043e\u0434\u0438\u0442\u0435 \u0438 \u0441\u043e\u0445\u0440\u0430\u043d\u044f\u0439\u0442\u0435 \u0441\u0442\u0440\u0430\u043d\u0438\u0446\u044b \u043f\u043e\u043e\u0447\u0435\u0440\u0451\u0434\u043d\u043e; \u0440\u0430\u043d\u0435\u0435 \u0441\u043e\u0445\u0440\u0430\u043d\u0451\u043d\u043d\u044b\u0435 \u0441\u0442\u0440\u043e\u043a\u0438 \u0434\u0440\u0443\u0433\u0438\u0445 \u0441\u0442\u0440\u0430\u043d\u0438\u0446 \u043d\u0435 \u0438\u0437\u043c\u0435\u043d\u044f\u0442\u0441\u044f.</p>':''}
 <div class="journal-credit-table"><table><thead><tr><th>Игрок / матч</th><th>Участие</th><th>FP</th><th>Источник</th></tr></thead><tbody>${lines}</tbody></table></div>
 <p class="small">Для «Неизвестно» оставьте FP пустым. Для DNP подтвердите ноль и укажите источник. Отрицательные FP допустимы.</p>
 <div class="toolbar"><button class="button" data-action="journal-credit-save" ${count===0?'disabled':''}>Сохранить локально</button>
 <button class="button" data-action="journal-credit-export">Скачать ручную сверку</button>
 <button class="button" data-action="journal-credit-clear" ${record?'':'disabled'}>Удалить ручные данные</button></div>
 <p class="small">Даже при заполнении всех строк реальная полезность замены не доказана без проверки владения, цен, квот и списания FP на Sports.ru.</p></details>`;
}
function decisionJournalCreditAction(action){
 try{
  const api=window.NBADecisionJournal;
  const entry=creditReviewSelection().entry;
  if(!entry)return showMsg('Нет выбранного решения с поматчевым списком.');
  const req=api.differentialEvidence(entry);
  if(req.status!=='FROZEN_MODEL_REQUEST_NOT_OFFICIAL')
   return showMsg('Список начислений выбранного решения недоступен.');
  if(action==='export'){
   const record=api.creditFind(localStorage,entry);
   if(!record)return showMsg('Пока нет сохранённой ручной сверки.');
   if(!confirm('Скачать личную ручную сверку с идентификаторами игроков и введёнными начислениями? Не публикуйте файл в GitHub.'))return;
   download('nba-season-lab-private-credit-review.json',{
    schema_version:1,private_local_only:true,manual_not_source_verified:true,
    decision_captured_at_utc:entry.captured_at_utc,record,
    review:api.creditReview(entry,record,{nowMs:now()})});
   return;
  }
  if(action==='clear'){
   if(!confirm('Удалить ТОЛЬКО локальные ручные начисления выбранного решения? Исходный журнал прогнозов сохранится.'))return;
   api.creditDelete(localStorage,entry,true);UI.creditDirty=false;UI.creditPanelOpen=true;UI.journalPanelOpen=true;
   showMsg('Ручные начисления выбранного решения удалены. Журнал прогнозов не изменён.');view();return;
  }
  const page=UI.creditPage||0;
  const first=page*api.CREDIT_PAGE_SIZE;
  const shown=req.unique_sportsru_credit_requests.slice(first,first+api.CREDIT_PAGE_SIZE);
  if(shown.length===0)return showMsg('\u041d\u0435\u0442 \u0441\u0442\u0440\u043e\u043a \u0434\u043b\u044f \u0441\u043e\u0445\u0440\u0430\u043d\u0435\u043d\u0438\u044f.');
  const edited=shown.map((r,j)=>{
   const i=first+j;
   return {
   game_id:r.game_id,player_id:r.player_id,
   participation_status:document.querySelector(`[data-credit-status="${i}"]`)?.value||'unknown',
   sportsru_credited_fp:document.querySelector(`[data-credit-fp="${i}"]`)?.value||null,
   source_ref:document.querySelector(`[data-credit-source="${i}"]`)?.value||''
   };
  });
  const record=api.creditFind(localStorage,entry);
  const rows=api.creditMergePage(entry,record,page,edited);
  if(!confirm('Сохранить введённые FP только в этом браузере? Это ваши неподтверждённые свидетельства, не официальный зачёт и не реальная прибыль от замены.'))return;
  api.creditSave(localStorage,entry,rows,true);
  UI.creditDirty=false;UI.creditPanelOpen=true;UI.journalPanelOpen=true;
  showMsg('Ручная сверка выбранного решения сохранена локально. Результат остаётся условным.');view();
 }catch(error){showMsg('Ручная сверка: '+String(error.message||error));}
}
function decisionJournalAuditHtml(){
 try{
  const api=window.NBADecisionJournal;
  if(!api?.auditCoverage)return '';
  const audit=api.auditCoverage(api.read(localStorage),LIVE,
    {nowMs:now(),sourceVerified:publicFeedValidated});
  if(!audit.total)return '';
  const c=audit.counts;
  const names={keep:'KEEP',now:'NOW',later:'LATER',multi_slot:'Несколько замен',
    same_slot_chain:'Цепочка'};
  const codes={pending:'Период ещё идёт',nba_rows_only:'NBA-строки собраны, Sports.ru не проверен',
    partial_nba:'Не все NBA-строки подтверждены',source_unverified:'Нет проверенного NBA-среза',
    legacy:'Старый снимок без календаря',blocked:'Автосверка заблокирована'};
  // The sparse official FP checklist is a provenance request, not a score.
  const selectedFrozen=creditReviewSelection().entry;
  const sparse=selectedFrozen?api.differentialEvidence?.(selectedFrozen):null;
  const sparseText=sparse?.status==='FROZEN_MODEL_REQUEST_NOT_OFFICIAL'?
   `<p class="small">Для проверки выбранного решения с KEEP: ${sparse.selected_vs_keep_rows} начислений «игрок — матч»; для всех альтернатив: ${sparse.all_routes_unique_player_games} уникальных начислений. Сохранённый календарь и исполнение замен ещё не подтверждены.</p>`:
   `<p class="small">Список начислений пока нельзя составить без проверяемого календаря и последовательности владения.</p>`;
  const recent=audit.entries.slice(-5).reverse().map(e=>
    `<li><span>${esc(dateText(Date.parse(e.captured_at_utc)))} · ${e.horizon_days} дн. · ${esc(names[e.chosen_kind]||e.chosen_kind)}</span>`+
    `<span>${esc(codes[e.category]||'Проверить вручную')}</span></li>`).join('');
  return `<div class="journal-audit" role="group" aria-label="Статус сохранённых решений">
   <div class="journal-audit-stats"><span><b>${c.pending}</b> ещё идут</span>
   <span><b>${c.nba_rows_only+c.partial_nba}</b> NBA-покрытие</span>
   <span><b>${c.source_unverified+c.legacy+c.blocked}</b> без полной автосверки</span></div>
   <details><summary>Все решения · ${audit.total} · последние пять записей</summary>
    <ul>${recent}</ul>
    <p class="small">Пересекающихся по времени решений: ${audit.overlapping_decisions}; временных групп: ${audit.nonoverlap_time_groups}. Даже отдельные группы не доказывают статистическую независимость.</p>
   </details>
   ${sparseText}
   ${decisionJournalCreditHtml()}
   <div class="toolbar"><button class="button" data-action="journal-evidence-export" ${sparse?.status==='FROZEN_MODEL_REQUEST_NOT_OFFICIAL'?'':'disabled'}>Скачать список начислений для сверки</button></div>
   <p class="small">Доказанных побед и поражений по очкам Sports.ru: <b>нет данных</b>. NBA-покрытие — только предварительная диагностика, не выигрыш FP.</p>
  </div>`;
 }catch{return '<p class="small warntext">Локальный журнал не удалось проверить. Сохрани резервную копию до изменения записей.</p>';}
}
// Owner-triggered only: exports the sparse differential requests for all
// frozen decisions, not their full roster or any purported realized score.
function decisionJournalEvidenceExport(){
 try{
  const api=window.NBADecisionJournal;
  if(!api?.differentialEvidence)return showMsg('Модуль списка начислений недоступен.');
  const journal=api.read(localStorage);
  if(!journal.entries.length)return showMsg('Журнал решений пуст. Сначала зафиксируйте сравнение до матчей.');
  if(!confirm('Скачать приватный список пар «игрок — матч», отличающих сценарии от KEEP?\n'
    +'Там будут даты ваших решений, выбранные сценарии и ID игроков. '
    +'Это не настоящие FP Sports.ru и не доказательство выполнения замен. '
    +'Файл остаётся только на вашем устройстве.'))return;
  const entries=journal.entries.map((e,i)=>({index:i,
    captured_at_utc:e.captured_at_utc,evidence:api.differentialEvidence(e)}));
  download('nba-season-lab-private-sportsru-credits-needed.json',{
    schema_version:1,private_local_only:true,created_at_utc:new Date(now()).toISOString(),
    not_sportsru_attested:true,no_actual_fp_or_ownership_proven:true,
    origin:'owner_explicit_local_export_pr173',entries});
  showMsg('Скачан приватный список необходимых начислений Sports.ru. Не публикуйте его в открытом GitHub.');
 }catch(error){showMsg('Экспорт списка начислений: '+String(error.message||error));}
}
function decisionJournalCount(){
 try{return window.NBADecisionJournal?.read(localStorage)?.entries.length??0;}
 catch{return null;}
}

function frozenDecisionSlate(result){
 // Freeze the exact future games seen by the read-only optimizer. The real
 // Sports.ru credited outcomes/quotes/locks remain independently unverified.
 if(!CALENDAR||!calendarCoverage(result.start,result.horizonDays).ok)return null;
 const ids=new Set([...S.roster]);
 for(const m of S.draft||[]){ids.add(m.out);ids.add(m.in_);}
 for(const r of result.routes||[])for(const m of r.moves||[]){ids.add(m.out);ids.add(m.in_);}
 const playerTeams={};
 for(const id of ids){if(!P[id]?.team)return null;playerTeams[id]=P[id].team;}
 const clubs=new Set(Object.values(playerTeams));
 const games=normalizedGames().filter(g=>g.epoch>=result.start&&g.epoch<result.end&&
   g.status!=='final'&&(clubs.has(g.home)||clubs.has(g.away)))
   .map(g=>({id:g.id,epoch:g.epoch,home:g.home,away:g.away}));
 if(!games.length||games.length>330)return null;
 return {ownerClickedVerifiedCalendar:true,calendarUpdatedAtUtc:CALENDAR.updated_at_utc,
  playerTeams,existingDraft:(S.draft||[]).map(t=>({out:t.out,in_:t.in_,epoch:t.epoch,sell:t.sell,buy:t.buy})),
  games};
}
// One explicit opt-in capture path for Today and Transfers. No autosave, no
// Firestore write, and no retrospective reissue of already-started forecasts.
function freezeDecisionSnapshot(source,index){
 const isToday=source==='today';
 if(!isToday&&UI.multiDays===0)return showMsg('Для записи в журнал выберите фиксированный период 7/14/21/28 дней.');
 const days=isToday?7:UI.multiDays;
 const sourceResult=isToday?UI.todayResult:UI.multiResult;
 const calculatedAt=isToday?UI.todayCalculatedAt:UI.multiCalculatedAt;
 const readiness=advicePreflight(days,sourceResult?.start??now());
 if(!readiness.ready)return showMsg('Недостаточно подтверждённых данных для записи сравнения: '+readiness.reasons.slice(0,2).join(' '));
 const result=freshDecision(sourceResult,calculatedAt,days);
 if(!result)return showMsg('Сравнение уже устарело или изменились исходные данные. Пересчитайте перед записью.');
 if(!window.NBADecisionJournal)return showMsg('Локальный журнал решений не загрузился.');
 if(!Number.isInteger(index)||!result.routes?.[index])
   return showMsg('Выберите действительный вариант KEEP / NOW / LATER.');
 if(!explainMulti(result.routes[index],result).ready)
   return showMsg('Подробные FP не прошли сверку с планом. Запись заблокирована; пересчитайте.');
 const slate=frozenDecisionSlate(result);
 if(!slate)return showMsg('Не удалось сохранить точный календарь расчёта. Обновите расписание перед фиксацией.');
 if(!confirm('Сохранить выбранное решение и все сравниваемые варианты ТОЛЬКО В ЭТОМ БРАУЗЕРЕ?\n\n'
   +'\u0417\u0430\u043f\u0438\u0448\u0443\u0442\u0441\u044f \u0442\u0435\u043a\u0443\u0449\u0438\u0439 \u0441\u043e\u0441\u0442\u0430\u0432, \u043b\u043e\u043a\u0430\u043b\u044c\u043d\u044b\u0439 \u0447\u0435\u0440\u043d\u043e\u0432\u0438\u043a, \u043a\u0430\u043b\u0435\u043d\u0434\u0430\u0440\u044c \u0438 \u043a\u043b\u0443\u0431\u044b \u0438\u0433\u0440\u043e\u043a\u043e\u0432 \u043d\u0430 \u043c\u043e\u043c\u0435\u043d\u0442 \u0432\u044b\u0431\u043e\u0440\u0430, '
   +'\u0441\u0446\u0435\u043d\u0430\u0440\u043d\u044b\u0435 \u0446\u0435\u043d\u044b, \u043f\u0440\u043e\u0433\u043d\u043e\u0437 FP \u0438 \u0432\u0440\u0435\u043c\u044f \u0432\u0430\u0448\u0435\u0433\u043e \u043d\u0430\u0436\u0430\u0442\u0438\u044f. '
   +'Это запись намерения, не доказательство покупки, не официальный FP Sports.ru. '
   +'Ничего не отправляется в Firebase/GitHub.'))return;
 try{
   const receipt=window.NBADecisionJournal.take(localStorage,{
     userConfirmedNow:true,plan:result,chosenIndex:index,
     roster:S.roster,cash:S.cash,liveUpdatedAtUtc:LIVE?.updated_at_utc||null,slate,
     forecastProvenance:{modelMode:S.modelMode||'current',riskMode:S.riskMode||'baseline',feed:MODEL_FORECASTS}
   });
   showMsg('Решение зафиксировано только в этом браузере: '+dateText(Date.parse(receipt.captured_at_utc))+
    ' МСК. Позже скачайте приватный пакет для проверки после матчей.');
   view();
 }catch(error){showMsg('Журнал: '+String(error.message||error));}
}
function freezeMultiDecision(index){return freezeDecisionSnapshot('planner',index);}
function freezeTodayDecision(choice){
 const result=freshDecision(UI.todayResult,UI.todayCalculatedAt,7);
 if(!result)return showMsg('На странице «Сегодня» нет актуального полного сравнения. Обновите источники или рассчитайте варианты.');
 const index=choice==='keep'?result.routes.findIndex(r=>r.kind==='keep'):choice==='best'?0:-1;
 return freezeDecisionSnapshot('today',index);
}
function decisionJournalExport(){
 try{
   if(!window.NBADecisionJournal)return showMsg('Журнал не загрузился.');
   download('nba-season-lab-private-decision-journal.json',
    window.NBADecisionJournal.exportData(localStorage));
   showMsg('Скачана локальная копия решений; файл содержит ваш состав и прогнозы.');
 }catch(error){showMsg('Экспорт журнала: '+String(error.message||error));}
}
function decisionJournalClear(){
 if(!window.NBADecisionJournal)return showMsg('Журнал не загрузился.');
 if(!confirm('Удалить локальный журнал решений в этом браузере?\n'
     +'Это не затронет состав, кассу, трансферы и Firebase.'))return;
 try{window.NBADecisionJournal.clear(localStorage,true);view();
     showMsg('Локальный журнал решений очищен.');}
 catch(error){showMsg('Очистка журнала: '+String(error.message||error));}
}
function explainMulti(route,result){
 if(!window.NBADecisionBreakdown)return {ready:false,code:'MODULE_NOT_LOADED'};
 return window.NBADecisionBreakdown.build({
  baseRoster:S.roster,existingDraft:S.draft,route,
  start:result.start,end:result.end,baselineFP:result.baseline,
  opportunityPenalty:result.opportunityPenalty,
  games:normalizedGames(),players:P,scorePlayer:scenarioScorePlayer,
  project:(moves,start,end)=>rangeMean(S.roster,moves,start,end)
 });
}
function decisionImpactV629(ex,route,tick=now()){
 // Presentation consumes the verified breakdown contract, not a truthy ready flag.
 if(!ex?.ready||!Array.isArray(route?.moves)||!route.moves.length||
    !Array.isArray(ex.playersIn)||!Array.isArray(ex.playersOut)||!Array.isArray(ex.changedGames)||
    ![ex.expectedIncomingFP,ex.foregoneOutgoingFP,ex.gainFP,route.gain].every(Number.isFinite)||
    !ex.playersIn.every(p=>Number.isInteger(p?.intoGames)&&p.intoGames>=0)||
    !ex.playersOut.every(p=>Number.isInteger(p?.outGames)&&p.outGames>=0))return '';
 const close=(a,b)=>Math.abs(a-b)<=1e-6+1e-8*Math.max(Math.abs(a),Math.abs(b));
 if(!close(ex.gainFP,route.gain)||!close(ex.expectedIncomingFP-ex.foregoneOutgoingFP,ex.gainFP))return '';
 const added=ex.playersIn.reduce((n,p)=>n+p.intoGames,0),lost=ex.playersOut.reduce((n,p)=>n+p.outGames,0);
 const fmt=v=>Number.isFinite(v)?(v>=0?'+':'')+round(v,1)+' FP':'н/д';
 const first=ex.changedGames.filter(g=>Number.isFinite(g?.epoch)&&g.epoch-1800000>tick&&
   Array.isArray(g.details)&&g.details.some(d=>d?.sign===1)).sort((a,b)=>a.epoch-b.epoch)[0];
 const same=route.samePairNow;
 const comparable=route.kind==='later'&&route.moves.length===1&&same?.status==='comparable_scenario'&&
   same.identicalPair===true&&same.futurePricesAssumedUnchanged===true&&Number.isFinite(same.gainNowFP);
 return `<div class="decision-impact-v629"><div class="short-window-numbers"><span>Приобретаем <b>${added} игр · ${fmt(ex.expectedIncomingFP)}</b></span><span>Теряем <b>${lost} игр · ${fmt(-ex.foregoneOutgoingFP)}</b></span><span>Разница <b>${fmt(ex.gainFP)}</b></span></div>
 ${first?`<p class="small">Блокировка первого добавленного матча: <b>${dateText(first.epoch-1800000)} МСК</b> (T−30). Это верхняя граница для этого матча, не гарантированный дедлайн замены или цепочки. Сверь блокировки обеих сторон на Sports.ru.</p>`:''}
 ${comparable?`<div class="same-pair-v629"><span>KEEP <b>0 FP</b></span><span>NOW <b>${fmt(same.gainNowFP)}</b></span><span>LATER <b>${fmt(route.gain)}</b></span></div><p class="small">Одна пара, тот же горизонт, FP относительно KEEP до резерва. Будущие цены условно неизменны.</p>`:''}
 ${same?.status==='not_comparable'?`<p class="small">NOW не сопоставим: ${esc(same.reason||'нет проверенного сравнения')}.</p>`:''}
 </div>`;
}
function explainMultiHtml(ex){
 if(!ex?.ready)return '<div class="info warning" role="status">'+
  '\u0420\u0430\u0437\u0431\u0438\u0432\u043a\u0430 FP \u043d\u0435 \u0441\u043e\u0448\u043b\u0430\u0441\u044c \u0441 \u0440\u0430\u0441\u0447\u0451\u0442\u043e\u043c. '+
  '\u0427\u0438\u0441\u043b\u0430 \u0438 \u0434\u0435\u0439\u0441\u0442\u0432\u0438\u044f \u043f\u043e \u044d\u0442\u043e\u043c\u0443 \u0432\u0430\u0440\u0438\u0430\u043d\u0442\u0443 \u0437\u0430\u0431\u043b\u043e\u043a\u0438\u0440\u043e\u0432\u0430\u043d\u044b. '+esc(ex?.code||'UNKNOWN')+'</div>';
 const signed=v=>(v>=0?'+':'')+round(v,1);
 const fmtPlayer=(x,incoming)=>`<div class="decision-fp-row"><span>${esc(P[x.id]?.name||x.id)} <small>${incoming?x.intoGames:x.outGames} \u0438\u0433\u0440</small></span><b>${incoming?'+':'\u2212'}${round(incoming?x.intoFP:x.outFP,1)} FP</b></div>`;
 const inRows=ex.playersIn.map(x=>fmtPlayer(x,true)).join('');
 const outRows=ex.playersOut.map(x=>fmtPlayer(x,false)).join('');
 const games=ex.changedGames.slice(0,8).map(g=>`<div class="decision-fp-row"><span>${dateText(g.epoch)} \u041c\u0421\u041a \u00b7 ${esc(g.away)} @ ${esc(g.home)}</span><b>${signed(g.deltaFP)} FP</b></div>`).join('');
 return `<details class="decision-breakdown"><summary>\u041e\u0442\u043a\u0443\u0434\u0430 \u0431\u0435\u0440\u0443\u0442\u0441\u044f FP: ${signed(ex.gainFP)} \u043f\u043e \u043c\u0430\u0442\u0447\u0430\u043c</summary>
  <div class="decision-fp-total"><span>\u041f\u043b\u044e\u0441 \u043e\u0442 \u043d\u043e\u0432\u044b\u0445 \u0438\u0433\u0440\u043e\u043a\u043e\u0432 <b>+${round(ex.expectedIncomingFP,1)} FP</b></span><span>\u041c\u0438\u043d\u0443\u0441 \u043e\u0442 \u043f\u0440\u043e\u0434\u0430\u043d\u043d\u044b\u0445 <b>\u2212${round(ex.foregoneOutgoingFP,1)} FP</b></span><strong>\u0418\u0442\u043e\u0433 ${signed(ex.gainFP)} FP</strong></div>
  <div class="decision-fp-columns"><div><b>\u041f\u0440\u0438\u043e\u0431\u0440\u0435\u0442\u0451\u043d\u043d\u044b\u0435</b>${inRows||'<p class="small">\u041d\u0435\u0442</p>'}</div><div><b>\u0412\u044b\u0431\u044b\u0432\u0448\u0438\u0435</b>${outRows||'<p class="small">\u041d\u0435\u0442</p>'}</div></div>
  <div class="decision-fp-games"><b>\u0411\u043b\u0438\u0436\u0430\u0439\u0448\u0438\u0435 \u043c\u0430\u0442\u0447\u0438, \u0433\u0434\u0435 \u0435\u0441\u0442\u044c \u0440\u0430\u0437\u043d\u0438\u0446\u0430 (${ex.gamesChanged})</b>${games||'<p class="small">\u041d\u0435\u0442 \u0440\u0430\u0437\u043d\u0438\u0446\u044b</p>'}${ex.gamesChanged>8?`<p class="small">\u041f\u0435\u0440\u0432\u044b\u0435 8 \u0438\u0437 ${ex.gamesChanged}. \u0412\u0441\u0435 \u043c\u0430\u0442\u0447\u0438 \u0443\u0447\u0442\u0435\u043d\u044b \u0432 \u0438\u0442\u043e\u0433\u0435.</p>`:''}</div>
  <p class="small">\u042d\u0442\u043e \u043e\u0431\u044a\u044f\u0441\u043d\u0435\u043d\u0438\u0435 \u043c\u043e\u0434\u0435\u043b\u044c\u043d\u043e\u0439 \u0440\u0430\u0437\u043d\u0438\u0446\u044b, \u043d\u0435 \u0437\u0430\u0447\u0438\u0441\u043b\u0435\u043d\u043d\u044b\u0435 Sports.ru \u043e\u0447\u043a\u0438. \u0420\u0435\u0437\u0435\u0440\u0432 FP \u0437\u0430 \u0445\u043e\u0434 \u0432 \u0440\u0430\u0437\u0431\u0438\u0432\u043a\u0443 \u043d\u0435 \u0432\u0445\u043e\u0434\u0438\u0442.</p></details>`;
}

/* A separate read-only search envelope for the certified NBA Cup gap.
 * The immutable optimizer still accepts standard horizons. In the safe mode
 * all scoring and admissible NEW steps are clipped at the explicitly shown
 * verified cutoff; never send these envelope results to the normal journal.
 * In assigned mode totals are subtotals, never bounds or a claimed optimum.
 */
function cupPreviewSpecV629(start,days,mode,coverageFn=calendarCoverage){
 const DAY=86400000;
 if(!Number.isFinite(start)||![7,14,21,28].includes(days)||!['safe','assigned'].includes(mode))return null;
 const coverage=coverageFn(start,days);
 if(coverage.ok||coverage.knownFixturesUsable!==true||!Array.isArray(coverage.unresolvedTeams)||
    !Number.isFinite(coverage.gapStart)||!Number.isFinite(coverage.gapEnd)||
    coverage.gapStart>=coverage.gapEnd)return null;
 const nominalEnd=start+days*DAY,end=mode==='safe'?Math.min(nominalEnd,coverage.gapStart):nominalEnd;
 if(end<=start)return null;
 if(mode==='safe'&&!coverageFn(start,(end-start)/DAY).ok)return null;
 return {start,end,nominalEnd,mode,days,gapStart:coverage.gapStart,gapEnd:coverage.gapEnd,unresolvedTeams:coverage.unresolvedTeams};
}
function cupPreviewMoveAllowedV629(move,spec,players){
 if(!move||!Number.isFinite(move.epoch)||move.epoch<spec.start||move.epoch>=spec.end||
    !players[move.out]||!players[move.in_])return false;
 const affected=[move.out,move.in_].some(id=>spec.unresolvedTeams.includes(players[id].team));
 // Unknown tip-off might put either player in a lock. Avoid the entire
 // possible interval plus the existing conservative postgame warning window.
 return !affected||move.epoch<spec.gapStart-1800000||move.epoch>=spec.gapEnd+12*3600000;
}
function cupPreviewDeltaCoveredV629(moves,spec,players){
 if(spec.mode==='safe')return true;
 return moves.every(m=>m.epoch>=spec.gapEnd||
  [m.out,m.in_].every(id=>players[id]&&!spec.unresolvedTeams.includes(players[id].team)));
}
function cupPreviewSearchV629(o){
 const {spec,engine,roster,players,candidates,draft,tick,priceOf,validateDraft,scorePlayer,project,available,focusIds,maxMoves,penalty}=o;
 if(!spec||!engine||!Array.isArray(draft))return null;
 const clip=(a,b)=>[Math.max(spec.start,a),Math.min(spec.end,b)];
 const score=(id,a,b)=>{
  const [x,y]=clip(a,b);
  if(a>=spec.end||!players[id])return NaN;
  if(spec.unresolvedTeams.includes(players[id].team)&&a>=spec.gapStart-1800000&&a<spec.gapEnd+12*3600000)return NaN;
  return y<=x?0:scorePlayer(id,x,y);
 };
 const sum=(moves,a,b)=>{const [x,y]=clip(a,b);return y<=x?0:project(moves,x,y,spec.mode==='assigned');};
 const check=moves=>{
  const valid=moves.slice(draft.length).every(m=>cupPreviewMoveAllowedV629(m,spec,players));
  return valid?validateDraft(moves):{valid:false};
 };
 const result=engine.plan({roster,players,candidates,existingDraft:draft,nowEpoch:tick,whenEpoch:spec.start,
  horizonDays:spec.days,opportunityPenalty:penalty,maxMoves,priceOf,validateDraft:check,
  coverage:(a,d)=>({ok:a===spec.start&&d===spec.days,reason:'Explicit read-only Cup preview envelope'}),
  scorePlayer:score,project:sum,isCandidateAvailable:available,focusIds});
 if(!result?.ready)return result;
 // Return only preview fields, not a normal optimizer or journal result.
 return {ready:true,baseline:result.baseline,tested:result.tested,eligible:result.eligible,
  routes:result.routes.map(r=>({kind:r.kind,moves:r.moves,gain:r.gain,net:r.net,cash:r.cash,
   deltaCovered:cupPreviewDeltaCoveredV629(r.moves,spec,players)}))};
}
/* Presentation only: use exactly the existing route values and ranking.
 * KEEP is the common baseline, not a competing card at the end of the list.
 * Assigned-only numbers are explicitly not a full-period total or bound.
 */
function renderCupPreviewResultV629(p,players,{dateText,round,esc,modelFresh}){
 const exact=p.spec.mode==='safe',res=p.result;
 const num=n=>Number.isFinite(n)?round(n,1):'н/д';
 const fmt=n=>Number.isFinite(n)?(n>0?'+':'')+num(n)+' FP':'н/д';
 const kinds={now:'Заменить сейчас',later:'Заменить позже',same_slot_chain:'Цепочка замен',multi_slot:'Несколько слотов'};
 const routes=res.routes.filter(r=>r.kind!=='keep');
 const routeHtml=routes.map(r=>{
  const n=r.moves.length,per=n&&Number.isFinite(r.gain)?fmt(r.gain/n):'н/д';
  return '<article class="cup-route-card" data-cup-route="'+esc(r.kind)+'"><div class="cup-route-head"><span>'+esc(kinds[r.kind]||'Сценарий')+'</span><strong>'+fmt(r.gain)+'</strong></div>'+
   '<div class="cup-route-steps">'+r.moves.map((m,i)=>'<div class="cup-route-step"><span>'+ (i+1)+'. '+esc(players[m.out]?.name||m.out)+' → <b>'+esc(players[m.in_]?.name||m.in_)+'</b></span><small>'+esc(dateText(m.epoch))+' МСК</small></div>').join('')+'</div>'+
   '<div class="cup-route-metrics"><span>После резерва <b>'+fmt(r.net)+'</b></span><span>FP/замена <b>'+per+'</b></span><span>Бюджет <b>'+ (Number.isFinite(r.cash)?round(r.cash):'н/д')+'</b></span></div>'+
   (!exact&&!r.deltaCovered?'<p class="cup-route-coverage">Прирост может измениться: неполный календарь.</p>':'')+'</article>';
 }).join('');
 return '<div class="cup-preview-results" data-cup-preview-result="'+esc(p.spec.mode)+'"><div class="cup-result-title"><b>'+(exact?'Полный календарь окна':'Назначенные матчи')+'</b><span>'+esc(dateText(p.spec.start))+' — '+esc(dateText(p.spec.end))+' МСК · конец не включён</span></div>'+
  (!exact?'<div class="cup-result-caveat">Только назначенные матчи: не итог периода и не нижняя граница.</div>':'')+
  '<div class="cup-keep" data-cup-route="keep"><div><b>Оставить состав</b></div><strong>'+num(res.baseline)+' FP</strong></div>'+
  (routes.length?'<div class="cup-routes-label">Прирост к текущему составу</div><div class="cup-route-grid">'+routeHtml+'</div>':'<p class="small">Нет сопоставимых замен.</p>')+
  '<details class="cup-preview-method"><summary>Методика · '+(Number.isFinite(res.tested)?res.tested:'н/д')+' вариантов</summary><p class="small">'+(modelFresh?'Есть матчевые прогнозы; возможны резервные оценки.':'Свежего матчевого прогноза нет. Резервные оценки не прошли проверку точности.')+'</p><p class="small">Резерв FP — условная цена замены, не штраф Sports.ru. Поиск ограничен. Сверьте цены и блокировки на Sports.ru. Состав, черновик и журнал не меняются.</p></details>'+
  '<p class="cup-preview-note">'+(modelFresh?'Матчевые и резервные оценки':'Резервные оценки · точность не подтверждена')+' · ограниченный поиск</p></div>';
}
function cupPreviewPanelV629(when,readiness){
 const usable=readiness.rosterReady&&readiness.cashReady&&readiness.feedReady&&readiness.startReady;
 const safe=usable?cupPreviewSpecV629(when,UI.multiDays,'safe'):null;
 const assigned=usable?cupPreviewSpecV629(when,UI.multiDays,'assigned'):null;
 if(!assigned)return '';
 const p=UI.cupPreview, fresh=p&&p.signature===chainSignature()&&p.days===UI.multiDays&&
  p.focus===UI.multiFocus&&p.maxMoves===UI.multiMoves&&p.penalty===UI.multiPenalty&&
  Number.isFinite(p.at)&&now()-p.at>=0&&now()-p.at<=30*60000&&p.spec.start>=now()-60000&&
  p.spec.start===when;
 let html='';
 if(fresh&&p.result?.ready)html=renderCupPreviewResultV629(p,P,{dateText,round,esc,modelFresh:researchRequested()&&!!window.NBAForecastRuntime?.freshness(FORECAST_STORE,now())?.ok});
 else if(fresh&&p.result&&!p.result.ready)html='<div class="info warning">'+esc(p.result.reason||'Нет сопоставимого прогноза')+'</div>';
 const active=fresh&&p.result?.ready?p.spec.mode:null;
 return '<section class="cup-preview-panel" data-cup-preview-panel><h3>NBA Cup</h3>'+
  '<p class="small">Неназначенные игры: '+assigned.unresolvedTeams.length+' клубов.</p><div class="cup-preview-controls">'+
  (safe?'<button class="'+(active==='assigned'?'button':'primary')+'" data-action="cup-preview-safe" aria-pressed="'+(active==='safe')+'">Известное окно <span>до '+dateText(safe.end)+' МСК</span></button>':'')+
  '<button class="'+(active==='assigned'?'primary':'button')+'" data-action="cup-preview-assigned" aria-pressed="'+(active==='assigned')+'">'+UI.multiDays+' дн. <span>по назначенным играм</span></button></div>'+html+'</section>';
}
function calculateCupPreviewV629(mode){
 const raw=document.getElementById('multi-when')?.value;
 const tick=now(),start=raw?moscowEpoch(raw):Number.isFinite(UI.plannerWhen)?UI.plannerWhen:tick+20*60000;
 const readiness=advicePreflight(UI.multiDays,start),spec=cupPreviewSpecV629(start,UI.multiDays,mode);
 if(!spec||!readiness.rosterReady||!readiness.cashReady||!readiness.feedReady||!readiness.startReady)return showMsg('Для предпросмотра нет подтверждённого календаря, состава или свежих данных.');
 UI.plannerWhen=start;
 const focus=UI.multiFocus==='all'?[]:planResult(S.draft).roster.filter(id=>P[id]?.pos===UI.multiFocus);
 const result=cupPreviewSearchV629({spec,engine:window.NBAMultiPlanner,roster:S.roster,players:P,candidates:BASE.players,
  draft:S.draft,tick,priceOf:prices,validateDraft:planResult,scorePlayer:scenarioScorePlayer,
  project:(moves,a,b,preview)=>rangeMean(S.roster,moves,a,b,preview),available:id=>S.medical[id]!=='out',
  focusIds:focus,maxMoves:UI.multiMoves,penalty:UI.multiPenalty});
 UI.cupPreview={spec,result,at:tick,signature:chainSignature(),days:UI.multiDays,focus:UI.multiFocus,maxMoves:UI.multiMoves,penalty:UI.multiPenalty};
 view();
}

// Adaptive planning cannot bypass the normal source/price/roster guards.
function adaptiveHorizonV629(start){
 const lib=window.NBAMultiPlanner;
 if(!lib?.selectHorizon)return null;
 const check=planResult(S.draft);
 if(!check.valid||!quotaSnapshotForStateV629(now()).known||
    S.draft.some(m=>!Number.isFinite(m.epoch)||m.epoch>start))return null;
 return lib.selectHorizon(start,calendarCoverage,(a,b)=>rangeMean(S.roster,S.draft,a,b));
}
function multiReadinessV629(start){
 if(UI.multiDays!==0)return {readiness:advicePreflight(UI.multiDays,start),days:UI.multiDays,horizon:null};
 const preliminary=advicePreflight(0,start);
 if(!preliminary.ready)return {readiness:preliminary,days:null,horizon:null};
 const horizon=adaptiveHorizonV629(start);
 if(!horizon?.weeks)return {readiness:{...preliminary,ready:false,reasons:[...preliminary.reasons,
   horizon?'Нет полного прогноза KEEP до ближайшей границы недели.':'Проверьте черновик и фактический остаток замен.']},days:null,horizon};
 return {readiness:advicePreflight(horizon.days,start),days:horizon.days,horizon};
}
function currentMultiV629(){
 const r=UI.multiResult;
 if(!r||!!r.adaptive!==(UI.multiDays===0)||!advicePreflight(r.horizonDays,r.start).ready)return null;
 if(UI.multiDays===0){
  if(!r.adaptive||!quotaSnapshotForStateV629(now()).known||r.end<=now()||
     !Number.isFinite(rangeMean(S.roster,S.draft,r.start,r.end)))return null;
 }else if(r.horizonDays!==UI.multiDays)return null;
 return window.NBATodayBrief?.freshScenario({result:r,calculatedAt:UI.multiCalculatedAt,nowMs:now(),signature:chainSignature(),horizonDays:r.horizonDays,preflightReady:true})||null;
}
function multiHorizonLabelV629(r){
 return r.adaptive?'до '+dateText(r.end)+' МСК · '+r.weeksCount+' игр. нед.':r.horizonDays+' дней';
}
function multiPanel(){
 if(!window.NBAMultiPlanner||S.roster.length!==10)return '';
 const when=Number.isFinite(UI.plannerWhen)?UI.plannerWhen:now()+20*60000;
 const selection=multiReadinessV629(when),readiness=selection.readiness;
 const cupPreviewReady=UI.multiDays!==0&&!!(readiness.rosterReady&&readiness.cashReady&&readiness.feedReady&&readiness.startReady&&cupPreviewSpecV629(when,UI.multiDays,'assigned'));
 const result=readiness.ready?(UI.multiResult?.ready===false&&UI.multiResult.signature===chainSignature()?UI.multiResult:currentMultiV629()):null;
 const explanations=result?.ready?result.routes.map(route=>explainMulti(route,result)):[];
 const choices=['all',...POS].map(p=>`<option value="${p}" ${UI.multiFocus===p?'selected':''}>${p==='all'?'Вся десятка':p+' · '+POSRU[p]}</option>`).join('');
 const gain=n=>`<strong class="${n>=0?'delta-plus':'delta-minus'}">${n>=0?'+':''}${round(n,1)} FP</strong>`;
 const types={keep:'KEEP · не менять',multi_slot:'Несколько слотов',same_slot_chain:'Цепочка замен',later:'Отложить замену',now:'Заменить сейчас'};
 let detail='';
 if(result&&!result.ready)detail=`<div class="info warning" role="status">${esc(result.reason)}</div>`;
 else if(result?.ready){
  detail=`<div class="multi-results" role="status"><p class="small">Прогноз KEEP всей команды: ${round(result.baseline,1)} FP · ${multiHorizonLabelV629(result)}. Проверено ${result.tested} промежуточных вариантов, полную проверку прошли ${result.eligible}. Это ограниченный поиск, не доказанный оптимум.</p>
   ${result.routes.map((route,i)=>`<div class="multi-route"><div class="horizontal" style="justify-content:space-between"><b>${esc(types[route.kind]||route.kind)}</b>${explanations[i]?.ready?gain(route.gain):'<strong>н/д</strong>'}</div>
    <div class="small">С резервом ${result.opportunityPenalty} FP за ход: ${explanations[i]?.ready?gain(route.net):'н/д'} · новых ходов ${route.moves.length} · касса ${round(route.cash)}</div>
    ${route.moves.length?route.moves.map((m,j)=>`<div class="multi-step"><span>${j+1}.</span> ${esc(P[m.out]?.name||m.out)} → <b>${esc(P[m.in_]?.name||m.in_)}</b><span class="small">${dateText(m.epoch)} МСК · ${round(m.sell)} → ${round(m.buy)}</span></div>`).join(''):'<p class="small">Состав сохраняется, новые ходы не расходуются.</p>'}
    ${route.samePairNow?.status==='comparable_scenario'
       ? `<p class="small">Та же пара при замене сейчас: ${gain(route.samePairNow.gainNowFP)}. Разница ожидания против немедленной замены: ${gain(route.samePairNow.waitMinusNowFP)}. Одинаковые предположительные цены; реальная выгода не подтверждена.</p>`
       : route.samePairNow?.status==='not_comparable'
         ? `<p class="small warntext">Не сравниваем с NOW: ${esc(route.samePairNow.reason)}.</p>`
         : ''}
    <div class="chain-weeks">${route.weeks.map(w=>`<span class="chain-week">${dateText(w.startEpoch)}–${dateText(w.endEpoch)} МСК · ${w.gain==null?'н/д':(w.gain>=0?'+':'')+round(w.gain,1)} FP · оценка использованных (Пн 15): ${w.used==null?'н/д':w.used}/3 · сверить Sports.ru</span>`).join('')}</div>
    ${route.warnings?.length?`<p class="small warntext">Проверить перед покупкой: ${esc(route.warnings.slice(0,2).join(' · '))}</p>`:''}
    ${multiEvidenceHtml(route)}
    ${route.moves.length?explainMultiHtml(explanations[i]):''}
    <button class="button" data-journal-freeze="${i}" ${explanations[i]?.ready&&!result.adaptive?'':'disabled'}>Сохранить в журнал</button>
    ${route.moves.length?`<button class="button" data-multi-apply="${i}" ${explanations[i]?.ready?'':'disabled'}>В черновик (${route.moves.length})</button>`:''}</div>`).join('')}
   <p class="small">Результаты планов — сценарные FP, а не фактически измеренная выгода. Будущие цены и разблокировки неизвестны; при необходимости проверьте официальный статус NBA. Сигналы Telegram не повышают вероятность участия автоматически.</p></div>`;
 }
 const best=result?.ready?result.routes?.[0]:null;
 const bestMarket=best?.moves?.length?ownerMarketReadiness(best):null;
 const fresh=UI.multiCalculatedAt!=null&&now()-UI.multiCalculatedAt<=30*60000;
 const bestExplanation=best?explanations[result.routes.indexOf(best)]:null;
 const bestAllowed=fresh&&bestExplanation?.ready;
 const fragileIncoming=best?.moves?.map(m=>P[m.in_]).filter(Boolean).find(p=>lastSeasonHistoryCaution(p));
 const bestReasons=best?[
  best.kind==='keep'
    ?'В ограниченном поиске не найден сценарий с более высоким модельным результатом после условного резерва за ход.'
    :'Для выбранного горизонта рассчитан прирост относительно сохранения состава; это не фактически полученные очки.',
  best.kind==='later'?'Ожидание сравнивается с немедленной покупкой при предположении неизменных цен.'
    :fragileIncoming?'У '+fragileIncoming.name+' мало матчей в прошлом сезоне; прогноз и вероятность участия особенно ненадёжны.':'Учитываются количество матчей и модельные ожидания участия, но сложность соперников не подтверждена.',
  'Реальные цены, остаток замен и разблокировки обязательно проверь на Sports.ru.'
 ]:[];
 const decisionSummary=best?`<div class="planner-outcome" role="status">
   <div class="planner-outcome-main"><div><span class="small">Лучший найденный вариант · ${multiHorizonLabelV629(result)}</span>
   <h3>${best.kind==='keep'?'Пока оставить состав':best.kind==='later'?'Заменить позже':best.kind==='now'?'Заменить сейчас':'Цепочка замен'}</h3></div>
   <div class="planner-outcome-value">${bestExplanation?.ready?gain(best.net):'н/д'}<span>с учётом условного резерва за ходы</span></div></div>
   ${best.moves.length?best.moves.map((m,i)=>`<div class="planner-best-step"><b>${i+1}.</b> ${esc(P[m.out]?.name||m.out)} → <b>${esc(P[m.in_]?.name||m.in_)}</b> · ${dateText(m.epoch)} МСК</div>`).join(''):''}
   <ol class="planner-best-reasons">${bestReasons.map((s,i)=>`<li><span>${i+1}</span>${esc(s)}</li>`).join('')}</ol>
   ${bestMarket?`<div class="info ${bestMarket.ready?'':'warning'}" role="status"><b>${bestMarket.ready?'Цены и лимит сверены вручную недавно':'Для реального хода нужна сверка Sports.ru'}</b><p class="small">${esc(bestMarket.ready?'Пары цен, касса и оставшиеся ходы совпадают с ручной отметкой за последний час. Это не независимое подтверждение котировок или права на трансфер.':bestMarket.reasons.slice(0,2).join(' '))}</p>${bestMarket.ready?'':`<button class="button" data-action="market-review-best">Проверить цены первой пары</button>`}</div>`:''}
   <p class="small">Это ограниченный сценарный поиск, не доказанная выгода или гарантия оптимума.</p>
   ${best.moves.length?decisionImpactV629(bestExplanation,best)+explainMultiHtml(bestExplanation):''}
   ${!fresh?'<div class="info warning">Расчёт старше 30 минут; обновите варианты перед реальной заменой.</div>':''}
   <div class="toolbar"><button class="button" data-journal-freeze="${result.routes.indexOf(best)}" ${bestAllowed&&!result.adaptive?'':'disabled'}>Сохранить в журнал</button>
   ${best.moves.length?`<button class="primary" data-multi-apply="${result.routes.indexOf(best)}" ${bestAllowed?'':'disabled'}>В черновик</button>`:''}</div>
   </div>`:'';
 return `<div class="card multi-panel" id="multi-panel"><div class="titledetail"><h2>План замен</h2></div>
  ${!readiness.ready?`<div class="info warning" role="status">${cupPreviewReady?'<b>Неполный календарь NBA Cup.</b> Полный расчёт недоступен.':'<b>Рекомендации пока недоступны.</b> '+esc(readiness.reasons.slice(0,2).join(' '))} ${!calendarCoverage(when,UI.multiDays).ok?shortWindowButtonV629():''}</div>`:''}
  <div class="formgrid"><label>Период<select id="multi-days"><option value="0" ${UI.multiDays===0?'selected':''}>Авто · до 3 игровых недель</option>${[7,14,21,28].map(v=>`<option value="${v}" ${UI.multiDays===v?'selected':''}>${v} дней</option>`).join('')}</select></label>
  ${cupPreviewReady?'':`<div class="toolbar"><button class="primary" data-action="calculate-multi" ${readiness.ready?'':'disabled'}>Сравнить варианты</button></div>`}</div>
  <div class="planner-reveal"><button type="button" class="ghost" data-action="multi-options-toggle" aria-expanded="${UI.multiOptions}">${UI.multiOptions?'Скрыть настройки':'Настройки'}</button></div>
  ${UI.multiOptions?`<div class="formgrid"><label>Какие слоты учитывать<select id="multi-focus">${choices}</select></label>
   <label>Максимум новых замен<select id="multi-moves">${[1,2,3,4].map(v=>`<option value="${v}" ${UI.multiMoves===v?'selected':''}>${v}</option>`).join('')}</select></label>
   <label>Условный резерв за каждый ход<select id="multi-penalty">${[0,4,8].map(v=>`<option value="${v}" ${UI.multiPenalty===v?'selected':''}>${v} FP</option>`).join('')}</select></label>
   <label>Начать анализ (МСК)<input id="multi-when" type="datetime-local" value="${moscowInput(Number.isFinite(UI.plannerWhen)?UI.plannerWhen:now()+20*60000)}"></label></div>`:''}
  ${UI.multiDays===0?(selection.horizon?.weeks?'<p class="small">Доступный горизонт до '+dateText(selection.horizon.end)+' МСК · '+selection.horizon.weeks+' из 3 игровых недель. Недостающие FP не заменяются нулями. '+(selection.horizon.rejected.length?'Горизонт сокращён: '+esc(selection.horizon.rejected[0].reason)+'. ':'')+'Запись в журнал для этого режима пока недоступна.</p>':''):cupPreviewPanelV629(when,readiness)}${decisionSummary}${detail?`<details class="planner-explain"><summary>Все варианты и подробные проверки (${result?.routes?.length||0})</summary>${detail}</details>`:''}<details class="planner-journal" ${UI.journalPanelOpen?'open':''}><summary>Мой журнал решений · ${decisionJournalCount()==null?'н/д':decisionJournalCount()}</summary><div class="toolbar"><button class="button" data-action="journal-export">Скачать журнал</button><button class="button" data-action="journal-clear">Очистить журнал</button></div><p class="small">Локальные наблюдения не синхронизируются с облаком. Для проверки пользы нужны результаты на Sports.ru. Условный резерв FP не является штрафом площадки.</p>${decisionJournalAuditHtml()}</details></div>`;
}
function calculateMulti(){
 if(!window.NBAMultiPlanner)return showMsg('Модуль общего планировщика не загрузился.');
 const raw=document.getElementById('multi-when')?.value;
 const t=raw?moscowEpoch(raw):Number.isFinite(UI.plannerWhen)?UI.plannerWhen:now()+20*60000;
 if(!Number.isFinite(t)||t<now()-60000)return showMsg('Выберите актуальное время начала анализа.');
 const selection=multiReadinessV629(t),readiness=selection.readiness;
 if(!readiness.ready){UI.multiResult=null;UI.multiCalculatedAt=null;view();return showMsg('Рекомендации заблокированы: '+readiness.reasons.slice(0,2).join(' '));}
 UI.plannerWhen=t;UI.multiCalculatedAt=now();
 const focus=UI.multiFocus==='all'?[]:planResult(S.draft).roster.filter(id=>P[id]?.pos===UI.multiFocus);
 const games=normalizedGames();
 const result=window.NBAMultiPlanner.plan({roster:S.roster,players:P,candidates:BASE.players,
  existingDraft:S.draft,nowEpoch:now(),whenEpoch:t,horizonDays:selection.days,
  horizonEnd:selection.horizon?.end??null,
  opportunityPenalty:UI.multiPenalty,maxMoves:UI.multiMoves,
  priceOf:prices,validateDraft:planResult,coverage:calendarCoverage,
  scorePlayer:scenarioScorePlayer,project:(moves,start,end)=>rangeMean(S.roster,moves,start,end),
  isCandidateAvailable:id=>S.medical[id]!=='out',focusIds:focus});
 result.signature=chainSignature();result.adaptive=UI.multiDays===0;result.weeksCount=selection.horizon?.weeks??null;UI.multiResult=result;
 view();document.getElementById('multi-panel')?.scrollIntoView?.({behavior:'smooth',block:'start'});
}
function applyMulti(index){
 const readiness=advicePreflight(UI.multiResult?.horizonDays??UI.multiDays,UI.multiResult?.start??now());
 if(!readiness.ready)return showMsg('Недостаточно подтверждённых данных для черновика: '+readiness.reasons.slice(0,2).join(' '));
 const result=currentMultiV629();
 if(!result)return showMsg('Данные или время изменились: пересчитайте варианты.');
 const route=result.routes?.[index];
 if(!route?.moves?.length)return showMsg('Это KEEP — добавлять в черновик нечего.');
 if(!explainMulti(route,result).ready)return showMsg('Разбивка FP не совпадает с прогнозом. Этот вариант заблокирован; пересчитайте.');
 if(route.moves.some(m=>m.epoch<now()-60000))return showMsg('Запланированное время уже прошло: пересчитайте план.');
 if(!calendarCoverage(result.start,result.horizonDays).ok)return showMsg('Календарь изменился: пересчитайте план.');
 const checked=planResult([...S.draft,...route.moves]);
 if(!checked.valid)return showMsg('План больше не допустим: '+checked.errors.join(' · '));
 const audit=multiEvidence(route);
 if(audit?.ready&&(audit.counts.officialOut||audit.counts.priceConflict)){
  const alert=audit.warnings.slice(0,3).join('\n');
  if(!confirm('Перед добавлением сценария обнаружены риски:\n'+alert+
      '\n\nДобавить ТОЛЬКО В ЧЕРНОВИК несмотря на них?'))return;
 }
 const summary=route.moves.map(m=>`${P[m.out]?.name||m.out} → ${P[m.in_]?.name||m.in_} (${dateText(m.epoch)} МСК)`).join('\n');
 if(!confirm('Добавить только в ЧЕРНОВИК '+route.moves.length+' шаг(а)?\n\n'+summary+'\n\nСверьте фактические цены и разблокировки на Sports.ru. Реальных трансферов не будет.'))return;
 S.draft.push(...route.moves);save();view();showMsg('План добавлен только в черновик. Реальные операции необходимо отдельно выполнить на Sports.ru.');
}
function calculateChains(){
 if(!window.NBAChainPlanner)return showMsg('Модуль цепочек ещё не загрузился.');
 const t=moscowEpoch(document.getElementById('when')?.value);
 const out=document.getElementById('out')?.value;
 if(!Number.isFinite(t)||!out)return showMsg('Укажите игрока OUT и время начала.');
 const readiness=advicePreflight(UI.chainDays,t);
 if(!readiness.ready){UI.chainResult=null;return showMsg('Рекомендации заблокированы: '+readiness.reasons.slice(0,2).join(' '));}
 UI.plannerOut=out;UI.plannerWhen=t;
 const checked=planResult(S.draft);
 const roster=checked.valid?checked.roster:S.roster;
 const scorePlayer=scenarioScorePlayer;
 const sellInput=num(document.getElementById('sell')?.value);
 if(!Number.isFinite(scenarioPrice(out,Number.isFinite(sellInput)?sellInput:null)))return showMsg('Цена продажи недоступна или не совпадает со срезом Sports.ru.');
 const reply=window.NBAChainPlanner.rank({out,roster,players:P,candidates:BASE.players,
  existingDraft:S.draft,nowEpoch:now(),whenEpoch:t,horizonDays:UI.chainDays,
  opportunityPenalty:UI.chainPenalty,priceOf:id=>scenarioPrice(id,id===out&&Number.isFinite(sellInput)?sellInput:null),
  validateDraft:planResult,coverage:calendarCoverage,scorePlayer,
  project:(moves,start,end)=>rangeMean(S.roster,moves,start,end)});
 reply.signature=chainSignature();UI.chainResult=reply;
 view();
 const panel=document.getElementById('chain-panel');panel?.scrollIntoView?.({behavior:'smooth',block:'start'});
}
function applyChain(index){
 const readiness=advicePreflight(UI.chainDays,UI.chainResult?.start??now());
 if(!readiness.ready)return showMsg('Рекомендации заблокированы: '+readiness.reasons.slice(0,2).join(' '));
 const result=UI.chainResult;
 if(!result?.ready||result.signature!==chainSignature())return showMsg('Данные изменились — сначала пересчитайте цепочку.');
 const route=result.routes?.[index];if(!route?.moves?.length)return showMsg('Нет замен для добавления.');
 if(route.moves.some(m=>m.epoch<now()-60000))return showMsg('Указанное время уже прошло. Пересчитайте цепочку.');
 const checked=planResult([...S.draft,...route.moves]);
 if(!checked.valid)return showMsg('План больше не соответствует ограничениям: '+checked.errors.join(' · '));
 if(!confirm('Добавить '+route.moves.length+' условных шаг(а) только в ЧЕРНОВИК? Будущие цены и разблокировки нужно отдельно проверить в Sports.ru. Реальный трансфер не выполняется.'))return;
 S.draft.push(...route.moves);save();view();showMsg('Цепочка добавлена в черновик. Проверьте будущие цены, доступность игроков и лимит замен перед реальными операциями.');
}
function planByWeeks(draft){
 const start=fantasyWeekStartV629(now());
 const result=planResult(draft);
 const spans=Array.from({length:4},(_,i)=>{
  const a=start+i*7*86400000,b=a+7*86400000;
  const base=rangeMean(S.roster,[],Math.max(now(),a),b);
  const withPlan=rangeMean(S.roster,draft,Math.max(now(),a),b);
  return {a,base,withPlan,diff:withPlan-base,used:(result.quotaUpperBounds?.monday15?.[moscowWeek(a)]||0)===(result.used[moscowWeek(a)]||0)?(result.used[moscowWeek(a)]||0):null};
 });
 const max=Math.max(1,...spans.flatMap(z=>[z.base,z.withPlan]).filter(Number.isFinite));
 return `<div class="card"><div class="titledetail"><h2>Что изменится по неделям</h2><span class="small">Прогноз, не начисленные FP</span></div><div class="weekrows">${spans.map((r,i)=>`<div class="weekrow"><div class="horizontal"><b>Неделя ${i+1}</b><span class="small">с ${justDay(r.a)} 15:00 · оценка Пн 15: ${r.used===null?'н/д':r.used+'/3'}</span></div><div class="weekbar" aria-hidden="true"><span style="width:${Number.isFinite(r.base)?Math.max(0,Math.round(r.base/max*100)):0}%"></span></div><div class="weekbar planned" aria-hidden="true"><span style="width:${Number.isFinite(r.withPlan)?Math.max(0,Math.round(r.withPlan/max*100)):0}%"></span></div><div class="horizontal"><span class="small">Без плана ${Number.isFinite(r.base)?round(r.base):'н/д'} → с планом <b>${Number.isFinite(r.withPlan)?round(r.withPlan):'н/д'}</b></span><b class="${r.diff>=0?'delta-plus':'delta-minus'}">${Number.isFinite(r.diff)?(r.diff>=0?'+':'')+round(r.diff,1)+' FP':'н/д · календарь/оценка'}</b></div></div>`).join('')}</div><p class="small">Каждая неделя проверяется отдельно: Пн 15:00 → следующий Пн 15:00 МСК (конец не включён). Неполная неделя не блокирует другие. Штраф за использованный трансфер не переводится в FP: решение оценивается отдельно.</p></div>`;
}
function retroBlank(){return {when:'',out:'',in_:'',sell:'',buy:''};}
function retroInput(){return {
 players:P,initialRoster:S.initialRoster,currentRoster:S.roster,currentCash:S.cash,
 existing:S.executed,proposed:UI.retroRows.map(r=>({
  epoch:moscowEpoch(r.when),out:r.out,in_:r.in_,sell:r.sell,buy:r.buy
 })),initialEpoch:S.initialEpoch,nowEpoch:now(),draftCount:S.draft.length
};}
function retroSignature(){return JSON.stringify({rows:UI.retroRows,initial:S.initialRoster,
 current:S.roster,cash:S.cash,executed:S.executed,draft:S.draft,epoch:S.initialEpoch,teams:S.teamOverrides});}
function retroPanel(){
 if(!UI.retroRows.length)UI.retroRows=[retroBlank()];
 const open=UI.retroOpen;
 const rows=UI.retroRows.map((row,i)=>{
  const at=moscowEpoch(row.when);
  const roster=Number.isFinite(at)?window.NBATransferHistory.rosterBefore({
   initialRoster:S.initialRoster,existing:S.executed,
   proposed:UI.retroRows.map(r=>({...r,epoch:moscowEpoch(r.when)}))
  },at,i):[...S.initialRoster];
  const pos=P[row.out]?.pos;
  const outOptions=roster.filter(id=>P[id]).map(id=>
    `<option value="${esc(id)}" ${row.out===id?'selected':''}>${esc(P[id].name)} · ${P[id].pos}</option>`).join('');
  const extraOut=row.out&&!roster.includes(row.out)?
    `<option value="${esc(row.out)}" selected>⚠ ${esc(P[row.out]?.name||row.out)} — нет в составе на дату</option>`:'';
  const buys=pos?BASE.players.filter(p=>p.pos===pos&&!roster.includes(p.id)):[ ];
  const inOptions=buys.slice().sort((a,b)=>a.name.localeCompare(b.name,'ru')).map(p=>
    `<option value="${esc(p.id)}" ${row.in_===p.id?'selected':''}>${esc(p.name)} · ${p.team}</option>`).join('');
  const extraIn=row.in_&&!buys.some(p=>p.id===row.in_)?
    `<option value="${esc(row.in_)}" selected>⚠ ${esc(P[row.in_]?.name||row.in_)} — перепроверь</option>`:'';
  const field=(name,html)=>`<label>${name}${html}</label>`;
  return `<div class="retro-row" role="group" aria-label="Старая замена ${i+1}">
    <div class="titledetail"><b>Замена ${i+1}</b><button type="button" class="ghost" data-action="retro-remove" data-idx="${i}" ${UI.retroRows.length===1?'disabled':''}>Убрать строку</button></div>
    <div class="retro-grid">
     ${field('Фактическое время, МСК',`<input type="datetime-local" data-history-index="${i}" data-history-field="when" value="${esc(row.when)}">`)}
     ${field('Кого продал (OUT)',`<select data-history-index="${i}" data-history-field="out"><option value="">Выбери OUT</option>${extraOut}${outOptions}</select>`)}
     ${field('Кого купил (IN)',`<select data-history-index="${i}" data-history-field="in_" ${pos?'':'disabled'}><option value="">Выбери IN после OUT</option>${extraIn}${inOptions}</select>`)}
     ${field('Цена продажи тогда',`<input type="number" min="0" step="any" placeholder="Цена Sports.ru" data-history-index="${i}" data-history-field="sell" value="${esc(row.sell)}">`)}
     ${field('Цена покупки тогда',`<input type="number" min="0" step="any" placeholder="Цена Sports.ru" data-history-index="${i}" data-history-field="buy" value="${esc(row.buy)}">`)}
    </div>
   </div>`;
 }).join('');
 const p=UI.retroPreview;
 const fresh=p&&p.signature===retroSignature();
 const result=fresh?p.result:null;
 const preview=result?`<div class="retro-preview" role="status">
   <div class="info ${result.valid?'':'error'}"><b>${result.valid?'История согласована. Это только предварительный расчёт.':'Нельзя записать историю'}</b>
   ${result.errors.length?`<div>${result.errors.map(esc).join(' · ')}</div>`:''}</div>
   ${result.valid?`<div class="retro-results"><span>Новых операций: <b>${result.stepsAdded}</b></span>
    <span>Всего в журнале: <b>${result.mergedExecuted.length}</b></span>
    <span>Касса сейчас: <b>${round(result.currentCash,2)}</b></span>
    <span>После внесения: <b>${round(result.cash,2)}</b></span></div>
    <div class="retro-result-roster">Итоговая десятка: ${result.roster.map(id=>esc(P[id]?.name||id)).join(' · ')}</div>
    <div class="retro-timeline"><b>Порядок операций</b>${result.timeline.map(t=>
      `<div class="donut"><span>${t.source==='new'?'<strong>Добавляем</strong>':'Уже было'} · ${esc(dateText(t.epoch))} · ${esc(P[t.out]?.name)} → ${esc(P[t.in_]?.name)}</span><b>${round(t.cashAfter,2)}</b></div>`
     ).join('')}</div>
    <div class="info warning">${result.warnings.map(esc).join(' · ')}. Обязательно сверяй итоговую кассу и состав на Sports.ru.</div>`:''}
  </div>`:'';
 return `<div class="card retro-card" id="retro-card">
  <div class="titledetail"><div><h2 style="margin:0">Уже сделал замены на Sports.ru?</h2>
   <span class="small">Записать прошлые операции с их реальными датами и ценами</span></div>
   <button type="button" class="button" data-action="retro-toggle" aria-expanded="${open}">${open?'Свернуть':'Записать прошлые замены'}</button></div>
  ${open?`<div class="info">Это только учёт <b>уже совершённых</b> операций, не новые трансферы. Сначала убедись, что их ещё нет в журнале. Программа восстановит состав на каждую дату, включая ранее записанные замены. Состав на Sports.ru она не меняет.</div>
   ${S.draft.length?`<div class="info warning">В черновике ${S.draft.length} операций. Для безопасного внесения истории сначала сохрани резервную копию и очисти черновик, если он больше не нужен.</div>`:''}
   ${rows}<div class="toolbar"><button class="button" data-action="retro-add" ${UI.retroRows.length>=12?'disabled':''}>+ Ещё замена</button>
    <button class="primary" data-action="retro-preview">Проверить всю историю</button></div>
   ${preview}
   <div class="toolbar"><button class="primary" data-action="retro-save" ${!result?.valid?'disabled':''}>Сохранить уже выполненные замены</button>
    <button class="button" data-action="export-state">Скачать резервную копию</button></div>
   <p class="small">Перед изменением автоматически скачается резервная копия профиля. Если исходный состав, даты или цены неправильные, ничего не сохраняй. Уже записанные операции программа не дублирует.</p>`:''}</div>`;
}
function retroPreviewHistory(){
 const result=window.NBATransferHistory.preview(retroInput());
 UI.retroPreview={signature:retroSignature(),result};
 view();
}
function retroCommitHistory(){
 if(!UI.retroPreview||UI.retroPreview.signature!==retroSignature())return showMsg('Сначала заново проверь историю');
 const result=window.NBATransferHistory.preview(retroInput());
 if(!result.valid)return showMsg('Запись отменена: '+result.errors.join(' · '));
 if(!confirm('Подтверди: ты УЖЕ выполнил на Sports.ru '+result.stepsAdded+' замен(ы), и их ещё нет в журнале?\n\nПосле записи состав и касса в приложении изменятся; Sports.ru не затронется.\n\nБудет скачана резервная копия.'))return;
 // Local export is deliberately done BEFORE any change to the personal state.
 download('NBA_Season_Lab_before_backfill_'+new Date().toISOString().slice(0,19).replace(/[:T]/g,'-')+'.json',S);
 S.executed=result.mergedExecuted;
 S.roster=[...result.roster];
 S.cash=result.cash;
 UI.retroRows=[retroBlank()];UI.retroPreview=null;UI.retroOpen=false;
 save();showMsg('История подтверждённых операций сохранена только в NBA Season Lab. Проверь состав и кассу по Sports.ru.');
}
function privatePriceEvidenceCard(out,incoming){
 const mod=window.NBAPriceEvidence;
 if(!mod)return `<div class="card"><h2>Журнал цен Sports.ru</h2><p class="small">Локальный модуль недоступен: цены не фиксируются.</p></div>`;
 let count=0,last=null,restored=false,problem='';
 try{const data=mod.read(localStorage);count=data.receipts.length;last=data.receipts.at(-1)||null;restored=data.restored_from_file_unverified;}
 catch(e){problem='Локальный журнал не удалось прочитать: '+String(e.message||e).slice(0,120);}
 const ready=!!(P[out]&&P[incoming]&&out!==incoming);
 const who=ready?`${esc(P[out].name)} → ${esc(P[incoming].name)}`:'Выбери двух разных игроков в форме замены';
 const recent=last?`Последняя ручная отметка: ${dateText(Date.parse(last.observed_at_utc))} МСК · ${esc(P[last.quotes[0].player_id]?.name||last.quotes[0].player_id)} → ${esc(P[last.quotes[1].player_id]?.name||last.quotes[1].player_id)}.`:'Ещё нет записей.';
 return `<div class="card" id="price-evidence-card">
  <div class="titledetail"><h2>Подтверждение цен Sports.ru</h2><span class="pill">Локально · без облака</span></div>
  <p class="small">${who}. Две цены вводятся только вручную после проверки Sports.ru; расчётные значения не копируются. Запись не меняет состав, кассу, прогноз или черновик.</p>
  <div class="formgrid">
   <label>Продать за (точная цена Sports.ru)<input id="price-proof-sell" type="number" min="0" max="20000" step="1" placeholder="Введите вручную" autocomplete="off"></label>
   <label>Купить за (точная цена Sports.ru)<input id="price-proof-buy" type="number" min="0" max="20000" step="1" placeholder="Введите вручную" autocomplete="off"></label>
   <label>Касса на Sports.ru (необязательно)<input id="price-proof-cash" type="number" min="0" max="20000" step="1" placeholder="Необязательно" autocomplete="off"></label>
   <label>Осталось замен (необязательно)<input id="price-proof-quota" type="number" min="0" max="3" step="1" placeholder="Необязательно" autocomplete="off"></label>
  </div>
  <div class="toolbar"><label class="small"><input type="checkbox" id="price-proof-reviewed"> Я прямо сейчас проверил обе цены на Sports.ru</label></div>
  <div class="toolbar">
    <button class="button" data-action="price-proof-save" ${ready&&!problem?'':'disabled'}>Зафиксировать цены и время</button>
    <button class="ghost" data-action="price-proof-export">Экспорт журнала JSON</button>
    <label class="button" style="position:relative;cursor:pointer">Импорт журнала<input id="price-proof-file" type="file" accept=".json,application/json" style="display:none"></label>
    <button class="ghost" data-action="price-proof-delete">Очистить журнал</button>
  </div>
  <p class="small">Записей: ${count}. ${recent} ${restored?'Журнал восстановлен из файла: исходные времена не подтверждены независимо.':''}</p>
  ${problem?`<div class="info error">${esc(problem)}</div>`:''}
  <div class="info warning">Время — часы этого браузера, не время публикации Sports.ru. Цены не проверены автоматически, блокировка и квота тоже не подтверждаются этой формой. Журнал не попадёт в обычную облачную копию состава: экспортируйте его отдельно. Хранилище этого браузера может быть очищено. На общем устройстве журнал доступен другим пользователям этого браузера; при необходимости экспортируйте и удалите его.</div>
 </div>`;
}
function privatePriceCapture(){
 try{
  const mod=window.NBAPriceEvidence;
  if(!mod)throw Error('Локальный модуль недоступен');
  const outId=document.getElementById('out')?.value;
  const inId=document.getElementById('in')?.value;
  const input={outId,inId,
   confirmedSellPrice:document.getElementById('price-proof-sell')?.value,
   confirmedBuyPrice:document.getElementById('price-proof-buy')?.value,
   confirmedCash:document.getElementById('price-proof-cash')?.value,
   confirmedQuota:document.getElementById('price-proof-quota')?.value,
   userConfirmedNow:document.getElementById('price-proof-reviewed')?.checked===true};
  const receipt=mod.capture(localStorage,input);
  showMsg('Цены отмечены по часам браузера: '+dateText(Date.parse(receipt.observed_at_utc))+' МСК. Локальный журнал сохранён отдельно. Состав и Sports.ru не изменены.');
 }catch(e){showMsg('Не удалось сохранить цену: '+String(e.message||e).slice(0,160));}
}
function privatePriceExport(){
 try{const data=window.NBAPriceEvidence.exportData(localStorage);
  download('nba-season-lab-private-price-evidence.json',data);
  showMsg('Экспортирован отдельный приватный журнал цен. В облачную копию он не входит.');
 }catch(e){showMsg('Не удалось экспортировать журнал: '+String(e.message||e).slice(0,160));}
}
async function privatePriceImport(file){
 try{
  if(file.size>1000000)throw Error('Файл слишком велик');
  const raw=JSON.parse(await file.text());
  if(!confirm('Заменить локальный журнал цен записями из выбранного файла? Существующий журнал будет перезаписан. Временные метки старой копии независимо не подтверждены.'))return;
  const n=window.NBAPriceEvidence.importData(localStorage,raw,true);
  showMsg('Восстановлено '+n+' старых локальных отметок. Они не считаются независимо подтверждёнными наблюдениями.');
 }catch(e){showMsg('Импорт журнала отклонён: '+String(e.message||e).slice(0,180));}
 finally{const input=document.getElementById('price-proof-file');if(input)input.value='';}
}
function privatePriceDelete(){
 if(!confirm('Удалить ВСЕ локальные отметки цен из этого браузера? Это нельзя отменить без отдельно экспортированной копии.'))return;
 try{window.NBAPriceEvidence.erase(localStorage,true);showMsg('Локальный журнал цен очищен. Состав, касса и черновики не изменены.');}
 catch(e){showMsg('Не удалось очистить журнал: '+String(e.message||e).slice(0,160));}
}
function plannerTaskNav(){
 const tasks=[
  ['advice','Нужна ли замена?','Сравнить оставить / сейчас / позже'],
  ['specific','Подобрать игрока','Найти замену для конкретного слота'],
  ['record','Записать сделанную замену','Внести реальный ход со Sports.ru']
 ];
 const current=tasks.find(x=>x[0]===UI.plannerTask)||
  (UI.plannerTask==='sequence'?['sequence','План на недели','Дополнительный режим для цепочек и дорогих игроков']:tasks[0]);
 return `<div id="planner-task" class="card planner-entry planner-entry--compact">
  <div class="planner-task-current"><div><span class="small">Текущая задача</span><h2>${esc(current[1])}</h2><p>${esc(current[2])}</p></div>
  <button type="button" class="button" data-action="planner-task-toggle" aria-expanded="${UI.plannerTaskListOpen}">${UI.plannerTaskListOpen?'Скрыть':'Другая задача'}</button></div>
  ${UI.plannerTaskListOpen?`<div class="planner-task-grid" role="group" aria-label="Выбор задачи">
    ${tasks.map(([id,label,hint])=>`<button type="button" class="planner-task ${UI.plannerTask===id?'active':''}" data-planner-task="${id}" aria-pressed="${UI.plannerTask===id}"><b>${label}</b><span>${hint}</span></button>`).join('')}
    <details class="planner-more-tools"><summary>Дополнительные сценарии</summary><button type="button" class="planner-task" data-planner-task="sequence"><b>План на недели</b><span>Цепочки и подбор бюджета, если простого совета недостаточно</span></button></details>
  </div>`:''}</div>`;
}
function plannerStateBar(){
 const checked=planResult(S.draft);
 const quota=quotaSnapshotForStateV629();
 const quotaText=quota?.known?`${quota.used15}/3`:'н/д';
 const quotaHint=S.rosterOrigin==='current_snapshot'?'Ручной остаток + записанные операции; сверяй счётчик Sports.ru.':quota?.known?'Число замен только по журналу; остаток и границу сброса проверь на Sports.ru.':
  'Недавние замены записаны только по датам: точный недельный расход неизвестен. Проверь на Sports.ru.';
 return `<div class="planner-statebar" role="status">
  <span>Касса по журналу: <b>${round(S.cash)}</b> <small>· сверь на Sports.ru</small></span>
  ${S.draft.length?`<span>Черновик: <b>${S.draft.length}</b></span>`:''}
  <span class="planner-quota" title="${esc(quotaHint)}">Замены ${S.rosterOrigin==='current_snapshot'?'по отметке и журналу':'по истории'}: <b>${quotaText}</b> <small>— ${esc(quotaHint)}</small></span>
  ${checked.errors.length?`<span class="planner-state-error">В черновике ошибка: ${esc(checked.errors[0])}</span>`:''}
 </div>`;
}
function plannerDraftCard(checked,steps,seven,fourteen,base7,base14){
 return `<div class="card" id="planner-draft"><div class="titledetail"><h2>Мой черновик · ${S.draft.length}</h2><span class="pill">Не выполнен на Sports.ru</span></div>
  ${steps}
  ${S.draft.length?`<div class="review"><div class="donut"><span>Условный эффект за 7 / 14 дней</span><b>${approx(seven-base7)} / ${approx(fourteen-base14)} FP</b></div><div class="donut"><span>Касса после шагов</span><b>${round(checked.cash)}</b></div></div>`:''}
  ${checked.errors.length?`<div class="info error">${checked.errors.map(esc).join(' · ')}</div>`:''}
  ${checked.warnings.length?`<div class="info warning">${checked.warnings.slice(0,3).map(esc).join(' · ')}</div>`:''}
  <div class="toolbar"><button class="button" data-action="clear-draft" ${S.draft.length?'':'disabled'}>Очистить черновик</button>
  <button class="primary" data-action="confirm-draft" ${(!S.draft.length||!checked.valid||S.draft.some(t=>t.epoch>now()+2*60000))?'disabled':''}>Отметить выполненным в сервисе</button></div>
  <p class="small">Последняя кнопка — только после того, как вы уже выполнили все эти замены на Sports.ru. Она обновляет историю, состав и кассу в NBA Season Lab; Sports.ru не затрагивается.</p>
 </div>`;
}
function plannerPage(){
 if(S.roster.length!==10)return header('Решения','Замены','Сначала сохраните десятку на странице «Команда».')+
   `<div class="card"><h2>Сначала нужен состав</h2><p>Сервис не может сравнить варианты без реальных десяти игроков и кассы.</p><button class="primary" data-tabto="overview">Перейти к составу</button></div>`;
 const prior=planResult(S.draft),available=prior.valid?prior.roster:S.roster;
 const out=available.includes(UI.plannerOut)?UI.plannerOut:available[0];
 const choices=allowedIds(out,available);
 const dst=choices.some(p=>p.id===UI.plannerIn)?UI.plannerIn:choices[0]?.id;
 const when=Number.isFinite(UI.plannerWhen)?UI.plannerWhen:now()+20*60000;
 const checked=planResult(S.draft);
 const signed=n=>Number.isFinite(n)?(n>=0?'+':'')+approx(n):'н/д';
 const seven=plannedMean(S.roster,S.draft,7),fourteen=plannedMean(S.roster,S.draft,14);
 const base7=plannedMean(S.roster,[],7),base14=plannedMean(S.roster,[],14);
 const ordered=[...S.draft].sort((a,b)=>a.epoch-b.epoch);
 const steps=ordered.length?ordered.map((t,i)=>{
  const st=checked.steps.find(x=>x.t===t);
  return `<div class="step"><span class="step-index">${i+1}</span><div style="flex:1"><b>${esc(P[t.out]?.name||t.out)} → ${esc(P[t.in_]?.name||t.in_)}</b><div class="small">${dateText(t.epoch)} МСК · ${round(t.sell)} → ${round(t.buy)} · касса ${round(st?.cash)}</div>${st?.errors.length?`<div class="warntext">${esc(st.errors.join(' · '))}</div>`:''}</div><button class="ghost" data-remove-draft="${S.draft.indexOf(t)}">Удалить</button></div>`;
 }).join(''):'<p class="muted">Пока пусто. Это нормально: не всегда нужно делать замену.</p>';
 const form=`<div class="formgrid">
  <label>Кого заменить<select id="out">${available.map(id=>`<option value="${id}" ${out===id?'selected':''}>${esc(P[id].name)} · ${P[id].pos}</option>`).join('')}</select></label>
  <label>На кого<select id="in">${choices.map(p=>`<option value="${p.id}" ${dst===p.id?'selected':''}>${esc(p.name)} · ${p.team} · ≈${round(prices(p.id))}</option>`).join('')}</select></label>
  <label>Когда (МСК)<input id="when" type="datetime-local" value="${moscowInput(when)}"></label>
  <label>Цена продажи на Sports.ru<input id="sell" type="number" min="0" value="${UI.plannerSell!=null?UI.plannerSell:prices(out)}"></label>
  <label>Цена покупки на Sports.ru<input id="buy" type="number" min="0" value="${UI.plannerBuy!=null?UI.plannerBuy:prices(dst)}"></label>
  <div class="toolbar" style="align-self:end"><button class="button" data-action="preview-transfer">Проверить</button><button class="primary" data-action="add-draft">В черновик</button></div></div>`;
 const officialCandidates=officialForPlayers([out,dst]);
 const officialHint=officialCandidates.length?`<div class="info warning"><b>Статусы игроков по NBA:</b>${officialCandidates.map(officialCard).join('')}<span class="small">Проверьте актуальный отчёт перед реальной покупкой.</span></div>`:'';
 let content='';
 if(UI.plannerTask==='advice'){
  content=multiPanel();
 }else if(UI.plannerTask==='specific'){
  content=`<div class="card planner-manual" id="planner-manual"><div class="titledetail"><h2>Проверить одного игрока</h2><span class="pill">Цены уточняются вручную</span></div>
    <p>Выберите, кого хотите продать. Ниже — возможные замены с учётом вашей кассы.</p>
    ${form}
    ${UI.quickPreview?`<div class="info ${UI.quickPreview.valid?'':'error'}" role="status"><b>${UI.quickPreview.valid?'Проверка пройдена с оговорками':'Такой вариант сейчас не проходит проверку'}</b><div>${UI.quickPreview.valid?'Прогноз относительно KEEP: '+signed(UI.quickPreview.gain7)+' FP за 7 дней и '+signed(UI.quickPreview.gain14)+' FP за 14 дней.':esc(UI.quickPreview.errors.join(' · '))}</div>${UI.quickPreview.warnings.length?`<div>${esc(UI.quickPreview.warnings.slice(0,3).join(' · '))}</div>`:''}</div>`:''}
    ${officialHint}${shortlistPanel(out,when,available)}
    <div class="info">Цены в списке ориентировочные. Перед переносом в реальные трансферы проверьте две цены, остаток замен и блокировки на Sports.ru.</div>
   </div>
   <div class="planner-reveal"><button type="button" class="button" data-action="planner-manual-toggle" aria-expanded="${UI.plannerManualOpen}">${UI.plannerManualOpen?'Скрыть подтверждение цен':'Дополнительно: зафиксировать цены Sports.ru'}</button></div>
   ${UI.plannerManualOpen?privatePriceEvidenceCard(out,dst):''}
   ${plannerDraftCard(checked,steps,seven,fourteen,base7,base14)}`;
 }else if(UI.plannerTask==='sequence'){
  const tool=UI.plannerSequenceTool;
  content=`<p class="planner-task-instruction">Сначала сравните варианты всей команды на выбранном периоде. Отдельные инструменты нужны, только если у вас есть специальная цель.</p>`+multiPanel()+
  `<div class="card"><h2>Особая задача?</h2><div class="planner-tool-row">
   <button type="button" class="button ${tool==='chain'?'selected':''}" data-planner-tool="chain" aria-pressed="${tool==='chain'}">Поменять одного сейчас или позже</button>
   <button type="button" class="button ${tool==='budget'?'selected':''}" data-planner-tool="budget" aria-pressed="${tool==='budget'}">Нужен дорогой игрок — собрать бюджет</button>
   ${tool!=='none'?'<button type="button" class="ghost" data-planner-tool="none">Скрыть инструменты</button>':''}</div></div>`+
   (tool==='chain'?`<div class="card"><h2>Выберите исходного игрока и время</h2>${form}</div>${chainPanel(out,when)}`:tool==='budget'?budgetPanel():'')+
   `<div class="planner-reveal"><button type="button" class="button" data-action="planner-detail-toggle" aria-expanded="${UI.plannerDetail}">${UI.plannerDetail?'Скрыть недельную разбивку':'Показать расчёты по неделям'}</button></div>`+
   (UI.plannerDetail?scenarioPanel(S.draft,checked)+planByWeeks(S.draft):'')+
   (S.draft.length?plannerDraftCard(checked,steps,seven,fourteen,base7,base14):'');
 }else if(UI.plannerTask==='record'){
  content=`<p class="planner-task-instruction">Вносите только операции, которые уже совершили на Sports.ru. Понадобятся дата и время, проданный и купленный игрок и две цены.</p>`+
   (S.draft.length?plannerDraftCard(checked,steps,seven,fourteen,base7,base14):'')+
   retroPanel()+`<div class="card"><h2>Последние записанные замены</h2>${S.executed.length?S.executed.slice(-5).reverse().map(t=>`<div class="donut"><span>${esc(recordedTransferWhen(t))} · ${esc(P[t.out]?.name||t.out)} → ${esc(P[t.in_]?.name||t.in_)}</span><b>${round(t.sell)} → ${round(t.buy)}</b></div>`).join(''):'<p>Пока нет выполненных операций в журнале.</p>'}</div>`;
 }else{UI.plannerTask='advice';content=multiPanel();}
 return header('Моя команда','Замены','Выберите задачу — сервис покажет только нужные действия. Ни один сценарий сам не совершает трансферы.')+
  plannerStateBar()+plannerTaskNav()+(UI.plannerTask==='record'?'':plannerPriceStatus())+content+
  `<div class="planner-reveal"><button type="button" class="ghost" data-action="planner-advanced-toggle" aria-expanded="${UI.plannerAdvanced}">${UI.plannerAdvanced?'Скрыть настройки расчётов':'Настройки модели и ограничения'}</button></div>`+
  (UI.plannerAdvanced?planningControls()+`<div class="card"><h2>Что важно знать</h2><p>Прогнозы и вероятности участия пока не доказаны для всей совокупности игроков. Цены из выгрузки — датированный срез, без неё — расчётные оценки. Рабочая граница недель и квоты — Пн 15:00 МСК. Счётчик Sports.ru нужно сверять вручную.</p><button class="button" data-tabto="data">Проверить данные и цены</button></div>`:'');
}
function sourceHealth(){
 const h=NBA_HISTORY,news=TG_NEWS,m=MODEL_REPORT;
 const n=h?.qa?.matched_player_game_rows??null;
 const officialQuality=window.NBAOfficialStatus?.validate(OFFICIAL_FEED);
 const officialAge=officialQuality?.ok?(now()-officialQuality.updatedAt)/3600000:Infinity;
 const officialLabel=officialQuality?.ok?`${officialQuality.matched} / ${officialQuality.raw} строк`:'Недоступен';
 const officialSub=officialQuality?.ok?`Первичный PDF NBA · ${Math.floor(officialAge)} ч от последнего отчёта`:OFFICIAL_STATUS;
 return `<div class="card"><h2>Источники · прозрачность</h2>${window.NBAForecastRuntime?.overview(FORECAST_STORE,now())||''}<div class="grid metrics source-grid"><div class="metric"><span class="k">История NBA, 3 сезона</span><strong>${n==null?'Не загружена':round(n)+' строк'}</strong><span class="more">${esc(h?.status||'Нужен исторический импорт')}</span></div><div class="metric"><span class="k">Telegram</span><strong>${news?.events?.length??'—'} сообщений</strong><span class="more">${esc(news?.updated_at_utc||'Загрузка пока не выполнена')} · только публичные посты</span></div><div class="metric"><span class="k">Предыдущая модель FP</span><strong>${m?.status==='validated_for_single_game_mean'?'Кандидат прошёл тест':m?.status==='baseline_retained'?'Базовая оставлена':'Не проверена'}</strong><span class="more">${m?.holdout?.n?'Отложенные наблюдения: '+round(m.holdout.n):'Без новых исторических рядов выводов нет'}</span></div><div class="metric"><span class="k">Текущий сезон NBA</span><strong>${round(LIVE.rows?.length||0)} записей</strong><span class="more">${esc(currentStatus())}</span></div><div class="metric"><span class="k">Официальные NBA Injury Reports</span><strong>${esc(officialLabel)}</strong><span class="more">${esc(officialSub)}</span></div></div><p class="small">Публичный пост Telegram не подтверждает статус игрока. Историческая метрика MAE не означает точности прогноза недельных FP в 2026/27.</p></div>`;
}

 // Dated, read-only quality snapshot. Never interpreted as an owner result or live model freshness.
 const QUALITY_REPORT_V1=Object.freeze({"date":"30.12.2026","validationDate":"26.12.2026","historical":{"n":8711,"baseline":6.6604847365,"mae":6.2626077361,"rmse":8.1240128759,"bias":-0.4561327697},"archive":{"n":2022,"players":355,"games":110,"dates":17,"opportunities":3276,"verified":2299,"unknown":977,"explicitDnp":277,"dominantSnapshot":2032,"mae":6.4773295915,"rmse":8.3190719031,"bias":-0.3138194349,"unconditional":{"n":2299,"mae":6.3845934885,"bias":-1.4523988141},"bands":[{"nominal":50,"coverage":50.0494559842,"width":11.1113945407},{"nominal":80,"coverage":79.821958457,"width":21.0343651243},{"nominal":95,"coverage":94.31256181998,"width":32.1760914871}]},"participation":{"date":"2026-12-30","n":6947,"finished":8788,"unknown":1841,"outUnknown":248,"baseline":0.104467,"candidate":0.084187,"sensitivity":[0.004078,0.028122]},"shadow":{"date":"2026-12-30","n":6147,"games":349,"baseline":7.1662,"candidate":6.8519,"ci":{"lower":0.2713,"upper":0.3594,"n_game_clusters":349,"resamples":2000,"seed":20261026,"unit":"FP_per_verified_played_player_game","method":"game_cluster_bootstrap_percentile_95_exploratory","not_proof_of_generalization":true}},"sourceCommit":"5d56e2ad6fc7f72a8443b42a985b75d401882245"});
 function modelQualityPageV1(){
  const q=QUALITY_REPORT_V1,h=q.historical,a=q.archive,p=q.participation,s=q.shadow;
  const n=x=>x.toLocaleString('ru-RU'),f=(x,d=2)=>x.toLocaleString('ru-RU',{minimumFractionDigits:d,maximumFractionDigits:d});
  const pct=(before,after)=>f((before-after)/before*100,1)+'%';
  const link=(path,label)=>'<a href="https://github.com/mih98967-afk/nba-season-lab-data/blob/'+q.sourceCommit+'/'+path+'" target="_blank" rel="noopener noreferrer">'+label+'</a>';
  const metric=(name,value,sub)=>'<div class="quality-metric"><span>'+name+'</span><strong>'+value+'</strong><small>'+sub+'</small></div>';
  const bar=(value)=>'<span class="quality-coverage-bar" aria-hidden="true"><i style="width:'+Math.max(0,Math.min(100,value))+'%"></i></span>';
  return '<div class="quality-page"><div class="quality-head"><div><h1>Качество модели</h1><p class="sub">Последний сохранённый отчёт: '+q.date+' · не оценка в реальном времени</p></div><button type="button" class="button" data-action="data-quality-back">Данные и цены</button></div>'+
  '<section class="card quality-intro"><h2>Главное</h2><p>Модель лучше простого исторического ориентира по FP, но пока не доказано, что её советы приносят больше <strong>реально начисленных FP</strong> в Sports.ru. Это разные задачи.</p></section>'+
  '<section class="card"><h2>FP за один сыгранный матч</h2><div class="quality-grid quality-three">'+metric('Историческая ошибка MAE',f(h.mae)+' FP','Среднее абсолютное отклонение · '+n(h.n)+' игр игрока')+metric('Простой ориентир',f(h.baseline)+' FP','Среднее за предыдущие 10 матчей · та же выборка')+metric('Улучшение ошибки','−'+pct(h.baseline,h.mae),'Историческая проверка ближайших матчей')+'</div><p class="quality-explain">Если прогноз 20 FP, а игрок набрал 27 FP, абсолютная ошибка равна 7 FP. MAE '+f(h.mae)+' означает среднюю величину такой ошибки, а не точность каждого прогноза.</p>'+
  '<h3>Текущий сезон · архив до блокировки</h3><div class="quality-grid quality-three">'+metric('MAE',f(a.mae)+' FP',n(a.n)+' сыгранных игроко-матчей')+metric('RMSE',f(a.rmse)+' FP','Сильнее учитывает крупные ошибки')+metric('Смещение',f(a.bias)+' FP','В среднем прогноз ниже результата')+'</div><p class="small">'+n(a.players)+' игроков · '+a.games+' матчей NBA · '+a.dates+' игровых дат · четыре архивных снимка. Это отдельная выборка, поэтому сравнивать её MAE напрямую с исторической нельзя.</p></section>'+
  '<section class="card"><h2>Прогнозные диапазоны</h2><p class="small">При условии, что игрок вышел. Архивная проверка '+q.validationDate+' · '+n(a.n)+' наблюдений.</p><div class="quality-band-table"><div class="quality-band-row quality-band-head"><span>Интервал</span><span>Фактическое попадание</span><span>Средняя ширина</span></div>'+a.bands.map(x=>'<div class="quality-band-row"><b>'+x.nominal+'%</b><div><strong>'+f(x.coverage,1)+'%</strong>'+bar(x.coverage)+'</div><b>'+f(x.width,1)+' FP</b></div>').join('')+'</div><p class="quality-explain">50% — примерно половина результатов внутри интервала, остальные снаружи. 80% — примерно четыре из пяти; его ширина около '+f(a.bands[1].width,1)+' FP не говорит сама по себе о плохой модели. Диапазоны отдельных матчей не складываются в диапазон недели.</p></section>'+
  '<section class="card"><h2>Участие и полнота результатов</h2><div class="quality-grid quality-two">'+metric('Подтверждённые исходы',n(a.verified)+' / '+n(a.opportunities),'Включая '+n(a.explicitDnp)+' явных DNP')+metric('Неизвестные исходы',n(a.unknown),'Не подменяем нулевыми FP')+'</div><p class="small">На подтверждённой части архивной выборки ошибка FP с учётом пропуска — '+f(a.unconditional.mae)+' FP; смещение '+f(a.unconditional.bias)+' FP. Преобладает один снимок ('+n(a.dominantSnapshot)+' из '+n(a.verified)+' проверенных исходов), поэтому это не оценка всей популяции.</p></section>'+
  '<section class="card quality-research"><div class="titledetail"><h2>Исследовательские кандидаты</h2><span class="pill warn">Не внедрены</span></div><div class="quality-grid quality-two">'+metric('Вероятность участия (Brier)',f(p.baseline,4)+' → '+f(p.candidate,4),'−'+pct(p.baseline,p.candidate)+' ошибки · '+n(p.n)+' исходов')+metric('FP при выходе (MAE)',f(s.baseline)+' → '+f(s.candidate),'−'+pct(s.baseline,s.candidate)+' ошибки · '+n(s.n)+' игроко-матчей')+'</div><p class="small">Brier — средний квадрат ошибки вероятности участия; меньше лучше. Прогноз 80% выхода получает ошибку 0,04, если игрок сыграл, и 0,64, если пропустил.</p><div class="quality-limit"><b>Почему ещё не меняем модель</b><p>В исследовании участия '+n(p.unknown)+' из '+n(p.finished)+' исходов неизвестны, включая '+n(p.outUnknown)+' случаев с предматчевым OUT. В исследовании FP учитывались только подтверждённые сыгранные матчи. Ни один кандидат не доказал улучшение реального зачёта Sports.ru.</p></div><details class="quality-method"><summary>Подробности и источники</summary><p class="small">Brier: '+p.date+' UTC · парный диапазон выигрыша при всех бинарных вариантах неизвестных исходов '+f(p.sensitivity[0],4)+'…'+f(p.sensitivity[1],4)+'; это анализ чувствительности, не доверительный интервал. FP: '+s.date+' UTC · '+s.games+' матчей NBA; исследовательский кластерный 95% интервал выигрыша '+f(s.ci.lower,3)+'…'+f(s.ci.upper,3)+' FP.</p><p class="small">'+link('research/match_context/models/20261116/results_near_latest/MODEL_RESEARCH_REPORT.json','Историческая валидация')+' · '+link('data/p_play_selection_bias_audit.json','Участие')+' · '+link('data/played_fp_shadow_audit.json','FP-кандидат')+'</p><p class="small"><a href="https://github.com/mih98967-afk/nba-season-lab-data/blob/main/research/model_quality/20261226_archived_validation_summary.json" target="_blank" rel="noopener noreferrer">Архивная проверка от 26.12</a>: четыре сохранённых prelock-среза, точные игрок/матч/команда/время. Фактические FP рассчитаны из NBA, это не личный зачёт. Отчёт обновляется отдельной проверкой, а не при каждом обновлении расписания.</p></details></section>'+
  '<section class="card quality-decision"><h2>Полезность замен</h2><p><strong>Пока не доказана.</strong> Следующий критерий — фактический прирост начисленных FP «заменить» против «оставить», с учётом доступности, цен и лимита замен. Прогнозы решений сохраняются до блокировки; сравнение делается после матчей.</p></section></div>';
 }

function dataPage(){
 if(UI.dataQualityOpen)return modelQualityPageV1();
 const age=(now()-Date.parse(LIVE.updated_at_utc||0))/3600000;
 const partial=['seed_partial_verified','sync_failed_using_cache','schedule_sync_only'].includes(LIVE.mode);
 const report=LIVE.source_status;
 const providers=typeof report==='object'?Object.entries(report).map(([k,v])=>`<div class="donut"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join(''):esc(report||'статический файл');
 const pricesHtml=S.roster.map(id=>`<div class="donut"><span>${esc(P[id]?.name||id)} · ${esc(P[id]?.team||'')}</span><div class="horizontal"><input class="priceedit" data-price-id="${esc(id)}" type="number" min="0" aria-label="Цена ${esc(P[id]?.name||id)}" value="${round(prices(id)).replace(/\s/g,'')}" style="width:100px;max-width:100px;padding:5px 6px;border:1px solid var(--line);border-radius:6px"><button class="ghost" data-price-reset="${esc(id)}" title="Вернуть расчётную">↻</button></div></div>`).join('');
 const teamsHtml=S.roster.map(id=>`<div class="donut"><span>${esc(P[id]?.name||id)}</span><select class="teamedit" data-team-id="${esc(id)}" aria-label="Клуб ${esc(P[id]?.name||id)}" style="max-width:155px"><option value="auto" ${!(S.teamOverrides||{})[id]?'selected':''}>Авто · ${esc(P[id]?.team||'')}</option>${Object.keys(CLUBS).sort().map(t=>`<option value="${esc(t)}" ${S.teamOverrides?.[id]===t?'selected':''}>${esc(t)}</option>`).join('')}</select></div>`).join('');
 return header('Данные','Данные и цены','Сначала актуальность и ваша касса. Сложную техническую диагностику можно раскрыть отдельно.')+
 `<div class="grid columns"><div><section class="card"><div class="titledetail"><h2>Обновление статистики · v6.29</h2><span class="pill ${!Number.isFinite(age)||age<0||age>24||partial||!publicFeedValidated?'warn':'good'}">${esc(currentStatus())}</span></div>
 <p>Срез NBA: <b>${esc(LIVE.updated_at_utc?dateText(Date.parse(LIVE.updated_at_utc))+' МСК':'н/д')}</b>. Источник: <b>${esc(liveSource)}</b>.</p>
 <p class="small">Прогноз модели: ${esc(FORECAST_STORE?.ok?dateText(FORECAST_STORE.issued)+' МСК':'не загружен')}; ${esc(window.NBAForecastRuntime?.freshness(FORECAST_STORE,now())?.ok?'действует':'нет свежего подтверждения')}. Последний результат ET: ${esc((LIVE.games||[]).filter(g=>g.status==='final').map(g=>g.et_date).sort().at(-1)||'н/д')}.</p>
 <p class="small">Сбор NBA/ESPN — по GitHub Actions, планово каждые 2 часа. Frozen inference запускается после успешной синхронизации с резервным ежедневным запуском. GitHub Actions может задерживаться: текущие источники не равны онлайн-счёту на минуту.</p>
 <p class="small">Полнота последнего ET дня: ${(()=>{const n=marketNightStatus();return n?n.confirmed+'/'+n.expected+' игр · '+(n.complete?'завершён':'идёт сверка либо игры не закончились'):'нет подтверждённого игрового дня';})()}. Подтверждённые FP NBA — не официальный личный зачёт Sports.ru. Реальные замены и историю начислений сохраняешь вручную.</p>
 ${onlineError?`<p class="warntext">${esc(onlineError)}</p>`:''}<button class="primary" data-action="refresh">Проверить свежие данные</button>
 <p class="small">Это не обновление цен Sports.ru и не прямой эфир.</p></section>
 ${sportsReferencePanel()}
 <section class="card"><h2>Цены моей команды</h2><p>Укажите фактические значения Sports.ru. Без ручной проверки модельные цены могут быть неточными.</p>
 ${pricesHtml||'<div class="empty">Состав ещё не заполнен.</div>'}<div class="separator"></div><label for="cash"><b>Свободная касса</b></label>
 <div class="horizontal" style="margin-top:8px"><input type="number" min="0" id="cash" value="${round(S.cash).replace(/\s/g,'')}" style="width:130px;padding:9px;border:1px solid var(--line);border-radius:7px"><button class="button" data-action="set-cash">Сохранить кассу</button></div>
 <p class="small">Реальная замена обновляет кассу в сервисе только после её записи в журнале.</p></section></div>
 <div><section class="card quality-entry"><h2>Качество модели</h2><p>Ошибка FP, диапазоны и проверка полезности решений.</p><button type="button" class="button" data-action="data-quality-open">Открыть отчёт</button></section><section class="card"><h2>Что ещё проверить?</h2><p>Травмы и доступность игроков находятся на отдельной странице.</p>
 <button class="button" data-tabto="news">Открыть статусы</button><div class="separator"></div>
 <p>Состав и замены можно сохранить через «Профиль».</p><button class="button" data-tabto="account">Резервная копия</button></section>
 <details class="card deep-details"><summary>Изменился клуб игрока?</summary><p class="small">Если Sports.ru уже перевёл игрока в новый клуб, а данные NBA отстают, скорректируйте клуб вручную. Это пересчитает календарь и лимит двух игроков.</p>${teamsHtml}</details></div></div>
 <details class="card deep-details"><summary>Дополнительно · источники, импорт и методика</summary>${sourceHealth()}
 <div class="toolbar"><label class="button" style="flex:0 1 auto;position:relative;cursor:pointer">Импорт NBA JSON<input id="feedfile" type="file" accept="application/json,.json" style="display:none"></label>
 <label class="button" style="flex:0 1 auto;position:relative;cursor:pointer">Импорт копии профиля<input id="backupfile" type="file" accept="application/json,.json" style="display:none"></label></div>
 <p class="small">Статус источников:</p>${providers}<div class="donut"><span>UTC-календарь</span><b>${esc(CALENDAR_STATUS)} · ${CALENDAR?.games?.length||0} игр</b></div>
 ${LIVE.warnings?.length?`<details><summary>Предупреждения набора данных (${LIVE.warnings.length})</summary><ul class="warninglist">${LIVE.warnings.slice(0,12).map(x=>`<li>${esc(x)}</li>`).join('')}</ul></details>`:''}
 <h3>Что означает прогноз</h3><p>История 2023/24–2025/26 и новые игры текущего сезона. FP при выходе — только при условии участия; FP за период дополнительно учитывает расписание и модельный риск пропуска.</p>
 <p>Матчевые диапазоны новой модели откалиброваны на истории; ограничения дальних горизонтов указаны в карточках. Диапазоны суммы матчей пока остаются сценарными и не имеют подтверждённого покрытия. <a href="https://github.com/mih98967-afk/nba-season-lab-data" target="_blank" rel="noopener noreferrer">Исходники и журналы обновлений GitHub</a>.</p></details>`;
}
function renderModal(){let target=document.getElementById('modal-root');if(!MODAL){target?.remove();return;}if(!target){target=document.createElement('div');target.id='modal-root';document.body.appendChild(target);}target.className='modal';target.innerHTML=`<div class="modalpanel" role="dialog" aria-modal="true">${MODAL==='compare'?compareModal():playerModal(MODAL)}</div>`;target.onclick=e=>{if(e.target===target){MODAL=null;renderModal();}};}
function openPlayerDecision(id,task){
 if(!P[id])return showMsg('Игрок не найден в текущем каталоге');
 if(task==='replace'&&!S.roster.includes(id))return showMsg('Этот игрок не в вашем составе. Откройте его карточку для сравнения.');
 if(task==='replace'){
  UI.plannerTask='specific';UI.plannerOut=id;UI.plannerIn=null;
  UI.plannerSell=null;UI.plannerBuy=null;UI.plannerWhen=null;
  UI.quickPreview=null;UI.multiResult=null;UI.chainResult=null;
  tab='planner';
 }else if(task==='calendar'){
  UI.calendarQuick='team';UI.calendarTeamDays=14;
  UI.calendarFocusPlayer=id;tab='calendar';
 }else if(task==='players'){
  UI.marketView='candidates';UI.position=P[id].pos;
  UI.marketFocusPlayer=id;UI.marketAdvanced=false;UI.marketLimit=50;
  tab='players';
 }else return;
 MODAL=null;view();window.scrollTo({top:0,behavior:'instant'});
}
function setTab(t){const more=document.getElementById('more-menu');if(more)more.open=false;tab=t;MODAL=null;if(t==='data')UI.dataQualityOpen=false;if(t==='players'){UI.marketFocusPlayer=null;UI.position='all';}if(t==='calendar')UI.calendarFocusPlayer=null;view();window.scrollTo({top:0,behavior:'instant'});}
function showMsg(msg){notice=msg;view();}
function formTransfer(){return {out:document.getElementById('out')?.value,in_:document.getElementById('in')?.value,epoch:moscowEpoch(document.getElementById('when')?.value),sell:num(document.getElementById('sell')?.value),buy:num(document.getElementById('buy')?.value)};}
function plausibleTransfer(t){return t.out&&t.in_&&Number.isFinite(t.epoch)&&Number.isFinite(t.sell)&&Number.isFinite(t.buy);}
function addDraft(){if(S.roster.length!==10)return showMsg('Сначала сохраните вашу десятку.');const t=formTransfer();
 if(!plausibleTransfer(t))return showMsg('Для черновика укажите OUT, IN, дату и две цены.');
 const result=planResult([...S.draft,t]);if(!result.valid)return showMsg('Этот переход недопустим: '+result.errors.join(' · '));
 S.draft.push(t);UI.quickPreview=null;UI.plannerSell=null;UI.plannerBuy=null;save();view();}
function previewTransfer(){const t=formTransfer();if(!plausibleTransfer(t))return showMsg('Заполните игроков, дату и обе цены.');
 UI.plannerOut=t.out;UI.plannerIn=t.in_;UI.plannerWhen=t.epoch;UI.plannerSell=t.sell;UI.plannerBuy=t.buy;
 const test=planResult([...S.draft,t]);
 UI.quickPreview={t,valid:test.valid,errors:test.errors,warnings:test.warnings,
  gain7:test.valid&&calendarCoverage(now(),7).ok?plannedMean(S.roster,[...S.draft,t],7)-plannedMean(S.roster,S.draft,7):null,
  gain14:test.valid&&calendarCoverage(now(),14).ok?plannedMean(S.roster,[...S.draft,t],14)-plannedMean(S.roster,S.draft,14):null};
 view();}
function confirmDraft(){const v=planResult(S.draft);if(!v.valid)return showMsg('План имеет нарушения, его нельзя отметить выполненным.');
 if(S.draft.some(t=>t.epoch>now()+2*60000))return showMsg('Будущие замены нельзя отметить выполненными. Оставьте их в черновике и подтвердите после реальной операции на Sports.ru.');
 if(v.warnings.length&&!confirm('У плана есть непроверенные условия доступности карточек. Вы действительно выполнили все указанные операции на Sports.ru?'))return;
 if(!confirm('Только если вы УЖЕ провели эти замены на Sports.ru и сверили фактические цены продажи/покупки и кассу: перенести записи в историю и изменить состав в приложении?'))return;
 S.executed.push(...S.draft);S.executed.sort((a,b)=>a.epoch-b.epoch);S.roster=[...v.roster];S.cash=v.cash;S.draft=[];S.lastUpdate=new Date().toISOString();save();showMsg('Записи о подтверждённых вами трансферах сохранены. Sports.ru не изменялся.');}
function download(name,obj){const blob=new Blob([JSON.stringify(obj,null,2)],{type:'application/json;charset=utf-8'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function reconstructInitialRoster(backup){
 if(Array.isArray(backup.initialRoster)&&hardCheck(backup.initialRoster).valid)return [...backup.initialRoster];
 if(!Array.isArray(backup.roster)||!hardCheck(backup.roster).valid)return [];
 const reversed=[...backup.roster];
 for(const t of [...(backup.executed||[])].sort((a,b)=>(b.epoch||0)-(a.epoch||0))){
  const idx=reversed.indexOf(t.in_);
  if(idx<0||reversed.includes(t.out))return [];
  reversed[idx]=t.out;
 }
 return hardCheck(reversed).valid?reversed:[];
}
async function upload(file,kind){try{const text=await file.text(),o=JSON.parse(text);if(kind==='feed'){
 applyPublicFeed(o,'ручной импорт NBA JSON');showMsg('Проверенный файл NBA загружен.');}
 else{if(![4,5].includes(o.v)||!Array.isArray(o.roster)||!hardCheck(o.roster,null,0).valid)throw Error('Копия не содержит допустимую десятку');
 const uncertain=(o.executed||[]).filter(t=>t.timePrecision==='date_only'||t.epochIsPlaceholder===true).length;
 const warning=uncertain?'\n\nВ копии '+uncertain+' замен без подтверждённых часов. Состав и касса восстановятся, но точный итог NBA FP и недельная квота останутся неподтверждёнными.':'';
 if(!confirm('Заменить локальную историю, кассу и состав сохранённой копией?'+warning))return;
 const initial=reconstructInitialRoster(o);S={...defaults(),...o,v:5,initialRoster:initial};rosterSetup=blankRosterSetup();save();showMsg(initial.length===10?'Резервная копия восстановлена.'+(uncertain?' Точные часы прошлых замен не подтверждены.':''):'Состав и касса восстановлены; начальная десятка не подтверждена, поэтому исторические FP могут быть неполными.');}}
 catch(err){showMsg('Импорт не выполнен: '+err.message);}}
// Free public feed: GitHub Actions commits it to main every four hours.
// It contains common NBA stats only. Personal squads stay in Firebase Firestore.
const GITHUB_FEED='https://raw.githubusercontent.com/mih98967-afk/nba-season-lab-data/main/data/live.json';
const FEED_CACHE_KEY='nba-season-lab-validated-public-feed-v1';
function checkPublicFeed(v){
 if(!v||v.schema_version!==4||!Array.isArray(v.rows)||!Array.isArray(v.games)||
    !Array.isArray(v.schedule))throw Error('Несовместимый формат общего NBA-файла');
 if(!['live_sync','schedule_sync_only','sync_failed_using_cache'].includes(v.mode))
    throw Error('Источник не завершил обработку');
 const timestamp=Date.parse(v.updated_at_utc||'');
 if(!Number.isFinite(timestamp)||timestamp>Date.now()+3600000)throw Error('Некорректная дата обновления');
 if(!v.rows.length)throw Error('В источнике пока нет рассчитанных FP');
 const names=new Set(BASE.players.map(p=>p.id));
 const games=new Map(v.games.map(g=>[String(g.id),g]));
 const seen=new Set();
 for(const r of v.rows){
  if(!names.has(r.id)||!games.has(String(r.game_id))||games.get(String(r.game_id))?.status!=='final'||
     typeof r.fp!=='number'||!Number.isFinite(r.fp)||r.fp<-200||r.fp>250||
     !r.utc||!r.source||!r.name)
   throw Error('Непроверенная строка NBA: '+String(r?.name||r?.id||''));
  const key=String(r.game_id)+'|'+String(r.id);
  if(seen.has(key))throw Error('Дублирование игроко-матча');
  seen.add(key);
 }
 return v;
}
function applyPublicFeed(feed,origin){
 const v=checkPublicFeed(feed);
 const oldAt=Date.parse(LIVE.updated_at_utc||'')||0;
 const newAt=Date.parse(v.updated_at_utc)||0;
 if(newAt<oldAt && LIVE.rows?.length>=v.rows.length)return false;
 // Never replace a verified set of game rows with an empty or smaller partial response.
 if((LIVE.rows?.length||0)>v.rows.length&&newAt<=oldAt)return false;
 LIVE=v;publicFeedValidated=true;UI.todayResult=null;UI.todayCalculatedAt=null;UI.todayAutoAttempt=null;UI.chainResult=null;UI.multiResult=null;UI.multiCalculatedAt=null;UI.budgetResult=null;liveSource=origin;onlineError='';
 try{const str=JSON.stringify(v);if(str.length<3_300_000)localStorage.setItem(FEED_CACHE_KEY,str);}catch{}
 view();return true;
}
function restorePublicCache(){
 try{const raw=localStorage.getItem(FEED_CACHE_KEY);if(!raw)return false;
  return applyPublicFeed(JSON.parse(raw),'сохранённый проверенный срез');
 }catch{return false;}
}
async function loadFeed(){
 if(location.protocol==='file:')return;
 const src=GITHUB_FEED+'?v='+Math.floor(Date.now()/300000);
 try{
  const response=await fetch(src,{cache:'no-store',mode:'cors'});
  if(!response.ok)throw Error('GitHub HTTP '+response.status);
  const data=await response.json();
  if(!applyPublicFeed(data,'GitHub Actions · NBA / ESPN')){
   onlineError='Новый срез старее сохранённого; данные не заменены';view();
  }
 }catch(e){
  onlineError='Не удалось получить новые данные из GitHub: '+String(e.message||e).slice(0,125);
  const cached=restorePublicCache();
  try{const response=await fetch('data/live.json',{cache:'no-store'});if(response.ok)applyPublicFeed(await response.json(),'проверенный срез полного релиза');}catch{}
  if(!cached&&!publicFeedValidated)liveSource='начальный срез сайта';
  onlineError='Не удалось получить новые данные из GitHub: '+String(e.message||e).slice(0,125);
  view();
 }
}
async function remoteRefresh(){
 await Promise.all([loadFeed(),loadCalendar(),loadOfficialStatus(),loadScientificTools()]);
 if(onlineError)showMsg(onlineError+'. Попробуйте позже; состав и трансферы сохранены.');
 else showMsg('Проверка GitHub завершена. '+currentStatus()+'.');
}
// Event delegation for navigation, comparisons and roster ledger.
document.addEventListener('click',e=>{const el=e.target.closest('[data-action],[data-tabto],[data-player],[data-compare],[data-uncompare],[data-remove-draft],[data-price-reset],[data-shortlist],[data-chain-apply],[data-multi-apply],[data-budget-apply],[data-journal-freeze],[data-planner-task],[data-planner-tool],[data-team-view],[data-roster-forecast-days],[data-market-view],[data-calendar-quick],[data-team-days],[data-status-scope],[data-player-intent],[data-clear-intent],[data-difficulty-days],[data-model-choice]');if(!el)return;
 if(el.dataset.playerIntent){openPlayerDecision(el.dataset.intentPlayer,el.dataset.playerIntent);return;}
 if(el.dataset.clearIntent){if(el.dataset.clearIntent==='players'){UI.marketFocusPlayer=null;UI.position='all';}if(el.dataset.clearIntent==='calendar')UI.calendarFocusPlayer=null;view();return;}
 if(el.dataset.tabto){setTab(el.dataset.tabto);return;}
 if(el.dataset.teamView){UI.teamView=el.dataset.teamView==='list'?'list':'court';view();return;}
 if(el.dataset.rosterForecastDays){const d=Number(el.dataset.rosterForecastDays);if([3,7,14,21].includes(d)){UI.teamForecastDays=d;view();}return;}
 if(el.dataset.marketView){UI.marketView=el.dataset.marketView;UI.marketLimit=50;view();return;}
 if(el.dataset.calendarQuick){UI.calendarQuick=['full','difficulty'].includes(el.dataset.calendarQuick)?el.dataset.calendarQuick:'team';view();return;}
 if(el.dataset.difficultyDays){UI.difficultyDays=Number(el.dataset.difficultyDays);view();return;}
 if(el.dataset.modelChoice){S.modelMode=el.dataset.modelChoice;save();view();return;}
 if(el.dataset.teamDays){UI.calendarTeamDays=Number(el.dataset.teamDays);view();return;}
 if(el.dataset.statusScope){UI.statusScope=el.dataset.statusScope==='all'?'all':'mine';view();return;}
 if(el.dataset.plannerTask){UI.plannerTask=el.dataset.plannerTask;UI.plannerTaskListOpen=false;UI.plannerSequenceTool='none';UI.quickPreview=null;UI.retroOpen=UI.plannerTask==='record';view();document.getElementById('planner-task')?.scrollIntoView({block:'start',behavior:'instant'});return;}
 if(el.dataset.plannerTool){UI.plannerSequenceTool=el.dataset.plannerTool;view();return;}

 if(el.dataset.player){MODAL=el.dataset.player;renderModal();return;}
 if(el.dataset.compare){const id=el.dataset.compare;if(UI.compare.includes(id))UI.compare=UI.compare.filter(x=>x!==id);else if(UI.compare.length<4)UI.compare.push(id);else return showMsg('Можно сравнивать максимум четырёх игроков.');view();return;}
 if(el.dataset.uncompare){UI.compare=UI.compare.filter(id=>id!==el.dataset.uncompare);view();return;}
 if(el.dataset.chainApply!==undefined){applyChain(Number(el.dataset.chainApply));return;}
 if(el.dataset.journalFreeze!==undefined){freezeMultiDecision(Number(el.dataset.journalFreeze));return;}
 if(el.dataset.multiApply!==undefined){applyMulti(Number(el.dataset.multiApply));return;}
 if(el.dataset.budgetApply!==undefined){applyBudget(Number(el.dataset.budgetApply));return;}
 if(el.dataset.shortlist){UI.plannerTask='specific';UI.plannerIn=el.dataset.shortlist;UI.plannerBuy=null;UI.quickPreview=null;view();document.getElementById('planner-manual')?.scrollIntoView({block:'start',behavior:'smooth'});return;}
 if(el.dataset.removeDraft!==undefined){S.draft.splice(Number(el.dataset.removeDraft),1);save();view();return;}
 if(el.dataset.priceReset){delete S.prices[el.dataset.priceReset];if(S.priceManualReference)delete S.priceManualReference[el.dataset.priceReset];save();view();return;}
 switch(el.dataset.action){case 'sports-reference-clear':try{clearSportsReference();}catch(e){showMsg('Не удалось удалить срез');}break;case 'data-quality-open':UI.dataQualityOpen=true;view();window.scrollTo({top:0,behavior:'instant'});break;case 'data-quality-back':UI.dataQualityOpen=false;view();window.scrollTo({top:0,behavior:'instant'});break;case 'today-fp-games':UI.todayFPMode='games';view();break;case 'today-fp-week':UI.todayFPMode='week';view();break;case 'verified-short-window':{const days=verifiedShortDaysV629();if(!days){showMsg('Нет полностью подтверждённого короткого периода.');break;}UI.marketPeriod='days';UI.marketDays=days;UI.marketLimit=50;if(tab==='players'){view();}else{UI.marketView=S.roster.length===10?'mine':'all';setTab('players');}break;}case 'difficulty-toggle-more':UI.difficultyShowAll=!UI.difficultyShowAll;view();break;case 'open-difficulty':UI.calendarQuick='difficulty';tab='calendar';view();window.scrollTo({top:0,behavior:'instant'});break;case 'market-review-best':{
  const r=tab==='today'?freshDecision(UI.todayResult,UI.todayCalculatedAt,7):
    tab==='planner'?currentMultiV629():null;
  const candidate=r?.routes?.[0]?.moves?.[0]||null;
  if(!candidate)return showMsg('Сценарий устарел или его данные изменились. Сначала обновите сравнение, не переносите старые цены.');
  UI.plannerTask='specific';UI.plannerOut=candidate.out;UI.plannerIn=candidate.in_;
  UI.plannerWhen=candidate.epoch;UI.plannerSell=candidate.sell;UI.plannerBuy=candidate.buy;
  UI.plannerManualOpen=true;tab='planner';view();
  document.getElementById('price-evidence-card')?.scrollIntoView?.({block:'start'});break;
 }case 'planner-task-toggle':UI.plannerTaskListOpen=!UI.plannerTaskListOpen;view();break;case 'today-review':{UI.plannerTask='advice';UI.multiDays=7;UI.multiFocus='all';
  const cached=freshDecision(UI.todayResult,UI.todayCalculatedAt,7);
  if(cached){UI.multiResult=cached;UI.multiCalculatedAt=UI.todayCalculatedAt;UI.plannerWhen=cached.start;tab='planner';view();}
  else{UI.plannerWhen=null;tab='planner';view();calculateMulti();}break;}case 'sports-check-toggle':UI.sportsOpen=!UI.sportsOpen;view();break;case 'sports-check-run':sportsCheckRun();break;case 'owner-checkpoint-save':ownerCheckpointSave();break;case 'owner-checkpoint-delete':ownerCheckpointDelete(el.dataset.day||'');break;case 'owner-reconcile-export':ownerReconciliationExport();break;case 'owner-economics-export':ownerEconomicsExport();break;case 'today-freeze-best':freezeTodayDecision('best');break;case 'today-freeze-keep':freezeTodayDecision('keep');break;case 'today-evidence-export':ownerEconomicsExport();break;case 'journal-evidence-export':decisionJournalEvidenceExport();break;case 'journal-credit-save':decisionJournalCreditAction('save');break;case 'journal-credit-export':decisionJournalCreditAction('export');break;case 'journal-credit-clear':decisionJournalCreditAction('clear');break;case 'journal-credit-page-prev':creditReviewPage(-1);break;case 'journal-credit-page-next':creditReviewPage(1);break;case 'dismiss':notice='';view();break;case 'create-roster':createRoster();break;case 'snapshot-quota-save':saveSnapshotQuotaV629();break;case 'reset-roster':resetRoster();break;case 'close-modal':MODAL=null;renderModal();break;case 'compare':if(UI.compare.length>=2){MODAL='compare';renderModal();}else showMsg('Выберите хотя бы двух игроков.');break;case 'cal-prev-tours':UI.calendarTour=Math.max(1,(UI.calendarTour||window.NBACalendarTours.tourNumber(now()))-UI.calendarTourCount);view();break;case 'cal-next-tours':UI.calendarTour=Math.min(Math.max(1,window.NBACalendarTours.seasonTourCount()-UI.calendarTourCount+1),(UI.calendarTour||window.NBACalendarTours.tourNumber(now()))+UI.calendarTourCount);view();break;case 'cal-current-tours':UI.calendarTour=window.NBACalendarTours.tourNumber(now());view();break;case 'cal-prev-window':{const T=window.NBACalendarTours,n=Math.min(UI.calendarDays,T.daysBetween(T.FIRST_DATE,UI.calendarStart));UI.calendarStart=T.addDays(UI.calendarStart,-n);UI.calendarEnd=T.addDays(UI.calendarStart,UI.calendarDays-1);view();break;}case 'cal-next-window':{const T=window.NBACalendarTours,n=Math.min(UI.calendarDays,T.daysBetween(UI.calendarEnd,T.LAST_DATE));UI.calendarStart=T.addDays(UI.calendarStart,n);UI.calendarEnd=T.addDays(UI.calendarStart,UI.calendarDays-1);view();break;}case 'market-advanced':UI.marketAdvanced=!UI.marketAdvanced;view();break;case 'market-more':UI.marketLimit=Math.min(BASE.players.length,UI.marketLimit+50);view();break;case 'planner-advanced-toggle':UI.plannerAdvanced=!UI.plannerAdvanced;view();break;case 'planner-detail-toggle':UI.plannerDetail=!UI.plannerDetail;view();break;case 'planner-manual-toggle':UI.plannerManualOpen=!UI.plannerManualOpen;view();break;case 'multi-options-toggle':UI.multiOptions=!UI.multiOptions;view();break;case 'calculate-chains':calculateChains();break;case 'cup-preview-safe':calculateCupPreviewV629('safe');break;case 'cup-preview-assigned':calculateCupPreviewV629('assigned');break;case 'calculate-multi':calculateMulti();break;case 'calculate-budget':calculateBudget();break;case 'retro-toggle':UI.retroOpen=!UI.retroOpen;UI.retroPreview=null;view();break;case 'retro-add':UI.retroRows.push(retroBlank());UI.retroPreview=null;view();break;case 'retro-remove':if(UI.retroRows.length>1){UI.retroRows.splice(Number(el.dataset.idx),1);UI.retroPreview=null;view();}break;case 'retro-preview':retroPreviewHistory();break;case 'retro-save':retroCommitHistory();break;case 'add-draft':addDraft();break;case 'preview-transfer':previewTransfer();break;case 'clear-draft':S.draft=[];save();view();break;case 'confirm-draft':confirmDraft();break;case 'refresh':remoteRefresh();break;case 'history-more':UI.histLimit=Math.min(10000,UI.histLimit+100);view();break;case 'retry-history':{const pid=UI.playerId||S.roster[0];if(HISTORY_INDEX){const file=HISTORY_INDEX.player_shards?.[pid];if(file)HISTORY_SHARD_ERRORS.delete(file);scheduleHistory(pid);}else loadAux();break;}case 'journal-export':decisionJournalExport();break;case 'journal-clear':decisionJournalClear();break;case 'price-proof-save':privatePriceCapture();break;case 'price-proof-export':privatePriceExport();break;case 'price-proof-delete':privatePriceDelete();break;case 'export-state':download('nba-season-lab-backup.json',S);break;case 'set-cash':{const val=num(document.getElementById('cash')?.value);if(!Number.isFinite(val)||val<0)return showMsg('Некорректная касса');S.cash=val;save();view();break;}}});
document.getElementById('navigation').addEventListener('click',e=>{const b=e.target.closest('button[data-tab]');if(b)setTab(b.dataset.tab);});
document.addEventListener('change',e=>{const el=e.target;
 if(el.id==='sports-reference-file'){const file=el.files?.[0];if(!file)return;if(file.size>3000000)return showMsg('Срез слишком большой');
  file.text().then(t=>importSportsReference(JSON.parse(t))).catch(()=>showMsg('Срез не принят: проверьте формат и каталог. Старые данные сохранены.'));return;}
if(!el)return;
 if(rememberRosterSetupV629(el)){if(el.id==='roster-mode')view();else updateRosterSetupSummaryV629();return;}
 if(el.id==='credit-review-snapshot'){
  if(UI.creditDirty&&!confirm('Есть несохранённые ручные FP. Сменить решение и отбросить их?')){
   el.value=creditReviewSelection().entry?.captured_at_utc||'';return;
  }
  const available=creditReviewSelection().available;
  if(!available.some(x=>x.captured_at_utc===el.value))return;
  UI.creditDecisionAt=el.value;UI.creditPage=0;UI.creditDirty=false;UI.creditPanelOpen=true;UI.journalPanelOpen=true;
  view();return;
 }
 if(el.dataset.creditStatus!==undefined){UI.creditDirty=true;return;}
 if(el.dataset.historyField!==undefined){const i=Number(el.dataset.historyIndex),field=el.dataset.historyField;
  if(Number.isInteger(i)&&UI.retroRows[i]&&['when','out','in_','sell','buy'].includes(field)){
   UI.retroRows[i][field]=el.value;
   if(field==='out')UI.retroRows[i].in_='';
   UI.retroPreview=null;view();
  }return;
 }
 if(el.id==='price-proof-file'&&el.files?.[0])return privatePriceImport(el.files[0]);if(el.id==='feedfile'&&el.files?.[0])return upload(el.files[0],'feed');if(el.id==='backupfile'&&el.files?.[0])return upload(el.files[0],'backup');
 if(el.id==='medical'){S.medical[el.dataset.id]=el.value;save();view();return;}
 if(el.classList.contains('teamedit')){if(!S.teamOverrides)S.teamOverrides={};if(el.value==='auto')delete S.teamOverrides[el.dataset.teamId];else if(CLUBS[el.value])S.teamOverrides[el.dataset.teamId]=el.value;save();view();return;}
 if(el.classList.contains('priceedit')){const v=num(el.value);if(Number.isSafeInteger(v)&&v>0&&v<=20000){S.prices[el.dataset.priceId]=v;S.priceManualReference={...(S.priceManualReference||{}),[el.dataset.priceId]:SPORTS_REFERENCE?.source_sha256||null};}else return showMsg('Введите целую положительную цену до 20 000.');save();view();return;}
 if(el.id==='market-period'){UI.marketPeriod=['preset','days','dates'].includes(el.value)?el.value:'preset';if(UI.marketPeriod==='dates'&&!UI.marketFrom){UI.marketFrom=marketISO(now());UI.marketTo=marketISO(now()+6*MARKET_DAY);}UI.marketLimit=50;view();return;}
 if(el.id==='market-days'){const n=Number(el.value);if(!Number.isInteger(n)||n<1||n>28)return showMsg('Период: целое число дней от 1 до 28');UI.marketDays=n;UI.marketLimit=50;view();return;}
 if(el.id==='market-from'||el.id==='market-to'){if(!Number.isFinite(marketMidnight(el.value)))return showMsg('Некорректная дата');if(el.id==='market-from')UI.marketFrom=el.value;else UI.marketTo=el.value;UI.marketLimit=50;view();return;}
 if(/^market-week-[012]$/.test(el.id)){const i=Number(el.id.slice(-1)),value=el.value;if(value!=='any'&&!/^(eq:[0-6]|min:[1-6])$/.test(value))return;UI.marketWeekFilters[i]=value;UI.marketLimit=50;view();return;}
 if(el.id==='hist-player'){UI.playerId=el.value;UI.histSeason='all';UI.histOpponent='all';UI.histLimit=25;view();return;}if(el.id==='hist-season'){UI.histSeason=el.value;UI.histLimit=25;view();return;}if(el.id==='hist-opponent'){UI.histOpponent=el.value;UI.histLimit=25;view();return;}if(el.id==='hist-limit'){UI.histLimit=Number(el.value);view();return;}if(el.id==='pos'){UI.position=el.value;UI.marketLimit=50;view();return;}if(el.id==='club'){UI.club=el.value;UI.marketLimit=50;view();return;}if(el.id==='sort'){UI.sort=el.value;UI.marketLimit=50;view();return;}if(el.id==='window'){UI.window=Number(el.value);UI.marketLimit=50;view();return;}
 if(el.id==='cal-view'){UI.calendarMode=el.value==='window'?'window':'tours';view();return;}if(el.id==='cal-tour-first'){UI.calendarTour=Number(el.value);view();return;}if(el.id==='cal-tour-count'){UI.calendarTourCount=Number(el.value);view();return;}if(el.id==='cal-tour-sort'){UI.calendarTourSort=el.value;view();return;}
 if(el.id==='cal-start'){const T=window.NBACalendarTours;const key=el.value;if(key<T.FIRST_DATE||key>T.LAST_DATE)return showMsg('Дата вне регулярного сезона');UI.calendarStart=key;UI.calendarDays=clamp(UI.calendarDays,1,T.daysBetween(key,T.LAST_DATE)+1);UI.calendarEnd=T.addDays(key,UI.calendarDays-1);view();return;}
 if(el.id==='cal-end'){const T=window.NBACalendarTours;const days=T.daysBetween(UI.calendarStart,el.value)+1;if(days<1||days>T.MAX_WINDOW_DAYS||el.value>T.LAST_DATE)return showMsg('Неверный диапазон дат');UI.calendarEnd=el.value;UI.calendarDays=days;view();return;}
 if(el.id==='cal-days'){const T=window.NBACalendarTours;const d=Number(el.value);if(!Number.isInteger(d)||d<1||d>T.MAX_WINDOW_DAYS)return showMsg('Укажи целое число дней от 1 до '+T.MAX_WINDOW_DAYS);UI.calendarDays=Math.min(d,T.daysBetween(UI.calendarStart,T.LAST_DATE)+1);UI.calendarEnd=T.addDays(UI.calendarStart,UI.calendarDays-1);view();return;}if(el.id==='cal-own'){UI.calendarOwn=el.checked;view();return;}
 if(el.id==='budget-when'){UI.plannerWhen=moscowEpoch(el.value);UI.budgetResult=null;UI.quickPreview=null;view();return;}
 if(el.id==='budget-position'){UI.budgetPosition=el.value;UI.budgetTarget=null;UI.budgetOut='auto';UI.budgetBuy=null;UI.budgetResult=null;view();return;}
 if(el.id==='budget-target'){UI.budgetTarget=el.value||null;UI.budgetOut='auto';UI.budgetBuy=null;UI.budgetResult=null;view();return;}
 if(el.id==='budget-out'){UI.budgetOut=el.value;UI.budgetResult=null;view();return;}
 if(el.id==='budget-buy'){UI.budgetBuy=num(el.value);UI.budgetResult=null;view();return;}
 if(el.id==='budget-days'){UI.budgetDays=Number(el.value);UI.budgetResult=null;view();return;}
 if(el.id==='budget-moves'){UI.budgetMoves=Number(el.value);UI.budgetResult=null;view();return;}
 if(el.id==='budget-penalty'){UI.budgetPenalty=Number(el.value);UI.budgetResult=null;view();return;}
 if(el.id==='multi-when'){UI.plannerWhen=moscowEpoch(el.value);UI.multiResult=null;view();return;}
 if(el.id==='multi-days'){UI.multiDays=Number(el.value);UI.multiResult=null;view();return;}
 if(el.id==='multi-penalty'){UI.multiPenalty=Number(el.value);UI.multiResult=null;view();return;}
 if(el.id==='multi-moves'){UI.multiMoves=Number(el.value);UI.multiResult=null;view();return;}
 if(el.id==='multi-focus'){UI.multiFocus=el.value;UI.multiResult=null;view();return;}
 if(el.id==='chain-days'){UI.chainDays=Number(el.value);UI.chainResult=null;view();return;}
 if(el.id==='chain-penalty'){UI.chainPenalty=Number(el.value);UI.chainResult=null;view();return;}
 if(el.id==='out'){UI.multiResult=null;UI.chainResult=null;UI.plannerOut=el.value;UI.plannerIn=null;UI.plannerSell=null;UI.plannerBuy=null;UI.quickPreview=null;view();return;}
 if(el.id==='in'){UI.plannerIn=el.value;UI.plannerBuy=null;UI.quickPreview=null;root.querySelector('#buy').value=prices(el.value);return;}
 if(el.id==='when'){UI.multiResult=null;UI.chainResult=null;UI.plannerWhen=moscowEpoch(el.value);UI.quickPreview=null;view();return;}
 if(el.id==='sell'){UI.multiResult=null;UI.chainResult=null;UI.plannerSell=num(el.value);UI.quickPreview=null;return;}
 if(el.id==='buy'){UI.multiResult=null;UI.chainResult=null;UI.plannerBuy=num(el.value);UI.quickPreview=null;return;}
 if(el.id==='risk-mode'){S.riskMode=el.value;save();view();return;}
 if(el.id==='difficulty-position'){UI.difficultyPosition=el.value;view();return;}
 if(el.id==='difficulty-sort'){UI.difficultySort=el.value;view();return;}
 if(el.id==='difficulty-owned'){UI.difficultyOwned=el.checked;view();return;}
 if(el.id==='model-mode'){S.modelMode=el.value;save();view();if(S.modelMode==='validated')prefetchPlannerHistory();return;}
 });
let searchTimer;document.addEventListener('input',e=>{
 if(rememberRosterSetupV629(e.target)){updateRosterSetupSummaryV629();return;}
 if(e.target?.dataset?.creditFp!==undefined||e.target?.dataset?.creditSource!==undefined){UI.creditDirty=true;return;}
 const fieldKey={'sports-fp':'fp','sports-cash':'cash','sports-remaining':'remaining'}[e.target.id];
 if(fieldKey){UI.sportsInputs[fieldKey]=e.target.value;UI.sportsResult=null;
  document.querySelector('.sports-check-result')?.remove();return;}
 if(e.target.id==='search'){UI.search=e.target.value;UI.marketLimit=50;clearTimeout(searchTimer);searchTimer=setTimeout(()=>{const field=document.activeElement===e.target;const cursor=e.target.selectionStart;view();const n=document.getElementById('search');if(field&&n){n.focus();n.setSelectionRange(cursor,cursor);}},180);}});
document.addEventListener('toggle',e=>{
 if(e.target?.classList?.contains('journal-credit-review'))UI.creditPanelOpen=e.target.open;
 if(e.target?.classList?.contains('planner-journal'))UI.journalPanelOpen=e.target.open;
},true);
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&MODAL){MODAL=null;renderModal();}});
window.PythosNBA={base:BASE,importSportsReference,clearSportsReference,sportsPriceInfo,getSportsReference:()=>SPORTS_REFERENCE,getState:()=>JSON.parse(JSON.stringify(S)),getFeed:()=>LIVE,getFeedSource:()=>liveSource,getFeedError:()=>onlineError,validateFeed:checkPublicFeed,refreshFeed:loadFeed,score:(s,home,win)=>{const minutes=Number(s.min)||0;if(!minutes)return 0;return s.pts+s.reb+s.ast+s.stl+s.blk+s.fgm+s.ftm-s.fga-s.fta-s.pf-2*s.tov+(minutes>=10?2:1)+(win?(home?2:3):(home?-3:-2));},check:hardCheck,planCheck:planResult,setState:x=>{S=x;save();view();},updateFeed:x=>{LIVE=x;publicFeedValidated=false;UI.multiResult=null;UI.multiCalculatedAt=null;view();},preview:plannedMean,planWorlds,modelSignal:id=>validatedModelSignal(P[id]),estimate:(id,g)=>learnedMean(P[id],g),modelReport:()=>MODEL_V2,pPlay:(id,g)=>P[id]?probability(P[id],g):NaN,officialGame:(id,g)=>P[id]?verifiedOfficialForGame(P[id],g):null};


function nbaSeasons(pid){return (NBA_HISTORY?.players?.[pid]||[]).filter(h=>!(WRONG_HISTORY_SEASONS[pid]||[]).includes(h.season));}
function historyAvailable(pid){return !!HISTORY_INDEX?.player_shards?.[pid];}
function scheduleHistory(pid){if(!pid||!historyAvailable(pid)||nbaSeasons(pid).length)return;
 const file=HISTORY_INDEX.player_shards[pid];
 if(HISTORY_LOADED_SHARDS.has(file)||HISTORY_FETCHING_SHARDS.has(file))return;
 const priorError=HISTORY_SHARD_ERRORS.get(file);if(priorError&&Date.now()-priorError.at<600000)return;
 HISTORY_FETCHING_SHARDS.add(file);
 fetch(GITHUB_PUBLIC_DATA+'history/'+file+'?v='+encodeURIComponent(HISTORY_INDEX.version),{mode:'cors',cache:'force-cache'}).then(r=>{if(!r.ok)throw Error('HTTP '+r.status);return r.json()}).then(d=>{if(d.schema_version!==1||d.status!=='complete'||d.version!==HISTORY_INDEX.version||!d.players?.[pid])throw Error('Некорректный файл истории');
 NBA_HISTORY.players={...NBA_HISTORY.players,...d.players};HISTORY_LOADED_SHARDS.add(file);HISTORY_SHARD_ERRORS.delete(file);HISTORY_STATUS='Готово';view();}).catch(e=>{HISTORY_STATUS='Не удалось загрузить историю: '+String(e.message||e).slice(0,90);HISTORY_SHARD_ERRORS.set(file,{message:String(e.message||e),at:Date.now()});view();}).finally(()=>HISTORY_FETCHING_SHARDS.delete(file));}
function rosterNews(pid){return (TG_NEWS?.events||[]).filter(n=>(n.player_ids||[]).includes(pid)&&(!n.published_at||Date.now()-Date.parse(n.published_at)<12*86400000));}
function officialForPlayers(ids){
 const lib=window.NBAOfficialStatus;
 return lib?.select(OFFICIAL_FEED,ids,P,now(),72)||[];
}
function officialForRoster(){return officialForPlayers(S.roster);}
function officialCard(e){
 const dangerous=window.NBAOfficialStatus.isHighRisk(e.status);
 return `<div class="lined"><div class="horizontal"><b>${esc(e.playerName)}</b><span class="pill ${dangerous?'warn':''}">${esc(window.NBAOfficialStatus.translate(e.status))}</span></div>
  <div class="small">${esc(e.away)} @ ${esc(e.home)} · матч ${esc(dateText(e.tipoffEpoch))} МСК · отчёт ${esc(dateText(e.reportEpoch))} · получено ${esc(dateText(e.firstSeenEpoch))}${e.stale?' · снимок старше 12 ч':''}</div>
  <a href="${esc(e.sourceUrl)}" rel="noopener noreferrer" target="_blank">Официальный PDF NBA</a></div>`;
}
function rosterWarnings(){
 const official=officialForRoster(),alerts=S.roster.flatMap(id=>rosterNews(id).slice(0,1).map(e=>({id,...e})));
 if(!official.length&&!alerts.length)return '';
 const officialHtml=official.length?`<div class="titledetail"><h2>Официальные статусы NBA · ${official.length}</h2><span class="pill">По конкретным ближайшим матчам</span></div>${official.slice(0,8).map(officialCard).join('')}`:'';
 const telegramHtml=alerts.length?`<div class="titledetail" style="margin-top:${official.length?'15':'0'}px"><h2>Telegram · ${alerts.length} сигналов</h2><span class="pill warn">Не подтверждено</span></div>${alerts.slice(0,5).map(x=>`<div class="lined"><div class="horizontal"><b>${esc(P[x.id]?.name)}</b><span class="small">${esc(x.published_at?dateText(x.published_at):'Дата не определена')}</span></div><p class="small">${esc(x.text)}</p><a target="_blank" rel="noopener noreferrer" href="${esc(x.url)}">Исходный пост</a></div>`).join('')}`:'';
 return `<div class="card official-evidence" style="margin-bottom:16px"><div class="small">ИСТОЧНИКИ ДОСТУПНОСТИ · ТОЛЬКО ИНФОРМАЦИЯ, НЕ ПРОГНОЗ</div>${officialHtml}${telegramHtml}<p class="small">Отсутствие статуса не означает здоровье или участие. Даже статус Available не гарантирует выход. Только точно сопоставленный свежий NBA OUT даёт нулевой прогноз на указанный матч; прочие статусы — предупреждения, не подтверждённые вероятности.</p></div>`;
}
function blankRosterSetup(){return {mode:'current',slots:Array(10).fill(''),cash:'',quota:'',start:'2026-10-20T19:00',error:''};}
function setupCashV629(value){
 if(typeof value!=='string'&&typeof value!=='number')return null;
 const s=String(value).trim().replace(/[\s\u00a0\u202f]/g,'').replace(',','.');
 if(!/^\d+(?:\.\d{1,2})?$/.test(s))return null;
 const n=Number(s);return Number.isFinite(n)&&n>=0?n:null;
}
function validateRosterSetupV629(form,tick,check,budget,parseDate){
 const ids=Array.isArray(form.slots)?form.slots.filter(Boolean):[];
 const validation=check(ids),errors=[...validation.errors],current=form.mode==='current';
 if(!['current','start'].includes(form.mode))errors.push('Неверный режим состава');
 let epoch=tick,cash,openingQuota=null;
 if(current){
  cash=setupCashV629(form.cash);
  if(cash===null)errors.push('Укажи свободную кассу со Sports.ru (можно 0)');
  if(!/^[0-3]$/.test(String(form.quota??'')))errors.push('Укажи, сколько замен осталось на Sports.ru (0–3)');
  else openingQuota={epoch:tick,remaining:Number(form.quota)};
 }else{
  epoch=parseDate(form.start);cash=budget-validation.sum;
  if(!Number.isFinite(validation.sum))errors.push('Стартовая цена неизвестна. Используй перенос текущего состава.');
  if(validation.sum>budget)errors.push('Превышен стартовый бюджет: '+validation.sum+' / '+budget+'. Выбор игроков сохранён.');
  if(!Number.isFinite(epoch)||epoch>tick)errors.push('Дата исходного состава должна быть не позднее текущего момента');
 }
 if(!Number.isFinite(tick)||!Number.isFinite(epoch)||!Number.isFinite(cash)||cash<0){
  if(!errors.length)errors.push('Неверная касса или дата');
 }
 return {valid:!errors.length,errors,ids,epoch,cash,openingQuota,rosterOrigin:current?'current_snapshot':'season_start'};
}
function rememberRosterSetupV629(el){
 if(!el||S.roster?.length)return false;
 if(el.id==='roster-mode'){const mode=el.value==='start'?'start':'current';if(rosterSetup.mode!==mode)rosterSetup.error='';rosterSetup.mode=mode;return true;}
 if(el.dataset?.rosterIndex!==undefined){
  const i=Number(el.dataset.rosterIndex);if(Number.isInteger(i)&&i>=0&&i<10){if(rosterSetup.slots[i]!==el.value)rosterSetup.error='';rosterSetup.slots[i]=el.value;}
  return true;
 }
 const field={'roster-cash':'cash','roster-quota':'quota','roster-start':'start'}[el.id];
 if(field){if(rosterSetup[field]!==el.value)rosterSetup.error='';rosterSetup[field]=el.value;return true;}
 return false;
}
function rosterSetupSummaryV629(){
 const ids=rosterSetup.slots.filter(id=>P[id]),current=rosterSetup.mode==='current';
 const value=ids.reduce((n,id)=>{const v=current?prices(id):P[id].start_price;return n+(Number.isFinite(v)?v:NaN);},0);
 const total=Number.isFinite(value)?round(value):'н/д';
 return current?'Выбрано '+ids.length+'/10 · ориентир стоимости '+total+' · без стартового лимита':
  'Выбрано '+ids.length+'/10 · стартовая стоимость '+total+' / '+round(BASE.budget)+(value>BASE.budget?' · превышен бюджет':'');
}
function updateRosterSetupSummaryV629(){
 const target=document.getElementById('roster-setup-summary');if(target)target.textContent=rosterSetupSummaryV629();
 const error=document.getElementById('roster-setup-error');if(error){error.textContent=rosterSetup.error;error.hidden=!rosterSetup.error;}
}
function onboarding(){
 const current=rosterSetup.mode==='current';
 const selectFor=(pos,n,i)=>`<label>${pos} · ${n+1}<select data-roster-slot="${pos}" data-roster-index="${i}"><option value="">Выберите игрока</option>${BASE.players.filter(p=>p.pos===pos&&(current||Number.isFinite(p.start_price))).sort((a,b)=>a.name.localeCompare(b.name,'ru')).map(p=>`<option value="${esc(p.id)}" ${rosterSetup.slots[i]===p.id?'selected':''}>${esc(p.name)} · ${esc(p.team)} · ${current?'≈ ':''}${Number.isFinite(current?prices(p.id):p.start_price)?round(current?prices(p.id):p.start_price):'н/д'}</option>`).join('')}</select></label>`;
 return header('Начало','Моя команда','Перенеси свою десятку из Sports.ru. Не нужно создавать команду заново.')+
 `<div class="grid columns roster-setup-layout"><section class="card roster-setup"><h2>Добавить состав</h2>
 <div class="formgrid roster-setup-mode"><label for="roster-mode">Что ты хочешь сделать?<select id="roster-mode"><option value="current" ${current?'selected':''}>Перенести мой текущий состав</option><option value="start" ${current?'':'selected'}>Внести стартовый состав сезона</option></select></label></div>
 <p class="small">${current?'Уже играешь в сезоне? Стоимость может быть любой. Укажи десять игроков, реальную свободную кассу и оставшиеся замены. Историю до переноса добавлять не нужно.':'По два игрока каждой позиции, максимум два из клуба. Стартовый бюджет '+round(BASE.budget)+'; исторический учёт начнётся с указанной даты.'}</p>
 <div class="roster-setup-summary" id="roster-setup-summary" role="status">${esc(rosterSetupSummaryV629())}</div>
 <div class="formgrid roster-setup-slots">${POS.map((pos,i)=>selectFor(pos,0,i*2)+selectFor(pos,1,i*2+1)).join('')}</div>
 <div class="formgrid roster-setup-money">${current?`<label>Свободная касса на Sports.ru<input id="roster-cash" inputmode="decimal" type="text" placeholder="Например, 1250" value="${esc(rosterSetup.cash)}"></label><label>Осталось замен на этой неделе<select id="roster-quota"><option value="">Выбери 0–3</option>${[0,1,2,3].map(n=>`<option value="${n}" ${rosterSetup.quota===String(n)?'selected':''}>${n}</option>`).join('')}</select></label>`:`<label>Дата исходного состава, МСК<input id="roster-start" type="datetime-local" value="${esc(rosterSetup.start)}"></label>`}</div>
 <div class="toolbar"><button type="button" class="primary" data-action="create-roster">${current?'Перенести мою команду':'Сохранить стартовый состав'}</button></div>
 <div class="info warning roster-setup-error" id="roster-setup-error" role="alert" ${rosterSetup.error?'':'hidden'}>${esc(rosterSetup.error)}</div>
 <p class="small">Десять разных игроков, по два на позицию, не больше двух из клуба. При ошибке заполненная форма сохраняется. Текущие цены ориентировочные, их можно уточнить позже.</p></section>
 <aside class="card"><h2>Что будет дальше</h2><p>Сразу появятся календарь, прогнозы и планировщик замен.</p><p>При переносе учёт начинается с момента сохранения. Прошлые очки можно отдельно записать на странице «Команда».</p><p>Без входа состав сохраняется в этом браузере. Облачный аккаунт нужен только для синхронизации между устройствами.</p><button class="button" data-tabto="account">Моя учётная запись</button></aside></div>`;
}
function createRoster(){
 if(S.roster?.length)return showMsg('Состав уже сохранён. Ничего не перезаписано.');
 for(const el of document.querySelectorAll('[data-roster-slot]'))rememberRosterSetupV629(el);
 for(const id of ['roster-mode','roster-cash','roster-quota','roster-start'])rememberRosterSetupV629(document.getElementById(id));
 const v=validateRosterSetupV629(rosterSetup,now(),hardCheck,BASE.budget,moscowEpoch);
 if(!v.valid){rosterSetup.error=v.errors.join('; ');view();document.getElementById('roster-setup-error')?.scrollIntoView?.({block:'nearest'});return;}
 if(!confirm(v.rosterOrigin==='current_snapshot'?'Перенести текущий состав, кассу и остаток замен? История до этой минуты не будет восстановлена.':'Сохранить десятку как исходный состав сезона?'))return;
 S={...defaults(),roster:v.ids,initialRoster:[...v.ids],initialEpoch:v.epoch,cash:v.cash,rosterOrigin:v.rosterOrigin,openingQuota:v.openingQuota};
 rosterSetup=blankRosterSetup();tab='overview';save();
 showMsg(v.rosterOrigin==='current_snapshot'?'Текущий состав перенесён. Учёт с этого момента; стартовый лимит не применён.':'Стартовый состав сохранён, бюджет и лимиты проверены.');
}
function histMin(m){if(!Number.isFinite(Number(m)))return '—';let seconds=Math.round(Number(m)*60);return String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0');}
function histQuantile(values,p){const a=values.filter(Number.isFinite).sort((x,y)=>x-y);if(!a.length)return NaN;const i=(a.length-1)*p;return a[Math.floor(i)]+(a[Math.ceil(i)]-a[Math.floor(i)])*(i-Math.floor(i));}
function histTint(value,base,invert=false){if(!Number.isFinite(value)||!Number.isFinite(base)||base===0)return '';const d=(value-base)/Math.max(Math.abs(base),5)*(invert?-1:1);return d>.2?'hist-positive':d<-.2?'hist-negative':'';}
function histLabels(){return `<details class="hist-help"><summary>Что означают показатели?</summary><div class="hist-dictionary"><span><b>PTS</b> — очки NBA</span><span><b>REB</b> — подборы</span><span><b>AST</b> — передачи</span><span><b>STL</b> — перехваты</span><span><b>BLK</b> — блок-шоты</span><span><b>FGM/FGA</b> — попадания / попытки с игры</span><span><b>FTM/FTA</b> — попадания / попытки штрафных</span><span><b>TOV</b> — потери</span><span><b>FP</b> — пересчёт протокола по формуле Sports.ru; официальный зачёт проверяется отдельно</span><span><b>P10–P90</b> — между 10-м и 90-м процентилями сыгранных матчей (не прогноз)</span><span><b>SD</b> — стандартное отклонение результатов</span></div></details>`;}
function historyPage(){
 const pid=UI.playerId||S.roster[0]||BASE.players[0].id;
 if(historyAvailable(pid)&&!nbaSeasons(pid).length)scheduleHistory(pid);
 const opts=BASE.players.filter(p=>historyAvailable(p.id)||nbaSeasons(p.id).length||(actualByPlayer()[p.id]||[]).length).sort((a,b)=>a.name.localeCompare(b.name,'ru'));
 const seasons=nbaSeasons(pid),selected=P[pid];
 const liveRows=(actualByPlayer()[pid]||[]).filter(x=>x.played).map(x=>{
  const g=(LIVE.games||[]).find(g=>g.id===x.game_id);
  return {d:String(x.utc||'').slice(0,10),g:x.game_id,team:x.team,opp:g?(g.home===x.team?g.away:g.home):null,home:g?g.home===x.team:null,season:'2026/27',min:x.minutes,
    pts:x.box?.pts,reb:x.box?.reb,ast:x.box?.ast,stl:x.box?.stl,blk:x.box?.blk,
    fgm:x.box?.fgm,fga:x.box?.fga,ftm:x.box?.ftm,fta:x.box?.fta,
    tov:x.box?.tov,pf:x.box?.pf,fp:x.fp,source:x.source||'NBA / ESPN'};
 });
 const historical=seasons.flatMap(s=>(s.game_log||s.last35||[]).map(x=>({...x,season:s.season,source:'История NBA'})));
 const raw=[...historical,...liveRows].sort((a,b)=>String(b.d).localeCompare(String(a.d)));
 const availableSeasons=[...new Set(raw.map(x=>x.season))].sort().reverse();
 const opponents=[...new Set(raw.map(x=>x.opp).filter(Boolean))].sort();
 let filtered=raw.filter(x=>(UI.histSeason==='all'||x.season===UI.histSeason)&&(UI.histOpponent==='all'||x.opp===UI.histOpponent));
 const values=filtered.map(x=>Number(x.fp)).filter(Number.isFinite);
 const mean=values.length?values.reduce((a,b)=>a+b,0)/values.length:NaN;
 const med=histQuantile(values,.5),p10=histQuantile(values,.1),p90=histQuantile(values,.9);
 const variance=values.length>1?values.reduce((a,v)=>a+(v-mean)**2,0)/(values.length-1):NaN;
 const sd=Math.sqrt(variance);
 const shown=filtered.slice(0,UI.histLimit);
 const options=(items,current)=>items.map(v=>`<option value="${esc(v)}" ${String(current)===String(v)?'selected':''}>${esc(v)}</option>`).join('');
 const table=seasons.length?`<div class="tablewrap"><table><thead><tr><th>Сезон</th><th class="num">Игры</th><th class="num">Мин</th><th class="num">PTS</th><th class="num">REB</th><th class="num">AST</th><th class="num">STL</th><th class="num">BLK</th><th class="num">FGM/FGA</th><th class="num">FTM/FTA</th><th class="num">TOV</th><th class="num">FP</th><th class="num">P10–P90</th></tr></thead><tbody>${seasons.map(s=>`<tr><td>${esc(s.season)}</td><td class="num">${s.games}</td>${['min','pts','reb','ast','stl','blk'].map(k=>`<td class="num">${k==='min'?histMin(s.averages[k]):round(s.averages[k],1)}</td>`).join('')}<td class="num">${round(s.averages.fgm,1)}/${round(s.averages.fga,1)}</td><td class="num">${round(s.averages.ftm,1)}/${round(s.averages.fta,1)}</td><td class="num">${round(s.averages.tov,1)}</td><td class="num"><b>${round(s.fp_avg,1)}</b></td><td class="num">${round(s.fp_q10??s.fp_q20,0)}–${round(s.fp_q90??s.fp_q80,0)}</td></tr>`).join('')}</tbody></table></div>`:'';
 return header('NBA · история','Матчи и стабильность','Три прошлых сезона и сыгранные матчи 2026/27. Данные NBA и прогнозы разделены.')+
 `<div class="card"><div class="toolbar"><label style="min-width:260px;flex:2">Баскетболист<select id="hist-player">${opts.map(p=>`<option value="${p.id}" ${p.id===pid?'selected':''}>${esc(p.name)} · ${p.team}</option>`).join('')}</select></label></div>${histLabels()}
 ${table||'<p class="info">История прошлых сезонов для этого игрока отсутствует. Матчи текущего сезона могут быть доступны ниже.</p>'}
 <h3 class="subheading">Распределение FP за выбранный период</h3>
 <div class="toolbar"><label>Сезон<select id="hist-season"><option value="all">Все сезоны</option>${options(availableSeasons,UI.histSeason)}</select></label><label>Соперник<select id="hist-opponent"><option value="all">Все соперники</option>${options(opponents,UI.histOpponent)}</select></label><label>Строк на странице<select id="hist-limit">${[25,50,100,200,500,10000].map(v=>`<option value="${v}" ${UI.histLimit===v?'selected':''}>${v===10000?'Все':v}</option>`).join('')}</select></label></div>
 ${values.length?`<div class="hist-metrics"><div><span>Сыграно</span><strong>${values.length}</strong></div><div><span>Среднее FP</span><strong>${round(mean,1)}</strong></div><div><span>Медиана</span><strong>${round(med,1)}</strong></div><div><span>P10–P90</span><strong>${round(p10)}–${round(p90)}</strong></div><div><span>Разброс SD</span><strong>${round(sd,1)}</strong></div></div><div class="hist-scale"><div class="hist-track"><span style="left:${100*Math.max(0,Math.min(1,(p10-Math.min(...values))/(Math.max(...values)-Math.min(...values)||1)))}%;width:${100*Math.max(0,(p90-p10)/(Math.max(...values)-Math.min(...values)||1))}%"></span></div><small>Полоса показывает центральные 80% фактических FP; не является прогнозным интервалом.</small></div>`:'<div class="info">Для этого фильтра нет подтверждённых сыгранных матчей.</div>'}
 <div class="horizontal" style="justify-content:space-between"><h3 class="subheading">Матчи · ${shown.length} из ${filtered.length}</h3><span class="small">Время — ММ:СС · цвет отражает отклонение FP от среднего отфильтрованных матчей</span></div>
 <div class="tablewrap"><table class="hist-table"><thead><tr><th>Дата</th><th>Сезон</th><th>Матч</th><th class="num">Мин</th><th class="num">PTS</th><th class="num">REB</th><th class="num">AST</th><th class="num">STL</th><th class="num">BLK</th><th class="num">FGM/FGA</th><th class="num">FTM/FTA</th><th class="num">TOV</th><th class="num">FP</th></tr></thead><tbody>${shown.map(x=>`<tr><td>${esc(x.d)}</td><td>${esc(x.season)}</td><td>${x.opp?esc((x.home?'':'@')+x.opp):'—'}</td><td class="num">${histMin(x.min)}</td>${['pts','reb','ast','stl','blk'].map(k=>`<td class="num">${Number.isFinite(Number(x[k]))?round(x[k],0):'—'}</td>`).join('')}<td class="num">${Number.isFinite(Number(x.fgm))?round(x.fgm)+'/'+round(x.fga):'—'}</td><td class="num">${Number.isFinite(Number(x.ftm))?round(x.ftm)+'/'+round(x.fta):'—'}</td><td class="num">${Number.isFinite(Number(x.tov))?round(x.tov):'—'}</td><td class="num ${histTint(Number(x.fp),mean)}"><b>${round(x.fp)}</b></td></tr>`).join('')||'<tr><td colspan="13" class="empty">Нет матчей для этого фильтра.</td></tr>'}</tbody></table></div>
 ${shown.length<filtered.length?`<button class="button" data-action="history-more" style="margin-top:12px">Показать ещё ${Math.min(100,filtered.length-shown.length)} матчей</button>`:''}
 <div class="info" style="margin-top:18px"><b>Источники:</b> NBA Stats / SportsDataverse — прошлые сезоны, NBA / ESPN — 2026/27. Составы и цены Sports.ru хранятся отдельно. Данные текущего сезона появляются после следующей синхронизации GitHub, а не сразу после финальной сирены. Исторический архив: ${round(NBA_HISTORY?.qa?.matched_players||0)} игроков · ${round(NBA_HISTORY?.qa?.matched_player_game_rows||0)} записей. ${historyAvailable(pid)&&!seasons.length?esc(HISTORY_STATUS):''}</div></div>`;
}

function newsPage(){
 const arr=(TG_NEWS?.events||[]).slice().sort((a,b)=>Date.parse(b.published_at||0)-Date.parse(a.published_at||0));
 const mine=arr.filter(a=>(a.player_ids||[]).some(id=>S.roster.includes(id)));
 const age=TG_NEWS?.updated_at_utc?(now()-Date.parse(TG_NEWS.updated_at_utc))/3600000:Infinity;
 const status=TG_NEWS?.status==='public_preview_unverified'?(age>12?'Последняя проверка более 12 часов назад':'Последняя проверка выполнена'):'Автоматическая загрузка не подтверждена';
 const stat={out:'Сообщают: не сыграет',doubtful:'Под большим вопросом',questionable:'Участие под вопросом',probable:'Вероятно сыграет',available:'Сообщают: доступен',injury_update:'Сообщение о состоянии'};
 const card=n=>`<div class="lined"><div class="horizontal"><b>${(n.player_ids||[]).map(id=>esc(P[id]?.name||id)).join(', ')}</b><span class="pill ${['out','doubtful'].includes(n.status)?'bad':n.status==='available'?'good':'warn'}">${esc(stat[n.status]||'Сообщение')}</span></div><div class="small">${esc(n.published_at?dateText(Date.parse(n.published_at)):'Дата неизвестна')} · Telegram · не подтверждено</div><p>${esc(n.text)}</p><a href="${esc(n.url||'https://t.me/s/nba_injurynews')}" target="_blank" rel="noopener noreferrer">Открыть исходный пост</a></div>`;
 const showAll=UI.statusScope==='all';
 const official=officialForPlayers(showAll?BASE.players.map(p=>p.id):S.roster);
 return header('Статусы','Травмы и участие','Сначала — сведения о моей десятке. Официальные NBA Injury Reports отдельно от сообщений Telegram.')+
 `<div class="view-switch status-view-switch" role="group" aria-label="Кого показывать"><button data-status-scope="mine" class="${!showAll?'selected':''}" aria-pressed="${!showAll}">Мои игроки</button><button data-status-scope="all" class="${showAll?'selected':''}" aria-pressed="${showAll}">Остальные новости</button></div>
 <div class="card"><div class="titledetail"><h2>Официальный NBA Injury Report</h2><span class="pill">${official.length} ${showAll?'сопоставлено по лиге':'статусов моей команды'}</span></div>
 <p class="small">${esc(OFFICIAL_STATUS)}. Каждая отметка относится к конкретному матчу; отсутствие игрока в отчёте не означает гарантированное участие.</p>
 ${official.length?official.slice(0,50).map(officialCard).join(''):'<div class="empty">Не найдено сопоставленных официальных отметок на ближайшие 72 часа. Это не подтверждение готовности.</div>'}</div>
 <div class="card"><div class="titledetail"><h2>${showAll?'Telegram · другие игроки':'Telegram · моя команда'}</h2><span class="pill">${showAll?arr.length-mine.length:mine.length} сообщений</span></div>
 <p class="small">${esc(status)} · ${TG_NEWS?.updated_at_utc?esc(dateText(Date.parse(TG_NEWS.updated_at_utc))):'Нет свежей загрузки'}. Новости не обновляют модель вероятности участия автоматически.</p>
 ${(showAll?arr.filter(x=>!mine.includes(x)):mine).slice(0,25).map(card).join('')||'<div class="empty">Нет сопоставленных сообщений в этой группе; медицинский статус неизвестен.</div>'}
 <div class="horizontal" style="margin-top:14px"><a href="https://t.me/s/nba_injurynews" target="_blank" rel="noopener noreferrer">Источник Telegram</a><button class="button" data-tabto="planner">Проверить риск перед заменой</button></div></div>`;
}

function accountPage(){
 const st=window.NBA_CLOUD_STATUS||{state:'local',label:'Работа на этом устройстве'};
 return header('Мой профиль','Профиль и сохранение','Где хранится ваш состав и как не потерять историю замен.')+
 `<div class="grid columns"><section class="card"><h2>Мой доступ</h2><p><b>${esc(st.label||st.state)}</b></p>
 ${st.user?`<p class="small">Аккаунт: ${esc(st.user)}</p><button class="button" data-cloud="logout">Выйти</button>`:st.state==='unconfigured'?`<p>Облачная синхронизация не подключена. Данные хранятся локально на этом устройстве.</p>`:
 `<div class="formgrid"><label>Email<input id="cloud-email" type="email" placeholder="email@example.com" autocomplete="email"></label><label>Пароль<input id="cloud-password" type="password" autocomplete="current-password" minlength="8"></label></div><div class="toolbar" style="margin-top:14px"><button class="primary" data-cloud="login">Войти</button><button class="button" data-cloud="signup">Создать профиль</button></div>`}
 <p class="small">Вход в сервис не связан с аккаунтом Sports.ru и не выполняет трансферы.</p></section>
 <section class="card"><h2>Сохранить мои данные</h2><div class="donut"><span>Игроки в составе</span><b>${S.roster.length} / 10</b></div><div class="donut"><span>Учтённые замены</span><b>${S.executed.length}</b></div>
 <button class="primary" data-action="export-state">Скачать состав, кассу и журнал замен</button>
 <p class="small">Это резервная копия профиля. Локальные журналы наблюдений (цены и решения Optimizer) экспортируются отдельно и могут не переноситься между устройствами.</p>
 <details class="deep-details"><summary>Экспортировать локальные журналы отдельно</summary><div class="toolbar" style="margin-top:12px"><button class="button" data-action="journal-export">Журнал решений</button><button class="button" data-action="price-proof-export">Ручные подтверждения цен</button></div></details>
 <details class="deep-details"><summary>Опасные действия · сбросить команду</summary><p class="small">Сброс удаляет состав и историю замен из выбранного профиля сервиса. Сначала сделайте копию.</p><button class="button" data-action="reset-roster">Сбросить состав и журнал</button></details></section></div>`;
}
function resetRoster(){if(!confirm('Сбросить состав и весь журнал замен НА ЭТОМ профиле? Сначала экспортируйте копию!'))return;S=defaults();rosterSetup=blankRosterSetup();save();view();}
const GITHUB_CALENDAR='https://raw.githubusercontent.com/mih98967-afk/nba-season-lab-data/main/data/schedule.json';
const CALENDAR_CACHE_KEY='nba-season-lab-verified-calendar-v1';
function checkCalendar(v){
 if(v?.schema_version!==1||v.status!=='verified_public_calendar_with_known_gaps'||
    v.fantasy_timezone!=='Europe/Moscow'||!Array.isArray(v.games)||
    v.games.length<1100||v.games.length>1230||v.completeness?.teams!==30||
    v.completeness?.team_games_min<70)throw Error('Полный календарь не прошёл проверку охвата');
 const seen=new Set();
 for(const g of v.games){
  if(!String(g.id||'').startsWith('espn_')||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(g.utc)||
     !Number.isFinite(g.epoch)||!g.home||!g.away||seen.has(g.id))throw Error('Некорректный матч календаря');
  seen.add(g.id);
 }
 return v;
}
function setCalendar(v,source){
 const incoming=checkCalendar(v);
 if(CALENDAR&&Date.parse(incoming.updated_at_utc)<Date.parse(CALENDAR.updated_at_utc))return;
 CALENDAR=incoming;UI.todayResult=null;UI.todayCalculatedAt=null;UI.todayAutoAttempt=null;UI.chainResult=null;UI.multiResult=null;UI.budgetResult=null;CALENDAR_STATUS=source;
 try{localStorage.setItem(CALENDAR_CACHE_KEY,JSON.stringify(v));}catch{}
 view();
}
async function loadCalendar(){
 if(location.protocol==='file:')return;
 try{
  const response=await fetch(GITHUB_CALENDAR+'?t='+Math.floor(Date.now()/3600000),{cache:'no-store',mode:'cors'});
  if(!response.ok)throw Error('GitHub HTTP '+response.status);
  setCalendar(await response.json(),'GitHub · ESPN UTC');
 }catch(e){
  try{const response=await fetch('data/schedule.json',{cache:'no-store'});if(response.ok){setCalendar(await response.json(),'проверенный календарь полного релиза');return;}}catch{}
  CALENDAR_STATUS='Ошибка расписания: '+String(e.message||e).slice(0,90);view();
 }
}
try{const cached=localStorage.getItem(CALENDAR_CACHE_KEY);if(cached)setCalendar(JSON.parse(cached),'кеш полного календаря');}catch{}
const GITHUB_PUBLIC_DATA='https://raw.githubusercontent.com/mih98967-afk/nba-season-lab-data/main/data/';
function setOfficialStatus(payload,source){
 const qa=window.NBAOfficialStatus?.validate(payload);
 if(!qa?.ok){OFFICIAL_STATUS='Некорректные официальные данные: '+String(qa?.reason||'неизвестно');return false;}
 if(OFFICIAL_FEED && qa.updatedAt<Date.parse(OFFICIAL_FEED.updated_at_utc))return false;
 OFFICIAL_FEED=payload;officialGameCache.clear();UI.todayResult=null;UI.todayCalculatedAt=null;UI.todayAutoAttempt=null;UI.chainResult=null;UI.multiResult=null;UI.multiCalculatedAt=null;UI.budgetResult=null;
 const age=(now()-qa.updatedAt)/3600000;
 OFFICIAL_STATUS=(age>12?'Последний снимок старше 12 часов · ':'Получено из GitHub · ')+source+' · '+dateText(qa.updatedAt);
 view();return true;
}
async function loadOfficialStatus(){
 if(location.protocol==='file:')return;
 try{
  const u=GITHUB_PUBLIC_DATA+'official_injury_status_research.json?t='+Math.floor(now()/900000);
  const r=await fetch(u,{cache:'no-store',mode:'cors'});
  if(!r.ok)throw Error('GitHub HTTP '+r.status);
  const value=await r.json();
  if(!setOfficialStatus(value,'NBA PDF'))throw Error('файл не прошёл проверку');
 }catch(e){OFFICIAL_STATUS='Не удалось обновить официальный отчёт: '+String(e.message||e).slice(0,95);view();}
}

async function loadAux(){
 try{
  const response=await fetch(GITHUB_PUBLIC_DATA+'history/index.json?t='+Math.floor(Date.now()/900000),{mode:'cors',cache:'no-store'});
  if(!response.ok)throw Error('HTTP '+response.status);
  const v=await response.json();
  if(v.schema_version!==1||v.status!=='complete'||v.format!=='by_shard'||!v.player_shards||v.qa?.matched_players<200)throw Error('Некорректный индекс истории');
  if(HISTORY_INDEX?.version!==v.version){HISTORY_INDEX=v;NBA_HISTORY={schema_version:1,status:'complete',qa:v.qa,players:{}};HISTORY_LOADED_SHARDS.clear();HISTORY_FETCHING_SHARDS.clear();HISTORY_SHARD_ERRORS.clear();}
  HISTORY_STATUS='Готово';view();
  if(tab==='history'||MODAL) scheduleHistory(UI.playerId||S.roster[0]);if(tab==='planner'&&S.modelMode==='validated')prefetchPlannerHistory();
 }catch(e){HISTORY_STATUS='Индекс истории недоступен: '+String(e.message||e).slice(0,90);view();}
 for(const [file,fn] of [['model_report.json',v=>window.NBA.setModel(v)],['model_experiment_v2.json',v=>{if(v.schema_version===2&&v.holdout?.observations>=5000){MODEL_V2=v;view();if(tab==='planner'&&S.modelMode==='validated')prefetchPlannerHistory();}}],['telegram.json',v=>window.NBA.setTelegram(v)]]){
  try{
   const response=await fetch(GITHUB_PUBLIC_DATA+file+'?t='+Math.floor(Date.now()/900000),{mode:'cors',cache:'no-store'});
   if(response.ok){const v=await response.json();if(v.schema_version===1||v.schema_version===2)fn(v);}
  }catch(e){/* Other public sources are optional and cannot change rosters. */}
 }
}

function setModelForecasts(value){
 const prepared=window.NBAForecastRuntime?.prepare(value);if(!prepared?.ok)return false;
 if(FORECAST_STORE?.ok&&prepared.issued<FORECAST_STORE.issued)return false;
 MODEL_FORECASTS=value;FORECAST_STORE=prepared;officialGameCache.clear();UI.todayResult=null;UI.todayCalculatedAt=null;UI.todayAutoAttempt=null;UI.chainResult=null;UI.multiResult=null;UI.budgetResult=null;view();return true;
}
function setDifficulty(value){
 const prepared=window.NBAScheduleDifficulty?.prepare(value);if(!prepared?.ok)return false;
 if(DIFFICULTY_STORE?.ok&&prepared.asof<DIFFICULTY_STORE.asof)return false;
 DIFFICULTY_FEED=value;DIFFICULTY_STORE=prepared;view();return true;
}
async function loadScientificFeeds(){
 if(!window.NBAForecastRuntime||!window.NBAScheduleDifficulty||location.protocol==='file:')return;
 await Promise.all([['model_forecasts_v1.json',setModelForecasts],['matchup_difficulty_v1.json',setDifficulty]].map(async([file,setter])=>{
  for(const url of [GITHUB_PUBLIC_DATA+file+'?t='+Math.floor(now()/900000),'data/'+file]){
   try{const response=await fetch(url,{cache:'no-store',mode:'cors'});if(response.ok&&setter(await response.json()))return;}catch{/* Keep the last verified snapshot; every use checks expiry. */}
  }
 }));
}
const scientificModules=new Map();
function loadScientificTools(){
 if(!document.head?.appendChild)return;
 if(!document.getElementById('forecast-styles')){const link=document.createElement('link');link.id='forecast-styles';link.rel='stylesheet';link.href='forecast_styles.css?v=6.21';document.head.appendChild(link);}
 const scripts=['forecast_runtime.js','schedule_difficulty.js'];
 const tasks=scripts.map(file=>{
  if(scientificModules.has(file))return scientificModules.get(file);
  const task=new Promise((resolve,reject)=>{const script=document.createElement('script');script.src=file+'?v=6.21';script.onload=resolve;script.onerror=()=>{scientificModules.delete(file);script.remove?.();reject(Error(file));};document.head.appendChild(script);});scientificModules.set(file,task);return task;
 });
 return Promise.all(tasks).then(loadScientificFeeds).catch(()=>{});
}
window.NBA.setForecasts=setModelForecasts;window.NBA.setDifficulty=setDifficulty;
Object.assign(window.PythosNBA,{playerDistributionRows,playerDistributionCard,modelForecasts:()=>MODEL_FORECASTS,matchupDifficulty:()=>DIFFICULTY_FEED,forecastForGame:(id,g)=>P[id]?.catalog_extension?researchForGame(P[id],g):window.NBAForecastRuntime?.find(FORECAST_STORE,P[id],g)||null,setModelForecasts,setDifficulty,refreshScientificFeeds:loadScientificFeeds});
view();if(location.protocol==='http:'||location.protocol==='https:'){restorePublicCache();loadFeed();loadAux();loadCalendar();loadOfficialStatus();loadScientificTools();}
setInterval(()=>{if(location.protocol!=='file:'){loadFeed();loadAux();loadCalendar();loadOfficialStatus();loadScientificTools();}},15*60000);

})();
