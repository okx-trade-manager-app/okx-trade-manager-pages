import { parseDecimal, addDecimals, decimalText, decimalZero } from './shared/decimal.mjs';
import { summarizeCycleFinancials } from './shared/trade-cycle-financials.mjs';

export function exactSum(values) {
  const parts = values.map(parseDecimal);
  return parts.includes(null) ? null : decimalText(parts.reduce((a,b) => addDecimals(a,b), decimalZero));
}
export const exactEqual = (a, b) => a !== null && b !== null &&
  parseDecimal(a) !== null && parseDecimal(b) !== null &&
  addDecimals(parseDecimal(a), parseDecimal(b), -1n).units === 0n;

// Historical text stamps come from the R4 exports in Beijing time. Preserve source precision.
export function evidenceTime(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(?:\.\d{3})?$/.test(s)) return null;
  const ms = Date.parse(s.replace(' ', 'T') + '+08:00');
  return Number.isFinite(ms) ? ms : null;
}
export function loadEvidence(db) {
  const byStatus = new Map();
  if (!db.selectValue("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='historical_reconciliation_evidence'")) return byStatus;
  for (const { evidence_id: id, status, inst_id: instrument, trade_id: tradeId, bill_id: billId, payload_json } of
    db.selectObjects('SELECT evidence_id,status,inst_id,trade_id,bill_id,payload_json FROM historical_reconciliation_evidence ORDER BY evidence_id')) {
    try {
      const p = JSON.parse(payload_json);
      if (!p || Array.isArray(p) || typeof p !== 'object') continue;
      if (!byStatus.has(status)) byStatus.set(status, []);
      byStatus.get(status).push({ id, instrument, tradeId, billId, p });
    } catch { /* a malformed optional record does not block ordinary transactions */ }
  }
  return byStatus;
}
const records = (index, status) => index.get(status) ?? [];
const matchesCycle = (p, id) => p.cycleId != null && String(p.cycleId) === id;
const verifiedMargin = p => p.link === 'verified_both_exact_collateral_anchors';
const handling = (p, billId, type, timestamp, amount, extra = {}) =>
  ({ type, timestamp, amount, currency: p.ccy || 'USDT', billId, ...extra });

export function moneyEvents(index, cycleId = null) {
  const marginTypes = {
    manual_margin_increase: '手动追加保证金',
    automatic_margin_increase: '自动追加保证金',
    margin_decrease: '减少保证金',
  };
  const margin = records(index, 'verified_nontrade_margin_event')
    .filter(({p}) => cycleId === null ? !verifiedMargin(p) : verifiedMargin(p) && matchesCycle(p,cycleId))
    .map(({p}) => handling(p,p.billId,marginTypes[p.kind] ?? '保证金调整',evidenceTime(p.time),p.collateralChange,
      { category:'margin', associated:cycleId !== null, instrument:p.symbol }));
  const liquidation = records(index, 'verified_liquidation_execution_exists_do_not_duplicate_ledger');
  if (cycleId === null) {
    const cash = [
      ...records(index,'verified_nontrade_transfer_no_pnl').map(({p}) => handling(p,p.billId,'资金划转',evidenceTime(p.time),p.accountChange,{ category:'transfer', instrument:p.sym })),
      ...records(index,'verified_non_execution_system_cash_event').map(({p}) => handling(p,p.billId,p.type === '穿仓代偿' ? '穿仓代偿' : '强平惩罚费',evidenceTime(p.time),p.accountChange,{ category:'special', instrument:p.sym })),
    ];
    return [...margin,...cash,...liquidation.filter(({p})=>!p.linkedNormalCycle).map(({p}) =>
      handling(p,p.billId,'强平成交（未关联）',evidenceTime(p.time),null,{ category:'liquidation', instrument:p.sym, tradeId:p.tradeId }))]
      .sort((a,b)=>(b.timestamp??-1)-(a.timestamp??-1));
  }
  const penalties = records(index,'verified_non_execution_liquidation_penalty_marker')
    .filter(({p})=>String(p.existingCycleId)===cycleId)
    .map(({p})=>handling(p,p.penaltyBillId,'强平惩罚费',evidenceTime(p.time),p.penalty,{category:'special',associated:true}));
  return [...margin,...penalties];
}

export function ordinaryEvidence(index, cycleId, fills) {
  const fillIds = new Set(fills.map(f=>f.trade_id));
  const phases = new Map();
  for (const [status, field, source] of [
    ['verified_historical_execution_phase','new','资金链推算'],
    ['verified_historical_execution_phase_api_collateral','newPhase','API 成交与保证金账单核对'],
  ]) for (const {p,tradeId} of records(index,status)) {
    if (matchesCycle(p,cycleId) && fillIds.has(tradeId) && ['open','add','reduce','close'].includes(p[field]))
      phases.set(tradeId,{ phase:p[field], source });
  }
  const groups = records(index,'verified_same_second_group_count_not_trade_sequence').filter(({p})=>matchesCycle(p,cycleId))
    .map(({p})=>({
      timestamp:evidenceTime(p.stamp), fillIds:Array.isArray(p.rawTrades)?p.rawTrades.filter(id=>fillIds.has(id)):[],
      counts:p.counts, before:p.quantityBefore, after:p.quantityAfter, size:p.groupSize, orders:p.orderCount,
      entireGroupVerified:p.sameGroupExactCashPath===true,
    })).filter(g=>g.fillIds.length);
  const orders = new Map();
  for (const [status, verified] of [['verified_order_behavior',true],['order_boundary_ambiguous',false]])
    for (const {p} of records(index,status)) if (matchesCycle(p,cycleId))
      orders.set(p.orderId,{ verified, options:p.options, quantity:p.quantity, children:p.children, complete:p.allFillsCovered===true });
  const liquidation = new Set(records(index,'verified_liquidation_execution_exists_do_not_duplicate_ledger')
    .filter(({p})=>p.linkedNormalCycle && matchesCycle(p,cycleId) && fillIds.has(p.tradeId)).map(({p})=>p.tradeId));
  return { phases, groups, orders, liquidation, money:moneyEvents(index,cycleId) };
}

export function cycleFundingEntries(db, cycleId) {
  return db.selectObjects("SELECT b.bill_id AS billId, b.ccy AS currency, b.ts_ms AS timestamp, a.amount FROM funding_allocations a JOIN bills b ON b.bill_id=a.bill_id AND b.inst_id=a.inst_id WHERE a.cycle_id=CAST(? AS INTEGER) AND b.bill_type='8' AND b.bill_subtype IN ('173','174') ORDER BY b.ts_ms,b.bill_id",[cycleId])
    .map(row=>({...row,type:'资金费',category:'funding'}));
}

function fillClock(ms, p) {
  return Number.isSafeInteger(ms) && ms >= 0 && ms <= 8640000000000000
    ? { ms, precision:p === 'second' ? 'second' : 'millisecond' } : null;
}

export function strategyEvidence(db, index) {
  const positions = records(index,'verified_trade_members_pending_grid_type');
  if (!positions.length) return { items:[], sharedFunding:[], financials:null };
  const rows = db.selectObjects("SELECT e.*, f.ord_id,f.side,f.pos_side,f.price,f.size,f.fee,f.fee_ccy,f.pnl,f.filled_at_ms,f.sub_type,f.bill_id AS fillBillId, o.ord_id AS matched_order_id FROM historical_reconciliation_evidence e JOIN fills f ON f.inst_id=e.inst_id AND f.trade_id=e.trade_id LEFT JOIN orders o ON o.inst_id=f.inst_id AND o.ord_id=f.ord_id WHERE e.status='verified_by_order_strategy_id' AND NOT EXISTS(SELECT 1 FROM trade_cycle_fills l JOIN trade_cycles c ON c.cycle_id=l.cycle_id AND c.superseded_at_ms IS NULL WHERE l.inst_id=f.inst_id AND l.trade_id=f.trade_id) ORDER BY f.filled_at_ms,f.trade_id");
  const byPosition = Map.groupBy(rows, r=>JSON.parse(r.payload_json).position);
  const relevantBills = db.selectObjects("SELECT b.bill_id AS billId, b.funding_fee AS amount, b.ccy AS currency, b.ts_ms AS timestamp, e.status, e.payload_json FROM historical_reconciliation_evidence e JOIN bills b ON b.bill_id=e.bill_id WHERE e.kind='funding' AND b.bill_type='8' AND b.bill_subtype IN ('173','174') AND NOT EXISTS(SELECT 1 FROM funding_allocations a JOIN trade_cycles c ON c.cycle_id=a.cycle_id AND c.superseded_at_ms IS NULL WHERE a.bill_id=b.bill_id) ORDER BY b.ts_ms,b.bill_id")
    .map(({payload_json,...b})=>({...b, proof:JSON.parse(payload_json),type:'资金费',category:'funding'}));
  const known = relevantBills.filter(b=>b.status==='unique_under_replayed_constraints');
  const sharedFunding = relevantBills.filter(b=>b.status==='two_eligible_owners');
  const items = positions.map(({id,p},i)=>{
    const found = byPosition.get(id) ?? [];
    const times=found.map(row=>row.filled_at_ms).filter(Number.isSafeInteger);
    const first=times.length?Math.min(...times):null;
    const last=times.length?Math.max(...times):null;
    const verifiedBills = known.filter(b=>b.proof.position===id);
    // A published group total is usable only if its specific bills and share of the unmatched pool reconcile.
    const reported = p.verifiedGroupTotals;
    const funding = reported?.funding ?? null;
    const count = reported?.fundingCount ?? 0;
    const gap = exactSum([funding,...verifiedBills.map(b=>parseDecimal(b.amount)===null ? null : decimalText(addDecimals(decimalZero,parseDecimal(b.amount),-1n)))]);
    return {...p,id,label:'策略 '+String.fromCharCode(65+i),cycleId:id,instId:p.inst,posSide:p.side,status:'strategy-verified',
      fillCount:found.length, openedAt:first,closedAt:last,opened:fillClock(first,p.timePrecision),end:fillClock(last,p.timePrecision),
      issues:[],orderCount:new Set(found.map(r=>r.ord_id).filter(Boolean)).size,
      baseFinancials:summarizeCycleFinancials(found,'USDT'),fundingValue:funding,fundingCount:count,gap,
      fundingEntries:verifiedBills.map(({proof,status,...b})=>b),
      fundingUncertain:Math.max(0,count-verifiedBills.length),
      fills:found.map(({payload_json,fillBillId,trade_id,filled_at_ms,side,pos_side,size,price,fee,fee_ccy,pnl,ord_id,sub_type,matched_order_id})=>({
        trade_id,filled_at_ms,side,pos_side,size,price,fee,fee_ccy,pnl,ord_id,sub_type,matched_order_id,bill_id:fillBillId,
        time:fillClock(filled_at_ms,JSON.parse(payload_json).precision),matched_bill:null,algoIds:[], phase:null,sequence:null,
      })),
    };
  });
  const unmatchedAmount=exactSum(sharedFunding.map(b=>b.amount));
  const verified=items.every(r=>r.fillCount===r.verifiedGroupTotals?.fills && exactEqual(r.baseFinancials.pnl.amount,r.verifiedGroupTotals.bookPnl)
      && exactEqual(r.baseFinancials.fee.amount,r.verifiedGroupTotals.fee) && r.baseFinancials.net!==null) &&
    items.reduce((n,r)=>n+r.fundingUncertain,0)===sharedFunding.length &&
    items.every(r=>r.fundingUncertain===0 ? exactEqual(r.gap,'0') :
      r.fundingUncertain===1 && sharedFunding.every(b=>exactEqual(b.amount,r.gap))) &&
    relevantBills.every(b=>b.currency==='USDT') &&
    exactEqual(exactSum(items.map(r=>r.gap)),unmatchedAmount);
  for (const item of items) {
    item.financials={...item.baseFinancials,
      funding:{ amount:verified?item.fundingValue:null,count:item.fundingCount,missing:verified?0:1 }};
    item.netWithFunding=verified?exactSum([item.financials.net,item.fundingValue]):null;
  }
  return { items, sharedFunding:sharedFunding.map(({proof,status,...b})=>b),
    financials:verified?{ ccy:'USDT',pnl:exactSum(items.map(r=>r.financials.pnl.amount)),fee:exactSum(items.map(r=>r.financials.fee.amount)),
      funding:exactSum(items.map(r=>r.fundingValue)), net:exactSum(items.map(r=>r.netWithFunding)),
      fills:items.reduce((n,r)=>n+r.fillCount,0),bills:relevantBills.length }:null };
}
