import { decimalText, parseDecimal } from './shared/decimal.mjs';

const historicalPositionMarker = 'historical-position-verified';
const statusLabels = {
  'zero-candidate': '待确认闭合',
  'legacy-unverified': '历史周期未核实',
  open: '尚未平仓',
  'initial-unknown': '历史起点未知',
  'orphan-close': '找不到对应开仓记录',
  'unknown-type': '未知成交类型',
  'direction-conflict': '方向冲突',
  'time-ambiguity': '时间顺序不明确',
  'quantity-error': '成交数量异常',
};
export function tradeStatus(status, issues) {
  const verified = issues.includes(historicalPositionMarker);
  const reasons = issues.filter(issue => issue !== historicalPositionMarker);
  return { label: verified ? '历史持仓已核验' : statusLabels[status] ?? '状态待核验', verified, reasons };
}

const shanghaiTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

const shanghaiMinute = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function shortMoney(amount, currency) {
  const value = parseDecimal(amount);
  if (!value || !currency) return '数据不完整';
  if (currency !== 'USDT') return money(amount, currency);
  const magnitude = value.units < 0n ? -value.units : value.units;
  let scale = 2;
  let rounded;
  for (;;) {
    if (scale >= value.scale) rounded = magnitude * 10n ** BigInt(scale - value.scale);
    else {
      const base = 10n ** BigInt(value.scale - scale);
      rounded = (magnitude + base / 2n) / base;
    }
    if (rounded || !magnitude) break;
    scale++;
  }
  return (value.units > 0n ? '+' : value.units < 0n ? '−' : '') + decimalText({ units: rounded, scale }) + ' ' + currency;
}

export function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function localTime(timestamp, precision = 'second', missing = '—') {
  if (!Number.isFinite(timestamp)) return missing;
  if (precision === 'minute') return shanghaiMinute.format(timestamp);
  const base = shanghaiTime.format(timestamp);
  return precision === 'millisecond' ? base + '.' + String(timestamp % 1000).padStart(3, '0') : base;
}

export function duration(start, end) {
  if (start === null || end === null || end < start) return '—';
  const seconds = Math.floor((end - start) / 1000);
  if (seconds === 0 && end > start) return '不足 1 秒';
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return [
    days ? days + ' 天' : '',
    hours ? hours + ' 小时' : '',
    minutes ? minutes + ' 分钟' : '',
    seconds % 60 || seconds === 0 ? (seconds % 60) + ' 秒' : '',
  ].filter(Boolean).join(' ');
}

export function money(amount, currency, missing = 0) {
  const value = parseDecimal(amount);
  if (!value || !currency || missing) return '数据不完整';
  return (value.units > 0n ? '+' : '') + amount + ' ' + currency;
}

export function instrumentName(instId) {
  return instId.endsWith('-USDT-SWAP') ? instId.slice(0, -10) : instId;
}

export function directionName(posSide) {
  return { long: '做多', short: '做空' }[posSide] ?? '方向未知';
}
