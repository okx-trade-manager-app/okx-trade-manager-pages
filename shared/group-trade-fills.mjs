const positions = ['long', 'short'];
const fillTypes = new Map();
for (const [codes, action, labels] of [
  [[3, 4], 'open', ['开多', '开空']],
  [[5, 6], 'close', ['平多', '平空']],
  [[100, 101], 'close', ['强减平多', '强减平空']],
  [[104, 105], 'close', ['强平平多', '强平平空']],
  [[112, 113], 'close', ['交割平多', '交割平空']],
  [[125, 126], 'close', ['ADL 平多', 'ADL 平空']],
  [[206, 207], 'open', ['大宗交易开多', '大宗交易开空']],
  [[208, 209], 'close', ['大宗交易平多', '大宗交易平空']],
  [[272, 273], 'open', ['价差交易开多', '价差交易开空']],
  [[274, 275], 'close', ['价差交易平多', '价差交易平空']],
]) {
  for (const [index, code] of codes.entries()) {
    const posSide = positions[index];
    const side = (posSide === 'long') === (action === 'open') ? 'buy' : 'sell';
    fillTypes.set(String(code), { action, posSide, side, label: labels[index] });
  }
}

// SQLite stores contract quantities as text. Align decimal scales before using BigInt.
const zero = { units: 0n, scale: 0 };
function quantity(value) {
  const match = typeof value === 'string' && /^\+?(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) return null;
  const fraction = match[2] ?? '';
  const units = BigInt(match[1] + fraction);
  return units > 0n ? { units, scale: fraction.length } : null;
}

function add(left, right, sign = 1n) {
  const scale = Math.max(left.scale, right.scale);
  return { units: left.units * 10n ** BigInt(scale - left.scale) +
    sign * right.units * 10n ** BigInt(scale - right.scale), scale };
}

function decimalText({ units, scale }) {
  if (scale === 0) return String(units);
  const text = String(units).padStart(scale + 1, '0');
  return text.slice(0, -scale) + '.' + text.slice(-scale);
}

export function fillTimePrecision(row) {
  const time = row.filled_at_ms;
  if (!Number.isSafeInteger(time) || time < 0 || time > 8640000000000000) return 'unknown';
  // Whole seconds without provenance do not establish millisecond precision.
  if (row.time_precision === 'second') return 'second';
  return row.time_precision === 'millisecond' || time % 1000 !== 0 ? 'millisecond' : 'second';
}

export const fillTypeLabel = row => fillTypes.get(String(row.sub_type))?.label ?? null;

function classify(row) {
  const type = fillTypes.get(String(row.sub_type));
  const size = quantity(row.size);
  const precision = fillTimePrecision(row);
  const hasTime = precision !== 'unknown';
  const issues = [];
  if (!type) issues.push(['unknown-type', '成交类型无法核实开平动作']);
  if (!positions.includes(row.pos_side)) issues.push(['direction-conflict', '持仓方向缺失或无效']);
  else if (type && (row.pos_side !== type.posSide || row.side !== type.side)) {
    issues.push(['direction-conflict', '成交类型与买卖或持仓方向冲突']);
  }
  if (!size) issues.push(['quantity-error', '成交数量缺失、无效或小于等于零']);
  if (!hasTime) issues.push(['time-ambiguity', '成交时间缺失或无效']);
  return { row, type, size, hasTime, precision, issues };
}

function stamp(fill) {
  return fill?.hasTime ? { ms: fill.row.filled_at_ms, precision: fill.precision } : null;
}

function boundary(fill, entries) {
  const value = stamp(fill);
  if (!value) return null;
  const second = Math.floor(value.ms / 1000);
  return entries.some(({ fill }) => fill.precision === 'second' && Math.floor(fill.row.filled_at_ms / 1000) === second)
    ? { ms: second * 1000, precision: 'second' } : value;
}

const activeStatuses = new Set(['zero-candidate', 'open']);
export const isTradeAnomaly = status => !activeStatuses.has(status);

export function groupTradeFills(rows) {
  const groups = [];
  const instruments = Map.groupBy(rows.map(classify), fill => fill.row.inst_id);

  function publish(status, entries, startState, issues, balance = null) {
    const first = entries[0].fill;
    const instId = first.row.inst_id;
    const posSide = first.row.pos_side;
    const fills = entries.map(({ fill, phase }) => ({ ...fill.row, precision: fill.precision, phase,
      typeLabel: fill.type?.label ?? null, issues: fill.issues.map(([, reason]) => reason) }));
    const orderCount = new Set(fills.map(fill => fill.matched_order_id).filter(Boolean)).size;
    groups.push({ previewId: [instId, first.row.trade_id].join('/'), instId, posSide, status, startState,
      start: boundary(first, entries), end: status === 'zero-candidate' ? boundary(entries.at(-1).fill, entries) : null,
      fillCount: fills.length, orderCount, remaining: balance === null ? null : decimalText(balance),
      issues: [...new Set(issues)], fills });
  }

  for (const fills of instruments.values()) {
    const ordered = fills.filter(fill => fill.hasTime).sort((a, b) =>
      a.row.filled_at_ms - b.row.filled_at_ms || a.row.trade_id.localeCompare(b.row.trade_id));
    for (const fill of fills.filter(fill => fill.issues.length)) {
      publish(fill.issues[0][0], [{ fill, phase: 'unverified' }], 'unverified', fill.issues.map(([, reason]) => reason));
    }

    for (const position of positions) {
      const undated = fills.some(fill => !fill.hasTime && affects(fill, position));
      const timeline = ordered.filter(fill => affects(fill, position));
      const seconds = Map.groupBy(timeline, fill => Math.floor(fill.row.filled_at_ms / 1000));
      let entries = [];
      let balance = zero;
      let startState = 'unverified';
      let seen = false;

      function finish(status, issues = []) {
        if (entries.length) {
          if (undated) {
            issues.push('同合约与方向存在未能定位的成交，归并范围待核实');
            if (!isTradeAnomaly(status)) status = 'initial-unknown';
          }
          publish(status, entries, startState, issues, isTradeAnomaly(status) ? null : balance);
        }
        entries = [];
        balance = zero;
        startState = status === 'zero-candidate' ? 'prior-candidate' : 'unverified';
      }

      for (const second of seconds.values()) {
        for (const bucket of timeBuckets(second)) {
          const valid = bucket.filter(fill => !fill.issues.length);
          const action = valid[0]?.type.action;
          const mixed = valid.some(fill => fill.type.action !== action);
          if (mixed || valid.length !== bucket.length) {
            const reason = mixed ? '同秒开平动作顺序无法核实' : '同秒存在无法参与累计的成交，先后顺序待核实';
            finish('initial-unknown', ['后续存在未参与累计的成交，仓位连续性待核实']);
            if (valid.length) publish('time-ambiguity', valid.map(fill => ({ fill, phase: 'unverified' })), 'unverified', [reason]);
          } else if (action === 'open') {
            const phase = entries.length ? 'add' : valid.length > 1 ? 'open-add' : 'open';
            for (const fill of valid) {
              entries.push({ fill, phase });
              balance = add(balance, fill.size);
            }
          } else if (!entries.length) {
            publish(seen ? 'orphan-close' : 'initial-unknown', valid.map(fill => ({ fill, phase: 'unverified' })),
              'unverified', ['缺少可追溯的开仓成交']);
            startState = 'unverified';
          } else {
            for (const fill of valid) balance = add(balance, fill.size, -1n);
            const phase = balance.units < 0n ? 'unverified' : balance.units > 0n ? 'reduce' :
              valid.length > 1 ? 'reduce-close' : 'close';
            for (const fill of valid) entries.push({ fill, phase });
            if (balance.units < 0n) finish('quantity-error', ['平仓数量超出当前可追溯仓位']);
            else if (balance.units === 0n) finish('zero-candidate');
          }
          seen = true;
        }
      }
      finish('open');
    }
  }

  groups.sort((a, b) => (b.start?.ms ?? -1) - (a.start?.ms ?? -1) || a.previewId.localeCompare(b.previewId));
  return { stats: tradeCycleStats(groups, rows), groups };
}

export function tradeCycleStats(groups, rows) {
  const instruments = Map.groupBy(rows, row => row.inst_id);
  const stats = {
    fills: rows.length,
    zeroCandidates: groups.filter(group => group.status === 'zero-candidate').length,
    open: groups.filter(group => group.status === 'open').length,
    anomalies: groups.filter(group => isTradeAnomaly(group.status)).length,
    anomalyFills: groups.reduce((sum, group) => sum + (isTradeAnomaly(group.status) ? group.fillCount : 0), 0),
    byInstrument: Object.fromEntries([...instruments].map(([id, fills]) => [id, fills.length])),
    byPosition: { long: 0, short: 0, unknown: 0 },
  };
  for (const row of rows) stats.byPosition[positions.includes(row.pos_side) ? row.pos_side : 'unknown']++;
  return stats;
}

function affects(fill, position) {
  const { pos_side: reported, side } = fill.row;
  if ((reported == null || reported === '') && fill.type && side === fill.type.side) {
    return fill.type.posSide === position;
  }
  return !positions.includes(reported) || reported === position || fill.type?.posSide === position;
}

function timeBuckets(second) {
  if (second.some(fill => fill.precision === 'second')) return [second];
  return Map.groupBy(second, fill => fill.row.filled_at_ms).values();
}
