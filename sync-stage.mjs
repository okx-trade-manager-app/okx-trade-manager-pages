import { instruments } from './okx-read.mjs';
import { unix } from './sync-pull.mjs';
import { addDecimals, decimalText, decimalZero, parseDecimal } from './shared/decimal.mjs';
import { groupTradeFills,isTradeAnomaly } from './shared/group-trade-fills.mjs';

const catalog={
  orders:['orders','ord_id','COALESCE(updated_at_ms,created_at_ms)','ordId',['uTime','cTime']],
  fills:['fills','trade_id','filled_at_ms','tradeId',['fillTime','ts']],
  bills:['bills','bill_id','ts_ms','billId',['ts']],
  algos:['algo_orders','algo_id','COALESCE(updated_at_ms,created_at_ms)','algoId',['uTime','cTime']],
};
const id=v=>typeof v==='string'&&/^\d{1,30}$/.test(v);
const fixedDecimal=v=>typeof v==='string'&&v.length<=60&&parseDecimal(v);
const iso=(r,fields)=>Number(unix(r,fields))||null;
const side=r=>['long','short'].includes(r.posSide);
const margin=r=>['cross','isolated'].includes(r);
const rollup=(a,v)=>addDecimals(a,parseDecimal(v)??decimalZero);
const bucket=r=>[r.instId,r.posSide,r.mgnMode].join('/');

export function localSyncContext(db,uid) {
  const linked=db.prepare("SELECT value FROM app_settings WHERE key='okx_account_uid'").get()?.value;
  const evidence={};
  for(const inst of instruments){
    const dates={};
    for(const [kind,[table,,clock]] of Object.entries(catalog))
      dates[kind]=db.prepare('SELECT max('+clock+') as t FROM '+table+' WHERE inst_id=?').get(inst)?.t??null;
    evidence[inst]=dates;
  }
  return {account:linked?(linked===uid?'matched':'mismatch'):'unbound',evidence};
}

// stage is a different SQLite connection (in-memory in the browser). Source opens read-only.
export function stagePreview(source,stage,{uid,chunks,startPositions,endPositions},proofAccount='unbound') {
  const context=localSyncContext(source,uid);
  if(context.account==='unbound')context.account=proofAccount;
  if(context.account==='mismatch')throw Error('account-mismatch');
  stage.exec("CREATE TABLE IF NOT EXISTS staged (kind TEXT,inst TEXT,oid TEXT,ts INTEGER NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(kind,inst,oid)); CREATE TABLE IF NOT EXISTS water (kind TEXT,inst TEXT,scope TEXT,newest INTEGER,oldest INTEGER,complete INTEGER,PRIMARY KEY(kind,inst,scope));");
  const stageRow=stage.prepare("INSERT INTO staged VALUES(?,?,?,?,?) ON CONFLICT(kind,inst,oid) DO UPDATE SET ts=excluded.ts,payload=excluded.payload WHERE staged.kind IN ('orders','algos') AND staged.ts<excluded.ts");
  const lookupStage=stage.prepare('SELECT ts,payload FROM staged WHERE kind=? AND inst=? AND oid=?');
  const setWater=stage.prepare("INSERT INTO water VALUES(?,?,?,?,?,?) ON CONFLICT(kind,inst,scope) DO UPDATE SET newest=excluded.newest,oldest=excluded.oldest,complete=excluded.complete");
  const result={account:context.account,counts:{},coverage:[],cycles:[],inventory:[],unallocatedFunding:0,rejected:0,conflicts:0,
    certainty:'preview-only',officialWrites:0};
  const newFills=[],newBills=[],orderModes=new Map(),payloadKeys={
    orders:['ordId','state','tdMode','posSide','accFillSz','ordType','cTime','uTime','algoId'],
    fills:['tradeId','ordId','billId','side','posSide','subType','fillSz','fillPx','fillPnl','fee','feeCcy','fillTime','ts'],
    bills:['billId','type','subType','ordId','tradeId','ts','ccy','pnl','balChg','posSide','mgnMode','sz'],
    algos:['algoId','ordId','ordType','state','cTime','uTime'],
  };
  const scopedRows=new Map(),dirtyKeys=new Set(),fundingRules=new Set(['173','174']);
  stage.exec('BEGIN');
  try{
    for(const c of chunks){
      const kind=c.kind==='recentOrders'?'orders':c.kind;
      if(!Object.hasOwn(catalog,kind)||!instruments.includes(c.inst)||c.rows.length>1200)throw Error('invalid-batch');
      const [, , , idName,timeNames]=catalog[kind];
      let rejected=0;
      for(const raw of c.rows){
        const clock=iso(raw,timeNames);
        if(raw.instId!==c.inst||!id(raw[idName])||!clock){rejected++;result.rejected++;continue;}
        const r={instId:c.inst};
        for(const name of payloadKeys[kind])if(typeof raw[name]==='string'&&raw[name].length<=128)r[name]=raw[name];
        const key=[kind,c.inst,r[idName]].join('/');
        const earlier=scopedRows.get(key);
        const stateChanged=earlier&&earlier.clock===clock&&(earlier.r.state!==r.state||earlier.r.accFillSz!==r.accFillSz);
        const immutableConflict=earlier&&(kind==='fills'||kind==='bills')&&payloadKeys[kind].some(name=>
          name!=='ts'&&r[name]!==undefined&&earlier.r[name]!==undefined&&r[name]!==earlier.r[name]);
        if(stateChanged||immutableConflict){if(!dirtyKeys.has(key))result.conflicts++;dirtyKeys.add(key);continue;}
        if(!earlier||clock>earlier.clock)scopedRows.set(key,{kind,inst:c.inst,clock,oid:r[idName],r});
      }
      const complete=!rejected&&['overlap','exhausted'].includes(c.scope)&&!c.historyUnproven;
      const resource=[c.kind,c.ordType,c.state].filter(Boolean).join('/');
      setWater.run(kind,c.inst,resource,c.newest??null,c.oldest??null,complete?1:0);
      result.coverage.push({kind,inst:c.inst,resource,pages:c.pages,scope:c.scope,complete,oldest:c.oldest??null,newest:c.newest??null,boundary:c.requestedStart??null});
    }
    for(const [key,{kind,inst,clock,oid,r}] of scopedRows) {
      if(dirtyKeys.has(key))continue;
      const saved=lookupStage.get(kind,inst,oid);
      const old=saved&&JSON.parse(saved.payload);
      if(old&&((kind==='fills'||kind==='bills')?payloadKeys[kind].some(n=>n!=='ts'&&r[n]!==undefined&&old[n]!==undefined&&r[n]!==old[n]):
          saved.ts===clock&&(r.state!==old.state||r.accFillSz!==old.accFillSz))){
        result.conflicts++;continue;
      }
      stageRow.run(kind,inst,oid,clock,JSON.stringify(r));
    }
    stage.exec('COMMIT');
  }catch(e){stage.exec('ROLLBACK');throw e;}
  const rows=stage.prepare('SELECT kind,inst,oid,ts,payload FROM staged ORDER BY kind,inst,ts,oid').all();
  for(const inst of instruments)result.counts[inst]=Object.fromEntries(Object.keys(catalog).map(k=>[k,{new:0,updated:0,already:0,preBoundary:0}]));
  for(const row of rows){
    const {kind,inst,oid,ts}=row, r=JSON.parse(row.payload);
    const [table,col,clock]=catalog[kind];
    const known=source.prepare('SELECT '+clock+' AS ts'+(kind==='orders'?', trade_mode':'')+' FROM '+table+' WHERE inst_id=? AND '+col+'=?').get(inst,oid);
    const mark=context.evidence[inst]?.[kind], counts=result.counts[inst][kind];
    if(kind==='orders'&&margin(r.tdMode))orderModes.set(inst+'/'+r.ordId,r.tdMode);
    if(known){counts[kind!=='fills'&&kind!=='bills'&&known.ts&&ts>known.ts?'updated':'already']++; continue;}
    if(mark&&ts<=mark){counts.preBoundary++;continue;}
    counts.new++;
    if(kind==='fills')newFills.push(r);
    if(kind==='bills'&&r.type==='8'&&fundingRules.has(r.subType)&&r.ccy==='USDT')newBills.push(r);
  }
  const fillRows=[], modeUnknown=new Set();
  for(const r of newFills){
    const mode=orderModes.get(r.instId+'/'+r.ordId)??(id(r.ordId)?source.prepare('SELECT trade_mode FROM orders WHERE inst_id=? AND ord_id=?').get(r.instId,r.ordId)?.trade_mode:null);
    if(!margin(mode)){modeUnknown.add(r.instId);result.rejected++;continue;}
    fillRows.push({inst_id:r.instId+'/'+mode,trade_id:r.tradeId,side:r.side,pos_side:r.posSide,sub_type:r.subType,
      size:fixedDecimal(r.fillSz)?r.fillSz:null,price:fixedDecimal(r.fillPx)?r.fillPx:null,pnl:fixedDecimal(r.fillPnl)?r.fillPnl:null,
      fee:fixedDecimal(r.fee)&&r.feeCcy==='USDT'?r.fee:null,fee_ccy:r.feeCcy,
      filled_at_ms:iso(r,['fillTime','ts']),time_precision:r.fillTime?'millisecond':null,matched_order_id:id(r.ordId)?r.ordId:null});
  }
  const {groups}=groupTradeFills(fillRows);
  const held=r=>Array.isArray(r)?r.filter(p=>instruments.includes(p.instId)&&fixedDecimal(p.pos)&&parseDecimal(p.pos).units!==0n):[];
  const identity=r=>held(r).map(p=>JSON.stringify([p.instId,p.posSide,p.mgnMode,p.posId,p.pos,p.uTime])).sort().join('|');
  const stable=Array.isArray(startPositions)&&Array.isArray(endPositions)&&identity(startPositions)===identity(endPositions);
  const position=new Map();
  const positionInvalid=new Set();
  for(const p of held(endPositions)){
    if(!side(p)||!margin(p.mgnMode)||parseDecimal(p.pos)?.units<0n){positionInvalid.add(p.instId);continue;}
    const k=bucket(p);
    if(position.has(k))positionInvalid.add(p.instId);
    position.set(k,rollup(position.get(k)??decimalZero,p.pos));
  }
  const replay=new Map(),unverified=new Set();
  for(const g of groups){
    const [inst,mode]=g.instId.split('/');
    if(isTradeAnomaly(g.status)){unverified.add(inst);continue;}
    if(g.status==='open'){
      const key=[inst,g.posSide,mode].join('/');
      replay.set(key,rollup(replay.get(key)??decimalZero,g.remaining));
    }
  }
  const currencyComplete=g=>g.fills.every(f=>f.pnl!==null&&f.fee!==null);
  const eligible=inst=>context.account==='matched'&&stable&&!result.conflicts&&
    !modeUnknown.has(inst)&&!unverified.has(inst)&&!positionInvalid.has(inst)&&
    result.coverage.some(c=>c.kind==='fills'&&c.inst===inst&&c.complete)&&
    source.prepare("SELECT COUNT(*) n FROM trade_cycles WHERE inst_id=? AND superseded_at_ms IS NULL AND status='open'").get(inst)?.n===0&&
    !!source.prepare("SELECT 1 AS ok FROM fills f JOIN trade_cycle_fills l ON l.inst_id=f.inst_id AND l.trade_id=f.trade_id JOIN trade_cycles c ON c.cycle_id=l.cycle_id WHERE f.inst_id=? AND f.filled_at_ms=? AND l.phase='close' AND c.status='zero-candidate' AND c.superseded_at_ms IS NULL").get(inst,context.evidence[inst]?.fills??0);
  for(const inst of instruments){
    const lanes=[...new Set([...position.keys(),...replay.keys()])].filter(key=>key.startsWith(inst+'/'));
    const compared=eligible(inst);
    const matched=compared&&lanes.every(k=>addDecimals(position.get(k)??decimalZero,replay.get(k)??decimalZero,-1n).units===0n);
    result.inventory.push({inst,stable,compared,matched,count:lanes.length});
  }
  const closeEnough=g=>result.inventory.some(i=>g.instId.startsWith(i.inst+'/')&&i.matched);
  const funded=new Map();
  const adding=new Set(['open','open-add','add']);
  for(const b of newBills){
    const ts=iso(b,['ts']), value=b.pnl, quantity=fixedDecimal(b.sz);
    if(!fixedDecimal(value)||!quantity||quantity.units<=0n||!margin(b.mgnMode)){
      result.unallocatedFunding++;continue;
    }
    let timingAmbiguous=false;
    const active=groups.filter(g=>!isTradeAnomaly(g.status)&&closeEnough(g)&&g.instId===b.instId+'/'+b.mgnMode&&
      g.start?.ms<=ts&&(!g.end||g.end.ms>=ts)&&(!side(b)||b.posSide===g.posSide));
    const candidates=active.filter(g=>{
      let balance=decimalZero;
      for(const f of g.fills){
        if(f.filled_at_ms===ts||(f.precision==='second'&&Math.floor(f.filled_at_ms/1000)===Math.floor(ts/1000))){
          timingAmbiguous=true;return false;
        }
        if(f.filled_at_ms>ts)break;
        balance=addDecimals(balance,parseDecimal(f.size),adding.has(f.phase)?1n:-1n);
      }
      return g.start.ms<ts&&(!g.end||g.end.ms>ts)&&addDecimals(balance,quantity,-1n).units===0n;
    });
    if(timingAmbiguous||candidates.length!==1){result.unallocatedFunding++;continue;}
    funded.set(candidates[0],rollup(funded.get(candidates[0])??decimalZero,value));
  }
  for(const g of groups){
    const [inst,mode]=g.instId.split('/');
    const certain=!isTradeAnomaly(g.status)&&closeEnough(g);
    const net=certain&&currencyComplete(g)?decimalText(g.fills.reduce((sum,f)=>rollup(rollup(sum,f.pnl),f.fee),decimalZero)):null;
    result.cycles.push({inst,mode,direction:g.posSide,status:certain?g.status:'pending',from:g.start?.ms??null,to:g.end?.ms??null,
      fills:g.fillCount,netExFunding:net,funding:funded.has(g)?decimalText(funded.get(g)):null});
  }
  return result;
}

const utf8=new TextEncoder();
const hex=bytes=>Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
const fromHex=value=>Uint8Array.from(value.match(/../g),b=>parseInt(b,16));
const hash=async s=>hex(await crypto.subtle.digest('SHA-256',utf8.encode(s)));
const verifier=Object.freeze({"key_ops":["verify"],"ext":true,"kty":"EC","x":"8tfZ8dkSwtDFalIWvmPX7yG8ciiZzymAj7qMeV525W4","y":"Vws7doX7YFwgt4inNgHrslm47ReQ8H3IXzhwaJe_R6Q","crv":"P-256"});
const identityTables=[
  ['orders','inst_id,ord_id,state,side,pos_side,trade_mode,price,size,filled_size,fee,created_at_ms,updated_at_ms','inst_id,ord_id'],
  ['fills','inst_id,trade_id,ord_id,bill_id,side,pos_side,price,size,fee,fee_ccy,pnl,filled_at_ms,sub_type','inst_id,trade_id'],
  ['bills','inst_id,bill_id,bill_type,bill_subtype,ccy,mgn_mode,balance_change,fee,pnl,funding_fee,ts_ms','inst_id,bill_id'],
  ['trade_cycles','cycle_id,inst_id,pos_side,opened_at_ms,closed_at_ms,status,source_anchor_trade_id','cycle_id']
];
// This canonical identity excludes credentials, raw export payloads, labels and reviews.
export async function historyFingerprint(db){
  const encoded=[];
  for(const [table,columns,order] of identityTables){
    const select=columns.split(',').map(c=>'CAST('+c+' AS TEXT) AS '+c).join(',');
    encoded.push([table,db.prepare('SELECT '+select+' FROM '+table+' ORDER BY '+order).all()]);
  }
  if(!encoded[1][1].length)throw Error('empty history');
  return hash(JSON.stringify(encoded));
}
export const bindingUID=(salt,uid)=>hash('okx-trade-manager:history-account:v1:'+salt+':'+uid);
export const bindingMessage=x=>utf8.encode(JSON.stringify(['okx-trade-manager:history-proof:v1',x.history,x.salt,x.account]));
export async function checkHistoryProof(db,uid,proof,publicKey=verifier){
  const format=(s,n)=>typeof s==='string'&&s.length===n&&/^[0-9a-f]+$/.test(s);
  if(!proof||proof.v!==1||!publicKey||!format(proof.history,64)||!format(proof.salt,64)||
     !format(proof.account,64)||!format(proof.signature,128))return 'unbound';
  try{
    const key=await crypto.subtle.importKey('jwk',publicKey,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
    if(!await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,fromHex(proof.signature),bindingMessage(proof)))return 'unbound';
    if(await historyFingerprint(db)!==proof.history)return 'unbound';
    return await bindingUID(proof.salt,uid)===proof.account?'matched':'mismatch';
  }catch{return 'unbound';}
}
