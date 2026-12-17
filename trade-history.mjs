import { loadEvidence, moneyEvents, ordinaryEvidence, strategyEvidence, cycleFundingEntries, exactSum } from './history-evidence.mjs';
import { parseDecimal, addDecimals } from './shared/decimal.mjs';
import { readCycleFunding, summarizeCycleFinancials } from './shared/trade-cycle-financials.mjs';

const pageSize = 20;
const closedStatus = 'zero-candidate';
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

export function queryTradeHistory(db, { view, instrument, direction, profit, start, end, page, sort } = {}) {
  const index = loadEvidence(db);
  const strategy = strategyEvidence(db,index);
  const cycles = db.selectObjects(`SELECT CAST(c.cycle_id AS TEXT) AS cycleId, c.inst_id AS instId,
      c.pos_side AS posSide, c.status, c.opened_at_ms AS openedAt, c.closed_at_ms AS closedAt,
      c.source_start_ms AS sourceStart, c.issues_json, i.settle_ccy AS currency
    FROM trade_cycles AS c LEFT JOIN instrument_specs AS i ON i.inst_id = c.inst_id
    WHERE c.superseded_at_ms IS NULL
    ORDER BY COALESCE(c.source_start_ms, c.opened_at_ms) DESC NULLS LAST, c.cycle_id DESC`);
  const fills = db.selectObjects(`SELECT CAST(c.cycle_id AS TEXT) AS cycleId, f.pnl, f.fee, f.fee_ccy, f.filled_at_ms
    FROM trade_cycle_fills AS l
    JOIN trade_cycles AS c ON c.cycle_id = l.cycle_id AND c.inst_id = l.inst_id AND c.superseded_at_ms IS NULL
    JOIN fills AS f ON f.inst_id = l.inst_id AND f.trade_id = l.trade_id`);
  const byCycle = Map.groupBy(fills, fill => fill.cycleId);
  const funding = readFunding(db);
  const complete = cycles.filter(cycle => cycle.status === closedStatus).length;
  const other = cycles.length - complete;
  const matches = [];

  for (const cycle of view === 'strategy' ? [] : cycles) {
    if ((cycle.status === closedStatus) !== (view !== 'other')) continue;
    if (instrument && cycle.instId !== instrument) continue;
    if (direction && cycle.posSide !== direction) continue;
    const cycleFills = byCycle.get(cycle.cycleId) ?? [];
    const openedAt = validTime(cycle.openedAt);
    const closedAt = validTime(cycle.closedAt);
    if (start || end) {
      const firstFill = cycleFills.reduce((earliest, fill) =>
        Math.min(earliest, validTime(fill.filled_at_ms) ?? Infinity), Infinity);
      const timestamp = openedAt ?? validTime(cycle.sourceStart) ?? validTime(firstFill);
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
      financials, result, issuesJson: cycle.issues_json });
  }

  if (view === 'strategy') for (const record of strategy.items) {
    const result=outcome(record.netWithFunding);
    const date=validTime(record.openedAt)===null ? null : shanghaiDay(record.openedAt);
    if ((instrument && record.instId!==instrument) || (direction && record.posSide!==direction) ||
        (profit && profit!==result) || ((start || end) && (!date || (start && date<start) || (end && date>end)))) continue;
    const { cycleId,instId,posSide,status,label,openedAt,closedAt,fillCount,financials,netWithFunding }=record;
    matches.push({cycleId,instId,posSide,status,label,openedAt,closedAt,fillCount,financials,netWithFunding,result,issuesJson:'[]'});
  }
  const compareTime=(a,b,asc=false)=>{
    const l=a.openedAt, r=b.openedAt;
    if (l===null || r===null) return (l===null)-(r===null);
    return asc?l-r:r-l;
  };
  if (sort==='oldest' || view==='strategy') matches.sort((a,b)=>compareTime(a,b,sort==='oldest'));
  if (sort==='profit-desc' || sort==='profit-asc') matches.sort((a,b)=>{
    const x=parseDecimal(view==='strategy'?a.netWithFunding:a.financials.net);
    const y=parseDecimal(view==='strategy'?b.netWithFunding:b.financials.net);
    if (!x || !y) return Number(!x)-Number(!y);
    const delta=addDecimals(x,y,-1n).units;
    return (sort==='profit-asc'?1:-1)*(delta>0n?1:delta<0n?-1:0);
  });
  const pages = Math.max(1, Math.ceil(matches.length / pageSize));
  const current = Number.isSafeInteger(page) ? Math.max(1, Math.min(page, pages)) : 1;
  return {
    complete, other, strategies:strategy.items.length,total: matches.length, page: current, pages,
    independentEvents:moneyEvents(index),
    strategyOverview:view==='strategy'?{financials:strategy.financials,sharedFunding:strategy.sharedFunding}:null,
    records: matches.slice((current - 1) * pageSize, current * pageSize)
      .map(({ issuesJson, ...record }) => ({ ...record, issues: JSON.parse(issuesJson) })),
  };
}

export function queryTradeDetail(db, cycleId) {
  const index=loadEvidence(db);
  if (typeof cycleId==='string' && cycleId.startsWith('BTC-')) {
    const strategy=strategyEvidence(db,index);
    const item=strategy.items.find(r=>r.id===cycleId);
    return item?{...item,isStrategy:true}:null;
  }
  const cycle = db.selectObject(`SELECT c.inst_id AS instId, c.pos_side AS posSide, c.status,
      c.opened_at_ms, c.closed_at_ms, c.opened_precision, c.closed_precision, c.issues_json, i.settle_ccy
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
      o.ord_id AS matched_order_id,
      NULLIF(json_extract(o.raw_json,'$.lever'),'') AS leverage,
      NULLIF(json_extract(o.raw_json,'$.tdMode'),'') AS marginMode,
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
  return {
    cycleId, instId, posSide, status, leverage:unique('leverage'),marginMode:unique('marginMode'),
    netWithFunding:financials.funding.count && !financials.funding.missing?exactSum([financials.net,financials.funding.amount]):null,
    hasR4:index.size>0, groups:evidence.groups, orderEvidence:[...evidence.orders.entries()], moneyEvents:[...evidence.money,...fundingEntries],
    opened: storedTime(cycle.opened_at_ms, cycle.opened_precision),
    end: storedTime(cycle.closed_at_ms, cycle.closed_precision),
    issues: JSON.parse(cycle.issues_json), fillCount: fills.length,
    orderCount: new Set(fills.map(fill => fill.matched_order_id).filter(Boolean)).size,
    financials,
    fills: fills.map(({ time_precision, matched_bill, algoIds, leverage: _leverage, marginMode: _mode, ...fill }) => ({
      evidencePhase:evidence.phases.get(fill.trade_id) ?? null,
      liquidation:evidence.liquidation.has(fill.trade_id),
      ...fill, time: storedTime(fill.filled_at_ms, time_precision),
      matched_bill: matched_bill === null ? null : JSON.parse(matched_bill),
      algoIds: JSON.parse(algoIds),
    })),
  };
}
