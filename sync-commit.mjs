
import {instruments} from './okx-read.mjs';
import {unix} from './sync-pull.mjs';
import {localSyncContext} from './sync-stage.mjs';
import {addDecimals, decimalText, decimalZero, parseDecimal} from './shared/decimal.mjs';
import {groupTradeFills,isTradeAnomaly} from './shared/group-trade-fills.mjs';

const DAY=86400000, ALG='p0-09c-r5';
const ID=/^\d{1,30}$/;
const decimal=x=>typeof x==='string'&&x.length<=64?parseDecimal(x):null;
const dec=x=>decimal(x)?x:null;
const val=x=>typeof x==='string'&&x.length&&x.length<=256?x:null;
const pos=x=>['long','short'].includes(x)?x:null;
const side=x=>['buy','sell'].includes(x)?x:null;
const mode=x=>['cross','isolated'].includes(x)?x:null;
const isId=x=>typeof x==='string'&&ID.test(x);
const key=(...xs)=>xs.join('/');
const time=(x,...k)=>Number(unix(x,k))||null;
const asBool=(x)=>Boolean(x);
const matchDec=(a,b)=>decimal(a)&&decimal(b)?addDecimals(decimal(a),decimal(b),-1n).units===0n:null;
const matchTxt=(a,b)=>val(a)&&val(b)?String(a)===String(b):null;
// Exports explicitly rounded to seconds may be compared at their original precision.
const matchTime=(a,b,p=null)=>a&&b?(a===b||(p&&a%1000===0&&Math.floor(a/1000)===Math.floor(b/1000)&&legacySecond(p))):null;
function legacySecond(p){try{return JSON.parse(p.raw_json)?.timePrecision==='second';}catch{return false;}}
export const types={
  orders:{id:'ordId',db:'ord_id',time:['uTime','cTime'],core:['cTime','side','posSide','tdMode','ordType']},
  fills:{id:'tradeId',db:'trade_id',time:['fillTime','ts'],core:['ordId','fillTime','side','posSide','fillPx','fillSz']},
  bills:{id:'billId',db:'bill_id',time:['ts'],core:['ts','type','subType','ccy','pnl','balChg']},
  algos:{id:'algoId',db:'algo_id',time:['uTime','cTime'],core:['cTime','ordType','side','posSide']}
};
export function collect(input) {
  if(!input||!Array.isArray(input.chunks)||input.chunks.length>40)throw Error('bad-batch');
  const entries=new Map(),win=new Map();
  for(const c of input.chunks){
    const kind=['recentOrders','ordersPending'].includes(c.kind)?'orders':c.kind,r=types[kind];
    if(!r||!instruments.includes(c.inst)||!Array.isArray(c.rows)||c.rows.length>1200)throw Error('bad-batch');
    if(!['overlap','exhausted'].includes(c.scope))throw Error('coverage-incomplete');
    const scope=[c.kind,c.ordType,c.state].filter(Boolean).join('/');
    const ck=key(c.inst,scope);if(win.has(ck))throw Error('bad-batch');
    win.set(ck,c);
    for(const row of c.rows){
      const ts=time(row,...r.time),oid=row?.[r.id];
      if(row?.instId!==c.inst||!isId(oid)||!ts)throw Error('bad-row');
      const k=key(kind,c.inst,oid),existing=entries.get(k);
      const x={kind,oid,inst:c.inst,ts,row};
      if(!existing){entries.set(k,x);continue;}
      const cmp=[
        ...r.core.map(f=>r.time.includes(f)||f==='cTime'?matchTime(Number(row[f]),Number(existing.row[f])):
          ['fillPx','fillSz','pnl','balChg'].includes(f)?matchDec(row[f],existing.row[f]):matchTxt(row[f],existing.row[f])),
        ...(kind==='fills'||kind==='bills'?['fillPnl','fee'].map(f=>matchDec(row[f],existing.row[f])):[]),
        ...(ts===existing.ts&&['orders','algos'].includes(kind)?[matchTxt(row.state,existing.row.state),matchDec(row.accFillSz,existing.row.accFillSz)]:[])
      ];
      if(cmp.includes(false))throw Error('conflicting-response');
      const latest=ts>existing.ts?x:existing,other=latest===x?existing:x;
      entries.set(k,{...latest,row:Object.fromEntries(Object.entries({...other.row,...latest.row}).map(([f,v])=>[f,v===''||v===null||v===undefined?other.row[f]??v:v]))});
    }
  }
  return {entries:[...entries.values()],win};
}

const orderCheck=(p,r)=>[matchTime(p.created_at_ms,time(r,'cTime'),p),matchTxt(p.side,r.side),matchTxt(p.pos_side,r.posSide),
  matchTxt(p.trade_mode,r.tdMode),matchTxt(p.order_type,r.ordType)];
const fillCheck=(p,r)=>[matchTxt(p.ord_id,r.ordId),matchTime(p.filled_at_ms,time(r,'fillTime','ts'),p),matchTxt(p.side,r.side),
  matchTxt(p.pos_side,r.posSide),matchDec(p.price,r.fillPx),matchDec(p.size,r.fillSz),matchTxt(p.bill_id,r.billId)];
function exportAmount(a,b,p){
 const exact=matchDec(a,b);
 if(exact!==false)return exact;
 const base=decimal(a),live=decimal(b);
 let legacy=false;try{const raw=JSON.parse(p.raw_json);legacy=raw.csv&&raw.timePrecision==='second';}catch{}
 if(!legacy||base.scale!==8||live.scale<=base.scale)return false;
 const d=10n**BigInt(live.scale-base.scale),abs=live.units<0n?-live.units:live.units;
 const rounded=((abs+d/2n)/d)*(live.units<0n?-1n:1n);
 // A documented legacy rounding is not an exact positive identity vote.
 return base.units===rounded?null:false;
}
const billCheck=(p,r)=>[matchTime(p.ts_ms,time(r,'ts'),p),matchTxt(p.bill_type,r.type),matchTxt(p.bill_subtype,r.subType),
  matchTxt(p.ccy,r.ccy),exportAmount(p.pnl,r.pnl,p),exportAmount(p.balance_change,r.balChg,p),matchTxt(p.mgn_mode,r.mgnMode)];
const algoCheck=(p,r)=>[matchTime(p.created_at_ms,time(r,'cTime'),p),matchTxt(p.algo_type,r.ordType),matchTxt(p.side,r.side),matchTxt(p.pos_side,r.posSide)];
const immutable={orders:orderCheck,fills:fillCheck,bills:billCheck,algos:algoCheck};
const strong={orders:4,fills:6,bills:5,algos:3};
export function identify(db,uid,entries){
  if(!isId(uid))throw Error('account-unverified');
  const linked=localSyncContext(db,uid).account;
  if(linked==='mismatch')throw Error('account-mismatch');
  const matches={orders:0,fills:0,bills:0,algos:0};
  const overlap={orders:0,fills:0,bills:0,algos:0};
  const conflicts={orders:0,fills:0,bills:0,algos:0};
  const orderIds=new Set(),dayKeys=new Set();
  const knownRows=new Map();
  for(const x of entries){
    const {kind,inst,oid,row}=x,t=types[kind],query=db.prepare('SELECT * FROM '+kindTable(kind)+' WHERE '+t.db+'=?'+(kind==='fills'?' AND inst_id=?':''));
    const before=kind==='fills'?query.get(oid,inst):query.get(oid);
    if(!before)continue;
    knownRows.set(key(kind,inst,oid),before);
    overlap[kind]++;
    if(before.inst_id!==inst){conflicts[kind]++;continue;}
    const checks=immutable[kind](before,row);
    if(checks.includes(false)){conflicts[kind]++;continue;}
    if(checks.filter(asBool).length>=strong[kind]){
      matches[kind]++;
      if(kind==='fills'){orderIds.add(row.ordId);dayKeys.add(Math.floor(x.ts/DAY));}
    }
  }
  const enough=matches.orders>=5&&matches.fills>=5&&matches.bills>=5&&orderIds.size>=4&&dayKeys.size>=2;
  const clean=Object.values(conflicts).every(x=>x===0);
  return {account:!clean?'conflict':linked==='matched'||enough?'matched':'unbound',matches,overlap,conflicts,days:dayKeys.size,knownRows};
}
function kindTable(kind){return kind==='algos'?'algo_orders':kind;}

export function syncInfo(db,uid){
 const local=localSyncContext(db,uid);
 const state=db.prepare("SELECT * FROM sync_state WHERE query_scope LIKE 'phone-r5/%'").all();
 const windows={};
 for(const item of state){
   if(item.last_success_at_ms&&item.cursor&&/^\d{13}$/.test(item.cursor))
     windows[key(item.inst_id,item.query_scope.slice(9))]=Number(item.cursor);
 }
 const result=db.prepare("SELECT value FROM app_settings WHERE key='phone_r5_last_sync'").get();
 let last=null;if(result)try{last=JSON.parse(result.value);}catch{}
  let base=local.evidence;
 const frozen=setting(db,'phone_r5_initial_windows');
 if(frozen)base=JSON.parse(frozen);
 for(const inst of instruments){
   const forward=Number(setting(db,'phone_r5_forward:'+inst)||0);
   if(forward)base[inst].fills=Math.max(Number(base[inst].fills||0),forward);
 }
 return {...local,evidence:base,windows,last};
}

const journalSQL="CREATE TABLE IF NOT EXISTS phone_sync_ledger (kind TEXT NOT NULL,inst_id TEXT NOT NULL,origin_id TEXT NOT NULL,ts_ms INTEGER NOT NULL,payload TEXT NOT NULL CHECK(json_valid(payload)),note TEXT,PRIMARY KEY(kind,inst_id,origin_id)) STRICT";
const setting=(db,k)=>db.prepare('SELECT value FROM app_settings WHERE key=?').get(k)?.value;
const put=(db,k,v)=>db.prepare('INSERT OR REPLACE INTO app_settings(key,value) VALUES(?,?)').run(k,v);
function dbInsert(db,table,data){
 const fields=Object.keys(data);
 return db.prepare('INSERT INTO '+table+'('+fields.join(',')+') VALUES('+fields.map(()=>'?').join(',')+') RETURNING *').get(...fields.map(k=>data[k]));
}
function dbUpdate(db,table,data,id,value){
 const fields=Object.keys(data);
 db.prepare('UPDATE '+table+' SET '+fields.map(k=>k+'=?').join(',')+' WHERE '+id+'=?').run(...fields.map(k=>data[k]),value);
}
function rawFor(x){
 const r=x.row;
 const allowed={
  orders:'ordId instId clOrdId ordType state side posSide tdMode lever px sz accFillSz avgPx fee feeCcy cTime uTime algoId',
  algos:'algoId instId algoClOrdId ordType state side posSide tdMode triggerPx triggerPxType orderPx tpTriggerPx slTriggerPx sz triggerTime cTime uTime ordId',
  fills:'tradeId instId ordId billId side posSide fillTime ts fillPx fillSz fillPnl fee feeCcy subType execType fillMarkPx',
  bills:'billId instId type subType ccy mgnMode posSide balChg fee pnl ts sz ordId tradeId'
 }[x.kind].split(' ');
 return Object.fromEntries(allowed.flatMap(k=>val(r[k])?[[k,r[k]]]:[]));
}
function newOrder(r,algo){
 return algo?{algo_id:r.algoId,inst_id:r.instId,client_algo_id:val(r.algoClOrdId),algo_type:val(r.ordType),
   state:val(r.state),side:side(r.side),pos_side:pos(r.posSide),trade_mode:mode(r.tdMode),
   trigger_price:dec(r.triggerPx),trigger_price_type:val(r.triggerPxType),order_price:dec(r.orderPx),
   take_profit_trigger_price:dec(r.tpTriggerPx),stop_loss_trigger_price:dec(r.slTriggerPx),size:dec(r.sz),
   triggered_at_ms:time(r,'triggerTime'),created_at_ms:time(r,'cTime'),updated_at_ms:time(r,'uTime','cTime'),raw_json:JSON.stringify(r)}:
 {ord_id:r.ordId,inst_id:r.instId,client_ord_id:val(r.clOrdId),order_type:val(r.ordType),
   state:val(r.state),side:side(r.side),pos_side:pos(r.posSide),trade_mode:mode(r.tdMode),price:dec(r.px),size:dec(r.sz),
   filled_size:dec(r.accFillSz),average_fill_price:dec(r.avgPx),fee:dec(r.fee),fee_ccy:val(r.feeCcy),
   created_at_ms:time(r,'cTime'),updated_at_ms:time(r,'uTime','cTime'),raw_json:JSON.stringify(r)};
}
const isFund=r=>r.type==='8'&&['173','174'].includes(r.subType)&&r.ccy==='USDT';
function applyRaw(db,data,identity,cutoffs){
 const counts={orders:0,updates:0,fills:0,bills:0,algos:0};
 const entry=db.prepare("INSERT INTO phone_sync_ledger(kind,inst_id,origin_id,ts_ms,payload,note) VALUES(?,?,?,?,?,?) ON CONFLICT DO NOTHING");
 const order=db.prepare('SELECT * FROM orders WHERE ord_id=? AND inst_id=?');
 const ordered=[...data].sort((a,b)=>Object.keys(types).indexOf(a.kind)-Object.keys(types).indexOf(b.kind));
 for(const x of ordered){
  const {kind,oid,inst,ts}=x,r=rawFor(x),prev=identity.knownRows.get(key(kind,inst,oid));
  if(prev){
    const priorLedger=db.prepare("SELECT 1 ok FROM phone_sync_ledger WHERE kind=? AND inst_id=? AND origin_id=?").get(kind,inst,oid);
    const oldRaw=JSON.parse(prev.raw_json);
    let enriched=null;
    if(kind==='orders'&&priorLedger&&!val(oldRaw.lever)&&decimal(r.lever)?.units>0n&&orderCheck(prev,r).every(v=>v===true)){
      enriched={...oldRaw,lever:r.lever};
      dbUpdate(db,'orders',{raw_json:JSON.stringify(enriched)},'ord_id',oid);
    }
    if((kind==='orders'||kind==='algos')&&ts>(prev.updated_at_ms??prev.created_at_ms??0)){
      if(kind==='orders'&&decimal(prev.filled_size)&&decimal(r.accFillSz)&&addDecimals(decimal(r.accFillSz),decimal(prev.filled_size),-1n).units<0n)throw Error('order-filled-size-regressed');
      const {ord_id,algo_id,inst_id,created_at_ms,raw_json,...changes}=newOrder(r,kind==='algos');
      const delta=Object.fromEntries(Object.entries(changes).filter(([k,v])=>v!==null));
      if(priorLedger)delta.raw_json=JSON.stringify({...oldRaw,...enriched,...JSON.parse(raw_json)});
      dbUpdate(db,kindTable(kind),delta,types[kind].db,oid);counts.updates++;
    }
    continue;
  }
  if(kind==='orders'||kind==='algos'){
    dbInsert(db,kindTable(kind),newOrder(r,kind==='algos'));
  }else if(kind==='fills'){
    const related=isId(r.ordId)?order.get(r.ordId,inst):null;
    dbInsert(db,'fills',{inst_id:inst,trade_id:oid,ord_id:related?r.ordId:null,side:side(r.side),pos_side:pos(r.posSide),
      price:dec(r.fillPx),size:dec(r.fillSz),fee:dec(r.fee),fee_ccy:val(r.feeCcy),pnl:dec(r.fillPnl),filled_at_ms:ts,
      bill_id:isId(r.billId)?r.billId:null,sub_type:val(r.subType),exec_type:val(r.execType),mark_price:dec(r.fillMarkPx),
      raw_json:JSON.stringify({...r,timePrecision:'millisecond'})});
  }else{
    dbInsert(db,'bills',{bill_id:oid,inst_id:inst,bill_type:val(r.type),bill_subtype:val(r.subType),ccy:val(r.ccy),
      mgn_mode:mode(r.mgnMode),balance_change:dec(r.balChg),fee:dec(r.fee),pnl:dec(r.pnl),funding_fee:isFund(r)?dec(r.pnl):null,
      ts_ms:ts,raw_json:JSON.stringify(r)});
  }
  entry.run(kind,inst,oid,ts,JSON.stringify(r),kind==='fills'?(ts<=(cutoffs[inst]||0)?'historical-gap':'unassigned'):null);
  counts[kind]++;
 }
 db.exec("UPDATE fills SET ord_id=json_extract(fills.raw_json,'$.ordId') WHERE ord_id IS NULL AND EXISTS (SELECT 1 FROM phone_sync_ledger AS j JOIN orders AS o ON o.ord_id=json_extract(j.payload,'$.ordId') AND o.inst_id=j.inst_id WHERE j.kind='fills' AND j.inst_id=fills.inst_id AND j.origin_id=fills.trade_id)");
 db.exec("INSERT INTO algo_order_links(algo_id,ord_id,inst_id) SELECT a.algo_id,o.ord_id,o.inst_id FROM phone_sync_ledger j JOIN algo_orders a ON a.algo_id=j.origin_id AND a.inst_id=j.inst_id JOIN orders o ON o.ord_id=json_extract(j.payload,'$.ordId') AND o.inst_id=j.inst_id WHERE j.kind='algos' ON CONFLICT DO NOTHING");
 return counts;
}
function snapshot(rows,inst){
 if(!Array.isArray(rows))return null;
 const out=new Map();
 for(const r of rows){
  if(r.instId!==inst)continue;
  const qty=decimal(r.pos);
  if(!qty)return null;
  if(qty.units===0n)continue;
  if(qty.units<0n||!pos(r.posSide)||!mode(r.mgnMode))return null;
  const lane=key(r.mgnMode,r.posSide);
  if(out.has(lane))return null;
  out.set(lane,{qty,id:val(r.posId),updated:val(r.uTime)});
 }
 return out;
}
function agree(a,b,strict){
 return !!a&&!!b&&a.size===b.size&&[...a].every(([k,v])=>{
   const w=b.get(k);
   return !!w&&addDecimals(v.qty,w.qty,-1n).units===0n&&(!strict||(v.id===w.id&&v.updated===w.updated));
 });
}
const readFills=(db,inst)=>db.prepare("SELECT f.*,j.note,o.trade_mode AS mode,l.cycle_id AS existing,t.status AS cycle_status FROM phone_sync_ledger j JOIN fills f ON f.inst_id=j.inst_id AND f.trade_id=j.origin_id LEFT JOIN orders o ON o.ord_id=f.ord_id AND o.inst_id=f.inst_id LEFT JOIN trade_cycle_fills l ON l.trade_id=f.trade_id AND l.inst_id=f.inst_id LEFT JOIN trade_cycles t ON t.cycle_id=l.cycle_id WHERE j.kind='fills' AND j.inst_id=? AND (j.note IS NULL OR j.note='unassigned') AND (l.cycle_id IS NULL OR t.status='open') ORDER BY f.filled_at_ms,f.trade_id").all(inst);
const fold=(values)=>decimalText(values.reduce((a,b)=>addDecimals(a,decimal(b)??decimalZero),decimalZero));
const opening=new Set(['open','open-add','add']);
function laneGroups(rows,inst){
 if(rows.some(f=>!mode(f.mode)||!pos(f.pos_side)))return null;
 return groupTradeFills(rows.map(f=>({...f,inst_id:key(inst,f.mode),time_precision:'millisecond'}))).groups;
}
function laneReplay(groups){
 const out=new Map();
 for(const g of groups)if(g.status==='open'){
  const k=g.instId.split('/').at(-1)+'/'+g.posSide;
  const qty=decimal(g.remaining);
  if(!qty||out.has(k))return null;
  out.set(k,{qty});
 }
 return out;
}
function cycleFacts(g,inst,now,previous){
 const fills=g.fills;
 const totals=fills.every(f=>decimal(f.pnl)&&decimal(f.fee)&&f.fee_ccy==='USDT');
 const pnl=totals?fold(fills.map(f=>f.pnl)):null,fee=totals?fold(fills.map(f=>f.fee)):null;
 return {inst_id:inst,pos_side:g.posSide,opened_at_ms:g.start.ms,closed_at_ms:g.end?.ms??null,
   opened_precision:g.start.precision,closed_precision:g.end?.precision??null,status:g.status,
   start_state:g.startState,algorithm_version:ALG,ccy:'USDT',source_anchor_trade_id:previous?.source_anchor_trade_id??fills[0].trade_id,
   source_first_trade_id:fills[0].trade_id,source_last_trade_id:fills.at(-1).trade_id,source_start_ms:fills[0].filled_at_ms,
   source_end_ms:fills.at(-1).filled_at_ms,source_fill_count:g.fillCount,issues_json:JSON.stringify(g.issues),
   size:fold(fills.filter(f=>opening.has(f.phase)).map(f=>f.size)),pnl,fee,net_pnl:totals?fold([pnl,fee]):null,updated_at_ms:now};
}
function syncCycles(db,input,cutoffs,win,now){
 const outcomes={},newCycles={closed:0,open:0,updated:0};
 for(const inst of instruments){
   db.prepare("UPDATE phone_sync_ledger AS j SET note='closed-gap' WHERE j.kind='fills' AND j.inst_id=? AND j.note='unassigned' AND EXISTS (SELECT 1 FROM fills f JOIN orders o ON o.ord_id=f.ord_id AND o.inst_id=f.inst_id JOIN trade_cycles c ON c.inst_id=f.inst_id AND c.pos_side=f.pos_side AND c.status='zero-candidate' AND c.algorithm_version=? JOIN trade_cycle_fills l ON l.cycle_id=c.cycle_id AND l.sequence=1 JOIN fills anchor ON anchor.inst_id=l.inst_id AND anchor.trade_id=l.trade_id JOIN orders ao ON ao.ord_id=anchor.ord_id AND ao.inst_id=anchor.inst_id WHERE f.inst_id=j.inst_id AND f.trade_id=j.origin_id AND o.trade_mode=ao.trade_mode AND j.ts_ms<=c.closed_at_ms)").run(inst,ALG);
   const rows=readFills(db,inst);
   const fillScope=win.get(key(inst,'fills')),watermark=setting(db,'phone_r5_inventory:'+inst);
   if(!fillScope||fillScope.historyUnproven){
     const a=snapshot(input.startPositions,inst),b=snapshot(input.endPositions,inst);
     // A fresh verified zero is usable prospectively; it never closes or repairs the missing historical interval.
     if(!watermark&&!rows.length&&fillScope?.scope==='exhausted'&&!fillScope.rows.length&&a?.size===0&&b?.size===0&&Number.isSafeInteger(input.sampleStart)&&input.sampleStart>0&&input.sampleStart<=now){
       put(db,'phone_r5_inventory:'+inst,'observed-zero');
       put(db,'phone_r5_forward:'+inst,String(input.sampleStart));
     }
     outcomes[inst]='coverage';continue;
   }
   if(!watermark){
     const last=cutoffs[inst];
     const flat=last&&db.prepare("SELECT 1 ok FROM fills f JOIN trade_cycle_fills l ON l.inst_id=f.inst_id AND l.trade_id=f.trade_id JOIN trade_cycles c ON c.cycle_id=l.cycle_id WHERE f.inst_id=? AND f.filled_at_ms=? AND l.phase IN ('close','reduce-close') AND c.status='zero-candidate' AND c.superseded_at_ms IS NULL AND c.closed_at_ms IS NOT NULL").get(inst,last);
     const oldOpen=db.prepare("SELECT 1 ok FROM trade_cycles WHERE inst_id=? AND status='open' AND superseded_at_ms IS NULL AND algorithm_version IS DISTINCT FROM ? LIMIT 1").get(inst,ALG);
     if(!flat||oldOpen){outcomes[inst]='no-anchor';continue;}
   }
   // The carried position is sourced from currently linked open cycles. Closed cycles are never rebuilt.
   const groups=laneGroups(rows,inst);
   const snap=snapshot(input.endPositions,inst), start=snapshot(input.startPositions,inst);
   if(!groups||groups.some(x=>isTradeAnomaly(x.status))||!agree(start,snap,true)||!agree(laneReplay(groups),snap,false)){
     outcomes[inst]='position-unverified';continue;
   }
   const planned=[],used=new Set();
   for(const g of groups){
     const touched=[...new Set(g.fills.map(f=>f.existing).filter(Boolean))];
     if(touched.length>1||touched.some(x=>used.has(x))){outcomes[inst]='ambiguous';break;}
     if(touched.length){
       const prior=db.prepare("SELECT * FROM trade_cycles WHERE cycle_id=? AND algorithm_version=? AND status='open'").get(touched[0],ALG);
       const olds=rows.filter(f=>f.existing===touched[0]);
       if(!prior||olds.some(o=>!g.fills.some(x=>x.trade_id===o.trade_id))){outcomes[inst]='ambiguous';break;}
       used.add(touched[0]);planned.push({g,prior});
     }else planned.push({g,prior:null});
   }
   if(outcomes[inst]==='ambiguous')continue;
   for(const {g,prior} of planned){
     if(prior?.source_fill_count===g.fillCount&&prior.status===g.status)continue;
     const facts=cycleFacts(g,inst,now,prior);
     let cid=prior?.cycle_id;
     if(cid){
       dbUpdate(db,'trade_cycles',facts,'cycle_id',cid);
       db.prepare('DELETE FROM trade_cycle_fills WHERE cycle_id=?').run(cid);newCycles.updated++;
       if(g.status==='zero-candidate')newCycles.closed++;
     }else{
       cid=dbInsert(db,'trade_cycles',{...facts,created_at_ms:now}).cycle_id;
       newCycles[g.status==='open'?'open':'closed']++;
     }
     for(const [i,f] of g.fills.entries()){
       dbInsert(db,'trade_cycle_fills',{cycle_id:cid,inst_id:inst,pos_side:g.posSide,trade_id:f.trade_id,allocated_size:f.size,phase:f.phase,sequence:i+1});
       db.prepare("UPDATE phone_sync_ledger SET note=NULL WHERE kind='fills' AND inst_id=? AND origin_id=?").run(inst,f.trade_id);
     }
   }
   if(!watermark)put(db,'phone_r5_inventory:'+inst,'verified');
   outcomes[inst]='matched';
 }
 return {outcomes,newCycles};
}

function allocateBills(db,now,outcomes){
 const entries=db.prepare("SELECT b.*,j.payload FROM phone_sync_ledger j JOIN bills b ON b.inst_id=j.inst_id AND b.bill_id=j.origin_id LEFT JOIN funding_allocations a ON a.bill_id=b.bill_id WHERE j.kind='bills' AND b.bill_type='8' AND b.bill_subtype IN ('173','174') AND b.ccy='USDT' AND a.allocation_id IS NULL").all();
 let assigned=0;const changed=new Set();
 for(const b of entries){
   const data=JSON.parse(b.payload), qty=decimal(data.sz);
   if(!qty||qty.units<=0n||!decimal(b.funding_fee)||!mode(b.mgn_mode))continue;
   const candidates=[], timelines=db.prepare("SELECT cycle_id,pos_side,status,opened_at_ms,closed_at_ms FROM trade_cycles WHERE algorithm_version=? AND inst_id=? AND status IN ('open','zero-candidate') AND opened_at_ms<? AND (closed_at_ms IS NULL OR closed_at_ms>?)").all(ALG,b.inst_id,b.ts_ms,b.ts_ms);
   for(const c of timelines){
     if(pos(data.posSide)&&data.posSide!==c.pos_side)continue;
     if(c.status==='open'&&outcomes[b.inst_id]!=='matched')continue;
     if(db.prepare("SELECT 1 ok FROM phone_sync_ledger WHERE kind='fills' AND inst_id=? AND note IN ('unassigned','closed-gap') AND ts_ms BETWEEN ? AND ? LIMIT 1")
        .get(b.inst_id,c.opened_at_ms,c.closed_at_ms??b.ts_ms))continue;
     const rows=db.prepare("SELECT f.filled_at_ms,f.size,l.phase,o.trade_mode FROM trade_cycle_fills l JOIN fills f ON f.inst_id=l.inst_id AND f.trade_id=l.trade_id JOIN orders o ON o.ord_id=f.ord_id AND o.inst_id=f.inst_id WHERE l.cycle_id=? ORDER BY l.sequence").all(c.cycle_id);
     if(!rows.length||rows[0].trade_mode!==b.mgn_mode||rows.some(f=>f.filled_at_ms===b.ts_ms||f.trade_mode!==b.mgn_mode))continue;
     const end=rows.at(-1).filled_at_ms;
     // Do not guess an active position at a time after the last verified inventory window.
     if(b.ts_ms>now||end===null)continue;
     let balance=decimalZero;
     for(const f of rows){
       if(f.filled_at_ms>b.ts_ms)break;
       balance=addDecimals(balance,decimal(f.size),opening.has(f.phase)?1n:-1n);
     }
     if(addDecimals(balance,qty,-1n).units===0n)candidates.push(c.cycle_id);
   }
   if(candidates.length!==1)continue;
   dbInsert(db,'funding_allocations',{bill_id:b.bill_id,inst_id:b.inst_id,cycle_id:candidates[0],amount:b.funding_fee});
   changed.add(candidates[0]);assigned++;
 }
 for(const id of changed){
   const rows=db.prepare('SELECT amount FROM funding_allocations WHERE cycle_id=? ORDER BY bill_id').all(id);
   dbUpdate(db,'trade_cycles',{funding_fee:fold(rows.map(x=>x.amount))},'cycle_id',id);
 }
 const waiting=db.prepare("SELECT COUNT(*) n FROM phone_sync_ledger j JOIN bills b ON b.inst_id=j.inst_id AND b.bill_id=j.origin_id LEFT JOIN funding_allocations a ON a.bill_id=b.bill_id WHERE j.kind='bills' AND b.bill_type='8' AND b.bill_subtype IN ('173','174') AND b.ccy='USDT' AND a.allocation_id IS NULL").get().n;
 return {assigned,waiting};
}
function safeCutoffs(db){
 const cutoffs={};
 for(const inst of instruments)cutoffs[inst]=Math.max(Number(setting(db,'phone_r5_cutoff:'+inst)??localSyncContext(db,'0').evidence[inst]?.fills??0),Number(setting(db,'phone_r5_forward:'+inst)||0));
 return cutoffs;
}
export function prepareSync(db,input){
 const {entries,win}=collect(input);
 const expected=instruments.flatMap(inst=>['orders','recentOrders','fills','bills',...['conditional','trigger','oco'].flatMap(k=>['effective','canceled','order_failed'].map(s=>'algos/'+k+'/'+s))].map(s=>key(inst,s)));
 if(expected.some(k=>!win.has(k))||!Array.isArray(input.startPositions)||!Array.isArray(input.endPositions))throw Error('coverage-incomplete');
 if(localSyncContext(db,input.uid).account==='mismatch')throw Error('account-mismatch');
 const evidence=identify(db,input.uid,entries);
 if(evidence.account==='conflict')throw Error('identity-conflict');
 if(evidence.account!=='matched')throw Error('identity-insufficient');
 const dirty=entries.some(x=>{
   const old=evidence.knownRows.get(key(x.kind,x.inst,x.oid));
   return !old||(['orders','algos'].includes(x.kind)&&x.ts>(old.updated_at_ms??old.created_at_ms??0))||
     (x.kind==='orders'&&decimal(x.row.lever)?.units>0n&&!val(JSON.parse(old.raw_json).lever)&&orderCheck(old,x.row).every(v=>v===true)&&
       db.prepare("SELECT 1 ok FROM sqlite_schema WHERE name='phone_sync_ledger'").get()&&
       db.prepare("SELECT 1 ok FROM phone_sync_ledger WHERE kind='orders' AND inst_id=? AND origin_id=?").get(x.inst,x.oid));
 });
 const pending=db.prepare("SELECT 1 ok FROM sqlite_schema WHERE name='phone_sync_ledger'").get()&&
   db.prepare("SELECT 1 ok FROM phone_sync_ledger j WHERE (j.kind='fills' AND j.note='unassigned') OR (j.kind='bills' AND json_extract(j.payload,'$.type')='8' AND NOT EXISTS (SELECT 1 FROM funding_allocations a WHERE a.bill_id=j.origin_id)) LIMIT 1").get();
 return {entries,win,evidence,cutoffs:safeCutoffs(db),needRecovery:dirty||!!pending||!setting(db,'okx_account_uid')};
}
export function commitSync(db,input,{now=Date.now(),fault=()=>{}}={}){
 if(!Number.isSafeInteger(now)||now<=0)throw Error('bad-time');
 db.exec('BEGIN IMMEDIATE');
 try{
   const plan=prepareSync(db,input);
   const {evidence,entries,win,cutoffs}=plan;
   if(!setting(db,'phone_r5_initial_windows'))put(db,'phone_r5_initial_windows',JSON.stringify(localSyncContext(db,input.uid).evidence));
   db.exec(journalSQL);
   if(!setting(db,'okx_account_uid')){
     put(db,'okx_account_uid',input.uid);
     put(db,'phone_r5_association',JSON.stringify({version:1,at:now,matches:evidence.matches,days:evidence.days}));
   }
   for(const inst of instruments)if(setting(db,'phone_r5_cutoff:'+inst)===undefined)put(db,'phone_r5_cutoff:'+inst,String(cutoffs[inst]||0));
   const counts=applyRaw(db,entries,evidence,cutoffs);
   fault('after-raw');
   const {outcomes,newCycles}=syncCycles(db,input,cutoffs,win,now);
   const funding=allocateBills(db,now,outcomes);
   const water=db.prepare("INSERT INTO sync_state(resource,inst_id,query_scope,cursor,coverage_start_ms,last_completed_at_ms,last_success_at_ms,status,gap_note) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(resource,inst_id,query_scope) DO UPDATE SET cursor=COALESCE(excluded.cursor,sync_state.cursor),coverage_start_ms=COALESCE(MIN(sync_state.coverage_start_ms,excluded.coverage_start_ms),sync_state.coverage_start_ms,excluded.coverage_start_ms),last_completed_at_ms=excluded.last_completed_at_ms,last_success_at_ms=COALESCE(excluded.last_success_at_ms,sync_state.last_success_at_ms),status=excluded.status,gap_note=excluded.gap_note");
   for(const [name,c] of win){
     const scope='phone-r5/'+name.slice(c.inst.length+1);
     // If continuity is uncertain do not advance the completed cursor and hide a real gap.
     const complete=!c.historyUnproven&&(c.kind!=='fills'||outcomes[c.inst]==='matched');
     const old=db.prepare('SELECT cursor FROM sync_state WHERE resource=? AND inst_id=? AND query_scope=?').get(c.kind,c.inst,scope)?.cursor;
     const cursor=complete&&Number(c.newest)>Number(old??0)?String(c.newest):null;
     water.run(c.kind,c.inst,scope,cursor,c.oldest??null,now,complete?now:null,complete?'ok':'partial',complete?null:'coverage-or-position-unproven');
   }
   for(const inst of instruments){
     const c=win.get(key(inst,'bills'));
     if(c&&!c.historyUnproven&&Number.isSafeInteger(input.sampleStart)&&input.sampleStart<=now&&input.sampleStart>0){
       const floor=c.scope==='exhausted'?input.sampleStart-89*DAY:Number(c.oldest);
       if(floor>0&&floor<input.sampleStart){
         const k='phone_funding_windows:'+inst, intervals=[...JSON.parse(setting(db,k)??'[]'),[floor,input.sampleStart]].sort((a,b)=>a[0]-b[0]);
         const joined=[];
         for(const row of intervals){const prev=joined.at(-1);if(prev&&row[0]<=prev[1])prev[1]=Math.max(prev[1],row[1]);else joined.push(row);}
         put(db,k,JSON.stringify(joined));
       }
     }
   }
   const pending=db.prepare("SELECT COUNT(*) n FROM phone_sync_ledger WHERE kind='fills' AND note IS NOT NULL").get().n;
   const summary={at:now,counts,newCycles,funding,pending,positions:outcomes,
     coverage:[...win.values()].filter(c=>c.historyUnproven).length};
   put(db,'phone_r5_last_sync',JSON.stringify(summary));
   fault('before-commit');
   db.exec('COMMIT');
   return summary;
 }catch(e){db.exec('ROLLBACK');throw e;}
}
