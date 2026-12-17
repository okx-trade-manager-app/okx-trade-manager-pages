import { loadEvidence, moneyEvents, ordinaryEvidence, strategyEvidence, cycleFundingEntries, exactSum } from './history-evidence.mjs';
import { parseDecimal, addDecimals, decimalZero } from './shared/decimal.mjs';
import { readCycleFunding, summarizeCycleFinancials } from './shared/trade-cycle-financials.mjs';

const pageSize = 20;
const closedStatus = 'zero-candidate';
const historicalMarker='historical-position-verified';
export function verifyCycle(c, fills, financials) {
  const issues=JSON.parse(c.issues_json);
  const historical=issues.includes(historicalMarker);
  const reasons=issues.filter(i=>i!==historicalMarker);
  if (c.status!==closedStatus) return {verified:false,reasons};
  if (financials.net===null) reasons.push('交易金额或手续费待核对');
  const goodTimes=Number.isSafeInteger(c.openedAt)&&Number.isSafeInteger(c.closedAt)&&c.openedAt<=c.closedAt;
  if (!historical) {
    const linked=fills.length>=2&&fills.length===c.sourceCount&&new Set(fills.map(r=>r.trade_id)).size===fills.length&&
      fills.every(r=>r.synced&&r.matched_order_id&&r.pos_side===c.posSide&&['buy','sell'].includes(r.side)&&
        parseDecimal(r.size)?.units>0n&&Number.isSafeInteger(r.filled_at_ms))&&
      new Set(fills.map(r=>r.marginMode)).size===1&&['cross','isolated'].includes(fills[0]?.marginMode);
    let flat=false;
    if(linked&&goodTimes){
      const rows=[...fills].sort((a,b)=>a.filled_at_ms-b.filled_at_ms);
      let q=decimalZero,valid=rows[0].filled_at_ms===c.openedAt&&rows.at(-1).filled_at_ms===c.closedAt;
      for(const group of Map.groupBy(rows,r=>r.filled_at_ms).values()){
        const changes=group.map(r=>(c.posSide==='long')===(r.side==='buy')?1n:-1n);
        if(new Set(changes).size>1)valid=false;
        for(const [i,r] of group.entries())q=addDecimals(q,parseDecimal(r.size),changes[i]);
        if(q.units<0n||(q.units===0n&&group.at(-1)!==rows.at(-1)))valid=false;
      }
      flat=valid&&q.units===0n;
    }
    if (!flat||c.pendingGap) reasons.push('成交覆盖、顺序或持仓归并待核对');
  }
  return {verified:goodTimes&&!reasons.length,reasons};
}
const table=(db,n)=>!!db.selectObject('SELECT 1 FROM sqlite_schema WHERE name=?',[n]);
export function fundingContext(db){
  const windows=new Map(db.selectObjects("SELECT key,value FROM app_settings WHERE key LIKE 'phone_funding_windows:%'").map(r=>[r.key.split(':')[1],JSON.parse(r.value)]));
  const bills=db.selectObjects("SELECT b.inst_id,b.ts_ms,b.mgn_mode,json_extract(b.raw_json,'$.posSide') AS pos_side FROM bills b WHERE b.bill_type='8' AND b.bill_subtype IN ('173','174') AND NOT EXISTS(SELECT 1 FROM funding_allocations a WHERE a.bill_id=b.bill_id AND a.inst_id=b.inst_id) ORDER BY b.ts_ms");
  return {windows,bills};
}
export function cycleFunding(c, financials, verification, ctx, live, marginMode) {
  const f=financials.funding;
  const unresolved=ctx.bills.some(b=>b.inst_id===c.instId&&b.ts_ms>=c.openedAt&&b.ts_ms<=c.closedAt&&
    (!b.pos_side||b.pos_side==='net'||b.pos_side===c.posSide)&&(!b.mgn_mode||!marginMode||b.mgn_mode===marginMode));
  const covered=verification.verified&&ctx.windows.get(c.instId)?.some(([a,b])=>a<=c.openedAt&&b>=c.closedAt+3600000);
  const state=unresolved||f.missing||(live&&!covered)?'pending':f.count?'allocated':covered?'zero':'pending';
  return {fundingStatus:state,netWithFunding:state==='pending'?null:exactSum([financials.net,f.count?f.amount:'0'])};
}
export function syncFlag(db) {
 return table(db,'phone_sync_ledger')?"EXISTS(SELECT 1 FROM phone_sync_ledger j WHERE j.kind='fills' AND j.inst_id=f.inst_id AND j.origin_id=f.trade_id AND j.note IS NULL)":"0";
}
export function gapFlag(db){
 return table(db,'phone_sync_ledger')?"EXISTS(SELECT 1 FROM phone_sync_ledger j JOIN fills f ON f.inst_id=j.inst_id AND f.trade_id=j.origin_id WHERE j.kind='fills' AND j.inst_id=c.inst_id AND j.note IN ('closed-gap','unassigned') AND (f.pos_side=c.pos_side OR f.pos_side IS NULL) AND j.ts_ms BETWEEN c.opened_at_ms AND c.closed_at_ms)":"0";
}
const day = new Intl.DateTimeFormat('en', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
});

function validTime(time) {
  return Number.isSafeInteger(time) && time >= 0 && time <= 8640000000000000 ? time : null;
}

function storedTime(time, precision) {
  if (validTime(time) === null) return null;
  const millisecond = precision !== 'second' && (precision === 'millisecond' || time % 1000 !== 0);
  return { ms: time, precision: millisecond ? 'millisecond' : 'second' };
}

function settlementCurrency(instId, currency) {
  return currency || (instId.endsWith('-USDT-SWAP') ? 'USDT' : null);
}

function readFunding(db, cycleId) {
  return readCycleFunding({
    prepare: sql => ({ all: (...bindings) => db.selectObjects(sql, bindings.length ? bindings : undefined) }),
  }, cycleId).byCycle;
}

function shanghaiDay(timestamp) {
  const parts = Object.fromEntries(day.formatToParts(timestamp).map(({ type, value }) => [type, value]));
  return [parts.year.padStart(4, '0'), parts.month, parts.day].join('-');
}

function outcome(net) {
  const amount = parseDecimal(net);
  if (amount === null) return 'incomplete';
  if (amount.units > 0n) return 'profit';
  if (amount.units < 0n) return 'loss';
  return 'even';
}

export function queryTradeHistory(db, { view, instrument, direction, profit, start, end, page, sort, dateBasis, allRecords=false, reviewState='', limit=20, anchor } = {}) {
  const reviewed=new Set(db.selectObjects('SELECT CAST(cycle_id AS TEXT) id FROM trade_reviews').map(r=>r.id));
  if(table(db,'phone_reviews'))for(const r of db.selectObjects('SELECT ref,deleted FROM phone_reviews')) {
    if(r.deleted)reviewed.delete(r.ref);else reviewed.add(r.ref);
  }
  const pageSize=[20,50,100].includes(Number(limit))?Number(limit):20;
  const keep=id=>!reviewState||(reviewState==='done')===reviewed.has(id);
  const index = loadEvidence(db);
  const strategy = strategyEvidence(db,index);
  const cycles = db.selectObjects(`SELECT CAST(c.cycle_id AS TEXT) AS cycleId, c.inst_id AS instId,
      c.pos_side AS posSide, c.status, c.opened_at_ms AS openedAt, c.closed_at_ms AS closedAt,
      c.source_start_ms AS sourceStart,c.source_fill_count AS sourceCount,${gapFlag(db)} AS pendingGap, c.issues_json, i.settle_ccy AS currency
    FROM trade_cycles AS c LEFT JOIN instrument_specs AS i ON i.inst_id = c.inst_id
    WHERE c.superseded_at_ms IS NULL
    ORDER BY COALESCE(c.source_start_ms, c.opened_at_ms) DESC NULLS LAST, c.cycle_id DESC`);
  const fills = db.selectObjects(`SELECT CAST(c.cycle_id AS TEXT) AS cycleId, f.pnl, f.fee, f.fee_ccy, f.filled_at_ms,f.trade_id,f.size,f.side,f.pos_side,o.ord_id AS matched_order_id,o.trade_mode AS marginMode,${syncFlag(db)} AS synced
    FROM trade_cycle_fills AS l
    JOIN trade_cycles AS c ON c.cycle_id = l.cycle_id AND c.inst_id = l.inst_id AND c.superseded_at_ms IS NULL
    JOIN fills AS f ON f.inst_id = l.inst_id AND f.trade_id = l.trade_id LEFT JOIN orders o ON f.ord_id=o.ord_id AND f.inst_id=o.inst_id`);
  const byCycle = Map.groupBy(fills, fill => fill.cycleId);
  const funding = readFunding(db);
  const complete = cycles.filter(cycle => cycle.status === closedStatus).length;
  const other = cycles.length - complete;
  const matches = [];

  for (const cycle of view === 'strategy' ? [] : cycles) {
    if ((cycle.status === closedStatus) !== (view !== 'other')) continue;
    if (!keep(cycle.cycleId)||(instrument && cycle.instId !== instrument)) continue;
    if (direction && cycle.posSide !== direction) continue;
    const cycleFills = byCycle.get(cycle.cycleId) ?? [];
    const openedAt = validTime(cycle.openedAt);
    const closedAt = validTime(cycle.closedAt);
    if (start || end) {
      const timestamp = dateBasis === 'open' ? openedAt : closedAt;
      if (timestamp === null) continue;
      const date = shanghaiDay(timestamp);
      if ((start && date < start) || (end && date > end)) continue;
    }

    const currency = settlementCurrency(cycle.instId, cycle.currency);
    const financials = summarizeCycleFinancials(cycleFills, currency, funding.get(cycle.cycleId));
    const result = outcome(financials.net);
    if (profit && result !== profit) continue;
    const { cycleId, instId, posSide, status } = cycle;
    matches.push({ cycleId, instId, posSide, status, openedAt, closedAt, fillCount: cycleFills.length,
      financials, result, verification:verifyCycle(cycle,cycleFills,financials), issuesJson: cycle.issues_json });
  }

  if (view === 'strategy') for (const record of strategy.items) {
    const result=outcome(record.netWithFunding);
    const dateTime=dateBasis==='open'?record.openedAt:record.closedAt;
    const date=validTime(dateTime)===null ? null : shanghaiDay(dateTime);
    if (!keep(record.cycleId)||(instrument && record.instId!==instrument) || (direction && record.posSide!==direction) ||
        (profit && profit!==result) || ((start || end) && (!date || (start && date<start) || (end && date>end)))) continue;
    const { cycleId,instId,posSide,status,label,openedAt,closedAt,fillCount,financials,netWithFunding }=record;
    matches.push({cycleId,instId,posSide,status,label,openedAt,closedAt,fillCount,financials,netWithFunding,result,issuesJson:'[]'});
  }
  const compareTime=(a,b,asc=false)=>{
    const l=view==='other'?(a.closedAt??a.openedAt):a.closedAt;
    const r=view==='other'?(b.closedAt??b.openedAt):b.closedAt;
    if (l===null || r===null) return (l===null)-(r===null);
    return asc?l-r:r-l;
  };
  if (view!=='other' || sort==='oldest') matches.sort((a,b)=>compareTime(a,b,sort==='oldest'));
  if (sort==='profit-desc' || sort==='profit-asc') matches.sort((a,b)=>{
    const x=parseDecimal(view==='strategy'?a.netWithFunding:a.financials.net);
    const y=parseDecimal(view==='strategy'?b.netWithFunding:b.financials.net);
    if (!x || !y) return Number(!x)-Number(!y);
    const delta=addDecimals(x,y,-1n).units;
    return (sort==='profit-asc'?1:-1)*(delta>0n?1:delta<0n?-1:0);
  });
  const pages = Math.max(1, Math.ceil(matches.length / pageSize));
  const anchorIndex=anchor?matches.findIndex(row=>row.cycleId===anchor):-1;
  if(anchorIndex>=0)page=1+Math.floor(anchorIndex/pageSize);
  const current = Number.isSafeInteger(page) ? Math.max(1, Math.min(page, pages)) : 1;
  return {
    complete, other, strategies:strategy.items.length,total: matches.length, page: current, pages,
    independentEvents:moneyEvents(index),
    strategyOverview:view==='strategy'?{financials:strategy.financials,sharedFunding:strategy.sharedFunding}:null,
    records: (allRecords ? matches : matches.slice((current - 1) * pageSize, current * pageSize))
      .map(({ issuesJson, ...record }) => ({ ...record, reviewed:reviewed.has(record.cycleId), issues: JSON.parse(issuesJson) })),
  };
}

function recordedSpec(db,instId,at){
 const s=db.selectObject(`SELECT contract_value AS value,contract_value_ccy AS ccy,contract_multiplier AS multiplier,
   json_extract(raw_json,'$.effectiveFromMs') AS start,json_extract(raw_json,'$.effectiveUntilMs') AS end,
   updated_at_ms AS observed FROM instrument_specs WHERE inst_id=?`,[instId]);
 if(s&&Number.isFinite(at)&&((Number.isSafeInteger(s.start)&&Number.isSafeInteger(s.end)&&s.start<=at&&at<=s.end)||s.observed===at))
  return {value:s.value,ccy:s.ccy,multiplier:s.multiplier,at};
 return null;
}
export function queryTradeDetail(db, cycleId) {
  const index=loadEvidence(db);
  if (typeof cycleId==='string' && cycleId.startsWith('BTC-')) {
    const strategy=strategyEvidence(db,index);
    const item=strategy.items.find(r=>r.id===cycleId);
    return item?{...item,isStrategy:true,instrumentSpec:recordedSpec(db,item.instId,item.opened?.ms)}:null;
  }
  const cycle = db.selectObject(`SELECT c.inst_id AS instId, c.pos_side AS posSide, c.status,
      c.opened_at_ms,c.closed_at_ms,c.opened_at_ms AS openedAt,c.closed_at_ms AS closedAt,c.source_fill_count AS sourceCount,${gapFlag(db)} AS pendingGap,c.opened_precision, c.closed_precision, c.issues_json, i.settle_ccy
    FROM trade_cycles AS c LEFT JOIN instrument_specs AS i ON i.inst_id = c.inst_id
    WHERE c.cycle_id = CAST(? AS INTEGER) AND c.superseded_at_ms IS NULL`, [cycleId]);
  if (!cycle) return null;

  const fills = db.selectObjects(`SELECT f.trade_id, f.filled_at_ms, f.side, f.pos_side,
      f.size, f.price, f.fee, f.fee_ccy, f.pnl, f.ord_id, f.sub_type, f.bill_id, l.phase, l.sequence,
      COALESCE(json_extract(f.raw_json, '$.timePrecision'),
        CASE WHEN json_extract(f.raw_json, '$.fillTime') = CAST(f.filled_at_ms AS TEXT)
          AND length(CAST(f.filled_at_ms AS TEXT)) = 13 THEN 'millisecond'
          WHEN json_type(f.raw_json, '$.csvLine') IS NOT NULL AND f.filled_at_ms % 1000 = 0 THEN 'second' END
      ) AS time_precision,
      o.ord_id AS matched_order_id,${syncFlag(db)} AS synced,
      NULLIF(json_extract(o.raw_json,'$.lever'),'') AS leverage,
      COALESCE(o.trade_mode,NULLIF(json_extract(o.raw_json,'$.tdMode'),'')) AS marginMode,
      CASE WHEN b.bill_id IS NOT NULL THEN json_object('id', b.bill_id, 'type', b.bill_type,
        'subtype', b.bill_subtype, 'ms', b.ts_ms) END AS matched_bill,
      (SELECT json_group_array(a.algo_id ORDER BY a.algo_id)
        FROM algo_order_links AS al
        JOIN algo_orders AS a ON a.algo_id = al.algo_id AND a.inst_id = al.inst_id
        WHERE al.ord_id = o.ord_id AND al.inst_id = o.inst_id) AS algoIds
    FROM trade_cycle_fills AS l
    JOIN fills AS f ON f.inst_id = l.inst_id AND f.trade_id = l.trade_id
    LEFT JOIN orders AS o ON o.ord_id = f.ord_id AND o.inst_id = f.inst_id
    LEFT JOIN bills AS b ON b.bill_id = f.bill_id AND b.inst_id = f.inst_id
    WHERE l.cycle_id = CAST(? AS INTEGER) AND l.inst_id = ?
    ORDER BY l.sequence NULLS LAST, f.filled_at_ms NULLS LAST, f.trade_id`, [cycleId, cycle.instId]);
  const { instId, posSide, status } = cycle;
  const allocations = readFunding(db, cycleId).get(cycleId);
  const financials = summarizeCycleFinancials(fills, settlementCurrency(instId, cycle.settle_ccy), allocations);
  const evidence=ordinaryEvidence(index,cycleId,fills);
  const fundingEntries=cycleFundingEntries(db,cycleId);
  const unique=field=>{const values=[...new Set(fills.map(r=>r[field]).filter(Boolean))];return values.length===1?String(values[0]):null;};
  const verification=verifyCycle(cycle,fills,financials);
  const instrumentSpec=recordedSpec(db,instId,cycle.opened_at_ms);
  return {
    cycleId, instId, posSide, status, verification,...(instrumentSpec?{instrumentSpec}:{}), leverage:fills.every(r=>parseDecimal(r.leverage)?.units>0n)?unique('leverage'):null,marginMode:unique('marginMode'),
    ...cycleFunding(cycle,financials,verification,fundingContext(db),fills.some(r=>r.synced),unique('marginMode')),
    hasR4:index.size>0, groups:evidence.groups, orderEvidence:[...evidence.orders.entries()], moneyEvents:[...evidence.money,...fundingEntries],
    opened: storedTime(cycle.opened_at_ms, cycle.opened_precision),
    end: storedTime(cycle.closed_at_ms, cycle.closed_precision),
    issues: JSON.parse(cycle.issues_json), fillCount: fills.length,
    orderCount: new Set(fills.map(fill => fill.matched_order_id).filter(Boolean)).size,
    financials,
    fills: fills.map(({ time_precision, matched_bill, algoIds, leverage: _leverage, marginMode: _mode, ...fill }) => ({
      evidencePhase:evidence.phases.get(fill.trade_id) ?? null,
      liquidation:evidence.liquidation.has(fill.trade_id)||(fill.synced===1&&['104','105'].includes(fill.sub_type)),
      ...fill, time: storedTime(fill.filled_at_ms, time_precision),
      matched_bill: matched_bill === null ? null : JSON.parse(matched_bill),
      algoIds: JSON.parse(algoIds),
    })),
  };
}
