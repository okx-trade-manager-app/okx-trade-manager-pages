import { loadEvidence, strategyEvidence } from './history-evidence.mjs';
import { parseDecimal as dec, decimalZero as zero, addDecimals as add, decimalText as text } from './shared/decimal.mjs';
import { summarizeCycleFinancials, readCycleFunding } from './shared/trade-cycle-financials.mjs';
import { verifyCycle, fundingContext, cycleFunding, syncFlag, gapFlag } from './trade-history.mjs';

const DAY=86400000, CN=8*3600000;
export const localDay=ms=>new Date(ms+CN).toISOString().slice(0,10);
export function dateRange(period, now=Date.now(), start='', end=''){
 const today=localDay(now), t=Date.parse(today+'T00:00:00Z'), dow=(new Date(t).getUTCDay()+6)%7;
 const from={today:today,week:localDay(t-dow*DAY),month:today.slice(0,7)+'-01',year:today.slice(0,4)+'-01',
  last7:localDay(t-6*DAY),last30:localDay(t-29*DAY),last180:localDay(t-179*DAY),last365:localDay(t-364*DAY)};
 if(period==='custom'){
   const valid=s=>!s||(/^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s);
   if(!valid(start)||!valid(end)||(start&&end&&start>end))throw Error('bad-date-range');
 }
 return period==='custom'?[start,end]:from[period]?[from[period],today]:['',''];
}
const sum=xs=>xs.length&&xs.every(x=>dec(x)!==null)?text(xs.reduce((a,v)=>add(a,dec(v)),zero)):null;
const signed=(x,y)=>add(dec(x),dec(y),-1n).units;
const ratio=(a,b)=> Number.isFinite(a/b)&&b!==0?a/b:null;
const min=(a,b)=>signed(a,b)<0n?a:b, max=(a,b)=>signed(a,b)>0n?a:b;
function included(m,start,end){
 if(!Number.isSafeInteger(m))return !start&&!end;
 const d=localDay(m);return (!start||d>=start)&&(!end||d<=end);
}
function sources(db){
 const cycles=db.selectObjects("SELECT CAST(c.cycle_id AS TEXT) id,c.inst_id AS instId,c.pos_side AS posSide,c.status,c.opened_at_ms AS openedAt,c.closed_at_ms AS closedAt,c.source_fill_count AS sourceCount,c.issues_json,"+gapFlag(db)+" AS pendingGap FROM trade_cycles c WHERE c.status='zero-candidate' AND c.superseded_at_ms IS NULL");
 const all=db.selectObjects("SELECT CAST(c.cycle_id AS TEXT) cycleId, f.*,o.ord_id AS matched_order_id,o.trade_mode AS marginMode,"+syncFlag(db)+" AS synced FROM trade_cycles c JOIN trade_cycle_fills l ON l.cycle_id=c.cycle_id JOIN fills f ON f.inst_id=l.inst_id AND f.trade_id=l.trade_id LEFT JOIN orders o ON o.ord_id=f.ord_id AND o.inst_id=f.inst_id WHERE c.status='zero-candidate' AND c.superseded_at_ms IS NULL");
 const groups=Map.groupBy(all,r=>r.cycleId), fc=fundingContext(db);
 const allocations=readCycleFunding({prepare:sql=>({all:()=>db.selectObjects(sql)})}).byCycle;
 const ordinary=cycles.map(c=>{
   const fills=groups.get(c.id)??[], f=summarizeCycleFinancials(fills,'USDT',allocations.get(c.id)), v=verifyCycle(c,fills,f);
   const modes=new Set(fills.map(r=>r.marginMode)), funding=cycleFunding(c,f,v,fc,fills.some(r=>r.synced),modes.size===1?fills[0]?.marginMode:null);
   return {...c,kind:'ordinary',pnl:f.pnl.missing?null:f.pnl.amount,fee:f.fee.missing?null:f.fee.amount,net:f.net,
     funding:funding.fundingStatus==='zero'?'0':f.funding.missing?null:f.funding.amount,fundingPending:funding.fundingStatus==='pending'};
 });
 const strat=strategyEvidence(db,loadEvidence(db)).items.map(c=>({...c,kind:'strategy',pnl:c.financials.pnl.missing?null:c.financials.pnl.amount,
  fee:c.financials.fee.missing?null:c.financials.fee.amount,funding:c.financials.funding.amount,net:c.netWithFunding,fundingPending:c.netWithFunding==null}));
 return [...ordinary,...strat];
}
function calc(rows){
 const known=rows.filter(x=>dec(x.net)), up=known.filter(x=>dec(x.net).units>0n),down=known.filter(x=>dec(x.net).units<0n);
 const plus=sum(up.map(x=>x.net)),minus=sum(down.map(x=>x.net));
 const durations=rows.filter(x=>Number.isSafeInteger(x.openedAt)&&Number.isSafeInteger(x.closedAt)&&x.closedAt>=x.openedAt).map(x=>x.closedAt-x.openedAt);
 let running='0',peak='0',draw='0';
 const timed=known.filter(r=>Number.isSafeInteger(r.closedAt)).sort((a,b)=>a.closedAt-b.closedAt||String(a.id??a.orderKey??'').localeCompare(String(b.id??b.orderKey??''),'en',{numeric:true}));
 const groups=Map.groupBy(timed,r=>r.closedAt), curve=[], intraday=[];
 let pointBalance='0';
 for(const row of timed){pointBalance=sum([pointBalance,row.net]);intraday.push([localDay(row.closedAt),pointBalance,row.closedAt]);}
 for(const [when,rs] of [...groups].sort(([a],[b])=>a-b)){
   running=sum([running,...rs.map(x=>x.net)]);
   peak=max(peak,running);draw=max(draw,text(add(dec(peak),dec(running),-1n)));curve.push([localDay(when),running]);
 }
 if(new Set(intraday.map(x=>x[0])).size===1)curve.splice(0,curve.length,...intraday);
 const avgUp=ratio(Number(plus),up.length),avgDown=ratio(Number(minus),down.length);
 return {count:rows.length,known:known.length,wins:up.length,losses:down.length,even:known.length-up.length-down.length,
   winRate:ratio(up.length,known.length),pnl:sum(rows.map(r=>r.pnl)),fee:sum(rows.map(r=>r.fee)),net:sum(rows.map(r=>r.net)),
   funding:sum(rows.filter(r=>dec(r.funding)).map(r=>r.funding)),fundingPending:rows.filter(r=>r.fundingPending).length,
   avgUp,avgDown,payoff:avgUp===null||avgDown===null?null:ratio(avgUp,-avgDown),
   profitFactor:minus===null?null:ratio(Number(plus??'0'),-Number(minus)),
   best:plus===null?null:up.map(r=>r.net).reduce(max),worst:minus===null?null:down.map(r=>r.net).reduce(min),
   draw:known.length===rows.length&&curve.length&&timed.length===rows.length?draw:null,
   avgHold:durations.length===rows.length?ratio(durations.reduce((a,b)=>a+b,0),durations.length):null,
   maxHold:durations.length&&durations.length===rows.length?durations.reduce((a,b)=>Math.max(a,b),0):null,curve};
}
function breakdown(rows,key){
 return [...Map.groupBy(rows,key)].map(([name,rs])=>[name,sum(rs.map(r=>r.net)),rs.length]);
}
const weekOf=d=>localDay(Date.parse(d+'T00:00:00Z')-((new Date(d+'T00:00:00Z').getUTCDay()+6)%7)*DAY);
function grouped(rows, date='closedAt'){
 const dated=rows.filter(r=>Number.isSafeInteger(r[date])).sort((a,b)=>a[date]-b[date]);
 return Object.fromEntries([['day',s=>s],['week',weekOf],['month',s=>s.slice(0,7)]].map(([kind,key])=>[kind,breakdown(dated,r=>key(localDay(r[date])))]));
}
function chartRange(start,end){return [start?Date.parse(start+'T00:00:00+08:00'):null,end?Date.parse(end+'T23:59:59.999+08:00'):null];}
function rawLedger(db, match, start,end,direction){
 const exclusions=db.selectObject("SELECT 1 FROM sqlite_schema WHERE name='historical_reconciliation_evidence'")?
  "AND NOT EXISTS(SELECT 1 FROM historical_reconciliation_evidence e WHERE e.inst_id=f.inst_id AND e.trade_id=f.trade_id AND e.status='verified_non_execution_liquidation_penalty_marker')":"";
 const fills=db.selectObjects("SELECT f.inst_id AS instId,f.pos_side AS posSide,f.filled_at_ms AS closedAt,f.trade_id AS orderKey,f.pnl,f.fee,f.fee_ccy FROM fills f WHERE 1=1 "+exclusions)
   .filter(r=>match(r)&&included(r.closedAt,start,end)).map(r=>({...r,fee:r.fee_ccy==='USDT'?r.fee:null,net:sum([r.pnl,r.fee_ccy==='USDT'?r.fee:null])}));
 const bills=db.selectObjects("SELECT inst_id AS instId,json_extract(raw_json,'$.posSide') AS posSide,ts_ms AS closedAt,bill_id AS orderKey,ccy,funding_fee FROM bills WHERE bill_type='8' AND bill_subtype IN ('173','174')")
   .filter(r=>included(r.closedAt,start,end));
 const funds=bills.filter(match).map(r=>({...r,net:r.ccy==='USDT'?r.funding_fee:null}));
 const notClassified=direction?bills.filter(r=>match({...r,posSide:direction})&&!['long','short'].includes(r.posSide)).length:0;
 const rows=[...fills,...funds].sort((a,b)=>(a.closedAt??Infinity)-(b.closedAt??Infinity));
 const history=calc(rows);
 return {pnl:sum(fills.map(r=>r.pnl)),fee:sum(fills.map(r=>r.fee)),funding:sum(funds.map(r=>r.net)),net:sum(rows.map(r=>r.net)),
  funds:funds.length,fills:fills.length,notClassified,curve:history.curve,curveRange:chartRange(start,end),draw:history.draw,periods:grouped(rows),
  instruments:breakdown(rows,r=>r.instId), directions:breakdown(rows,r=>r.posSide??'unknown')};
}
export function queryStats(db,{period='all',start='',end='',instrument='',direction='',mode='ordinary',now=Date.now(),home=false}={}){
 const records=sources(db);
 const match=r=>(!instrument||r.instId===instrument)&&(!direction||r.posSide===direction);
 function build(range,details=true){
  const [a,b]=range;
  const all=records.filter(r=>match(r)&&included(r.closedAt,a,b));
  const rows=all.filter(r=>mode==='ledger'||r.kind===mode);
  const k=calc(rows),dates=rows.map(r=>r.closedAt).filter(Number.isSafeInteger).sort((x,y)=>x-y);
  const lo=a|| (dates.length?localDay(dates[0]):null),hi=b||(dates.length?localDay(dates.at(-1)):null);
  k.frequency=dates.length&&lo&&hi?ratio(rows.length,1+(Date.parse(hi)-Date.parse(lo))/DAY):null;
  return {...k,curveRange:chartRange(a,b), ...(details?{periods:grouped(rows), instruments:breakdown(rows,r=>r.instId),
   directions:breakdown(rows,r=>r.posSide??'unknown'),classes:breakdown(rows,r=>r.kind), duration:breakdown(rows,r=>{
    if(!Number.isSafeInteger(r.closedAt)||!Number.isSafeInteger(r.openedAt))return '未知';
    const mins=(r.closedAt-r.openedAt)/60000;
    return mins<15?'不足 15 分钟':mins<60?'15–60 分钟':mins<240?'1–4 小时':'4 小时及以上';
   }), ledger:mode==='ledger'?rawLedger(db,match,a,b,direction):null}:{} )};
 }
 return home?Object.fromEntries(['today','last7','last30','last180','last365','month','all'].map(p=>[p,build(dateRange(p,now),false)])):
   build(dateRange(period,now,start,end));
}
