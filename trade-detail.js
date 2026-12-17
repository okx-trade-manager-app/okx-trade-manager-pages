import { requestDatabase } from './db-client.js';
import { directionName, duration, element, instrumentName, localTime, money, tradeStatus } from './trade-display.js';

const phases = {
  open: '开仓',
  add: '加仓',
  reduce: '减仓',
  close: '平仓',
  unverified: '待核验成交',
  'open-add': '开仓 / 加仓（先后未核实）',
  'reduce-close': '减仓 / 平仓（先后未核实）',
};
const dialog = document.querySelector('#trade-detail');
const title = document.querySelector('#trade-detail-title');
const closeButton = document.querySelector('#trade-detail-close');
const body = document.querySelector('#trade-detail-body');
const message = document.querySelector('#trade-detail-message');
const content = document.querySelector('#trade-detail-content');
let activeId;
let returnFocus;
let latest = 0;
let closingFromHistory = false;

function fieldList(fields, className = 'trade-detail-fields') {
  const list = element('dl', undefined, className);
  for (const [label, value] of fields) {
    const field = element('div');
    field.append(element('dt', label), element('dd', value));
    list.append(field);
  }
  return list;
}

function detailSection(heading, ...children) {
  const section = element('section', undefined, 'trade-detail-section');
  section.append(element('h3', heading), ...children);
  return section;
}

function stamp(time, missing = '成交时间尚未确定') {
  return localTime(time?.ms ?? null, time?.precision, missing);
}

function unmatched(id) {
  return id ? id + '（未匹配）' : '未匹配';
}

function fillEntry(fill, currency) {
  const item = element('li');
  item.dataset.tradeId = fill.trade_id;
  if (fill.sequence !== null) item.dataset.sequence = fill.sequence;
  const details = element('details', undefined, 'trade-fill');
  const summary = element('summary');
  const phase = phases[fill.phase] ?? phases.unverified;
  const time = stamp(fill.time);
  summary.append(element('strong', phase), element('span', time));
  const bill = fill.matched_bill;
  details.append(summary, fieldList([
    ['成交时间', time], ['成交 ID', fill.trade_id],
    ['成交方向', { buy: '买入', sell: '卖出' }[fill.side] ?? '未记录'],
    ['持仓方向', { long: '多仓', short: '空仓' }[fill.pos_side] ?? '未记录'],
    ['成交阶段', phase], ['成交数量', fill.size ?? '未记录'], ['成交价格', fill.price ?? '未记录'],
    ['手续费', money(fill.fee, fill.fee_ccy)], ['单笔已实现盈亏', money(fill.pnl, currency)],
    ['普通订单 ID', fill.matched_order_id ?? unmatched(fill.ord_id)], ['成交类型代码', fill.sub_type ?? '未记录'],
    ['策略委托 ID', fill.algoIds.length ? fill.algoIds.join('、') : '未匹配'],
    ['账单信息', bill ? `${bill.id} · 类型 ${bill.type ?? '未记录'} · 子类型 ${bill.subtype ?? '未记录'}`
      : unmatched(fill.bill_id)],
  ]));
  item.append(details);
  return item;
}

function renderDetail(detail) {
  const { cycleId, instId, posSide, status, opened, end, issues, fillCount, orderCount, financials, fills } = detail;
  const complete = status === 'zero-candidate';
  const verification = tradeStatus(status, issues);
  const { ccy, pnl, fee, net, funding } = financials;
  title.textContent = `${instrumentName(instId)} ${directionName(posSide)} · 交易详情`;
  const notices = [];
  if (verification.verified) {
    notices.push(element('p', '历史持仓记录与完整成交集合已核对，开平仓时间沿用原始导出精度。', 'trade-detail-notice'));
  }
  if (!complete) {
    notices.push(element('p', '该周期归并状态待核对。以下内容仅代表已关联成交，完整持仓过程尚未核实。',
      'trade-detail-notice needs-review'));
  } else if (!verification.verified) {
    notices.push(element('p', '该周期按已关联成交累计归零，尚未经过交易所持仓快照确认。', 'trade-detail-notice'));
  }
  const overview = detailSection('交易基本信息', ...notices, fieldList([
    ['品种', instrumentName(instId)], ['方向', directionName(posSide)], ['交易周期 ID', cycleId],
    ['交易状态', verification.label],
    ['开仓时间（北京时间）', stamp(opened, '未找到开仓时间')],
    ['平仓时间（北京时间）', stamp(end, '平仓时间尚未确定')],
    ['持仓时长', duration(opened?.ms ?? null, end?.ms ?? null)],
    ['成交次数', String(fillCount)], ['关联普通订单', String(orderCount)],
  ]));
  if (verification.reasons.length) {
    const reasons = element('ul', undefined, 'trade-detail-reasons');
    reasons.append(...verification.reasons.map(issue => element('li', issue)));
    overview.append(reasons);
  }
  const amounts = detailSection('盈亏概览', fieldList([
    ['已实现盈亏 PnL', money(pnl.amount, ccy, pnl.missing)],
    ['手续费', money(fee.amount, ccy, fee.missing)],
    ['净盈亏', money(net, ccy)],
    ['已分配资金费', funding.count ? `${money(funding.amount, 'USDT', funding.missing)} · ${funding.count} 条账单` : '未分配'],
  ], 'trade-detail-fields trade-detail-financials'),
  element('p', '净盈亏 = 已实现 PnL + 手续费，资金费单列。', 'trade-detail-hint'));
  const timeline = detailSection('交易过程时间线');
  if (fills.some(fill => fill.sequence === null)) {
    timeline.append(element('p', '部分成交缺少保存的顺序，已按成交时间及成交 ID 补排。', 'trade-detail-hint'));
  }
  if (fills.length) {
    const entries = element('ol', undefined, 'trade-fill-list');
    entries.append(...fills.map(fill => fillEntry(fill, ccy)));
    timeline.append(entries);
  } else {
    timeline.append(element('p', '当前周期没有已关联成交。', 'trade-detail-hint'));
  }
  content.replaceChildren(overview, amounts, timeline);
}

async function showTradeDetail(cycleId, trigger) {
  activeId = cycleId;
  returnFocus = trigger;
  const request = ++latest;
  title.textContent = '交易详情';
  content.hidden = true;
  content.replaceChildren();
  message.hidden = false;
  message.textContent = '正在读取交易详情…';
  if (!dialog.open) dialog.showModal();
  body.scrollTop = 0;
  try {
    const detail = await requestDatabase('trade-detail', { cycleId });
    if (request !== latest) return;
    if (!detail) {
      message.textContent = '找不到该交易，或该周期已失效。';
      return;
    }
    renderDetail(detail);
    message.hidden = true;
    content.hidden = false;
  } catch (error) {
    if (request === latest) message.textContent = error.message || '无法读取交易详情。';
  }
}

export function openTradeDetail(cycleId, trigger) {
  if (dialog.open) return;
  history.pushState({ ...history.state, tradeDetail: cycleId }, '');
  showTradeDetail(cycleId, trigger);
}

function dismiss() {
  if (!dialog.open) return;
  ++latest;
  const cycleId = activeId;
  activeId = undefined;
  dialog.close();
  const trigger = returnFocus;
  returnFocus = undefined;
  requestAnimationFrame(() => {
    if (dialog.open || location.hash !== '#trades') return;
    const target = trigger?.isConnected ? trigger : findTrigger(cycleId) ?? document.querySelector('#trades-title');
    if (!target.closest('section').hidden) target.focus({ preventScroll: true });
  });
}

function closeDetail() {
  if (closingFromHistory) return;
  if (activeId && history.state?.tradeDetail === activeId) {
    closingFromHistory = true;
    history.back();
  } else {
    dismiss();
  }
}

closeButton.addEventListener('click', closeDetail);
document.querySelector('#trade-detail-back').addEventListener('click', closeDetail);
dialog.addEventListener('cancel', event => {
  event.preventDefault();
  closeDetail();
});
function findTrigger(cycleId) {
  const card = [...document.querySelectorAll('.trade-card')].find(item => item.dataset.cycleId === cycleId);
  return card?.querySelector('.trade-detail-trigger');
}

function restoreFromHistory() {
  closingFromHistory = false;
  const cycleId = location.hash === '#trades' ? history.state?.tradeDetail : undefined;
  if (!cycleId) dismiss();
  else if (cycleId !== activeId) showTradeDetail(cycleId, findTrigger(cycleId));
}
window.addEventListener('popstate', restoreFromHistory);
restoreFromHistory();
