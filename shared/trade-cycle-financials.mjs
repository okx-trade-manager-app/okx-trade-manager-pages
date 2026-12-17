import { decimalZero as zero, parseDecimal as decimal, addDecimals as add, decimalText as text } from './decimal.mjs';

const fundingCurrency = 'USDT';

function sum(values) {
  const known = values.filter(value => value !== null);
  return {
    amount: known.length ? text(known.reduce((total, value) => add(total, value), zero)) : null,
    missing: values.length - known.length,
  };
}

function fundingTotal(values) {
  return values.length ? { ...sum(values), count: values.length } : { amount: '0', missing: 0, count: 0 };
}

export function summarizeCycleFinancials(fills, currency, allocations = []) {
  const pnl = sum(fills.map(fill => currency ? decimal(fill.pnl) : null));
  const fee = sum(fills.map(fill => currency && fill.fee_ccy === currency ? decimal(fill.fee) : null));
  const net = pnl.amount !== null && fee.amount !== null && !pnl.missing && !fee.missing ?
    text(add(decimal(pnl.amount), decimal(fee.amount))) : null;
  return { ccy: currency ?? null, pnl, fee, net, funding: { ...sum(allocations), count: allocations.length } };
}

function unallocatedAmount(amount, allocations) {
  if (amount === null || allocations.some(part => part === null ||
    (part.units !== 0n && part.units * amount.units <= 0n))) return null;
  const assigned = allocations.reduce((total, value) => add(total, value), zero);
  const remainder = add(amount, assigned, -1n);
  if (remainder.units * amount.units < 0n) return null;
  return remainder;
}

export function readCycleFunding(db, cycleId) {
  const cycleFilter = cycleId === undefined ? '' : ' AND a.cycle_id = CAST(? AS INTEGER)';
  const rows = db.prepare(`SELECT b.bill_id, b.ccy, b.funding_fee, CAST(a.cycle_id AS TEXT) AS cycleId, a.amount
    FROM bills AS b LEFT JOIN funding_allocations AS a
      ON a.bill_id = b.bill_id AND a.inst_id = b.inst_id AND a.cycle_id IS NOT NULL
    WHERE b.bill_type = '8' AND b.bill_subtype IN ('173', '174')${cycleFilter}`)
    .all(...(cycleId === undefined ? [] : [cycleId]));
  const amounts = [];
  const unallocated = [];
  const allocated = [];
  const byCycle = new Map();
  for (const bill of Map.groupBy(rows, row => row.bill_id).values()) {
    const supported = bill[0].ccy === fundingCurrency;
    const amount = supported ? decimal(bill[0].funding_fee) : null;
    const allocations = [];
    for (const row of bill) {
      if (row.cycleId === null) continue;
      const part = supported ? decimal(row.amount) : null;
      if (!byCycle.has(row.cycleId)) byCycle.set(row.cycleId, []);
      byCycle.get(row.cycleId).push(part);
      allocations.push(part);
    }
    amounts.push(amount);
    if (allocations.length) allocated.push(allocations.includes(null) ? null :
      allocations.reduce((total, part) => add(total, part), zero));
    const remaining = unallocatedAmount(amount, allocations);
    if (!allocations.length || remaining === null || remaining.units !== 0n) unallocated.push(remaining);
  }
  return { byCycle, allocated: fundingTotal(allocated),
    summary: { ccy: fundingCurrency, total: fundingTotal(amounts), unallocated: fundingTotal(unallocated) } };
}
