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
  const effectivePhase=fill.evidencePhase?.phase ?? fill.phase;
  const knownOpeningOrder=fill.orderBehavior?.verified && fill.orderBehavior.options?.length===1 && fill.orderBehavior.options[0]==='open';
  const phase = fill.liquidation ? '强平成交' : knownOpeningOrder && effectivePhase==='add' ?
    '开仓委托的后续成交' : (phases[effectivePhase] ?? (fill.strategy ? '策略成交' : phases.unverified));
  const time = stamp(fill.time);
  summary.append(element('strong', phase), element('span', time));
  const bill = fill.matched_bill;
  details.append(summary, fieldList([
    ['成交时间', time], ['成交 ID', fill.trade_id],
    ['成交方向', { buy: '买入', sell: '卖出' }[fill.side] ?? '未记录'],
    ['持仓方向', { long: '多仓', short: '空仓' }[fill.pos_side] ?? '未记录'],
    ['成交阶段', fill.evidencePhase ? phase+' · '+fill.evidencePhase.source : phase],
    ['成交数量（张）', fill.size ?? '未记录'], ['成交价格', fill.price ?? '未记录'],
    ['手续费', money(fill.fee, fill.fee_ccy)], ['单笔已实现盈亏', money(fill.pnl, currency)],
    ['普通订单 ID', fill.matched_order_id ?? unmatched(fill.ord_id)], ['成交类型代码', fill.sub_type ?? '未记录'],
    ['策略委托 ID', fill.algoIds.length ? fill.algoIds.join('、') : '未匹配'],
    ['账单信息', bill ? `${bill.id} · 类型 ${bill.type ?? '未记录'} · 子类型 ${bill.subtype ?? '未记录'}`
      : unmatched(fill.bill_id)],
  ]));
  item.append(details);
  return item;
}

function eventEntry(event) {
  const details=element('details',undefined,'event-card');
  const summary=element('summary');
  summary.append(element('strong',event.type,'timeline-badge '+event.category),
    element('span',localTime(event.timestamp)+' · '+money(event.amount,event.currency)));
  details.append(summary,
    element('p',event.category==='margin'?'资金变化，不改变合约数量或交易盈亏。':
      event.category==='funding'?'按已核验归属单独列入资金费。':'原账本已记载，相关特殊费用单列，不再次扣减。','trade-detail-hint'));
  if (event.billId) details.append(element('p','账单 ID：'+event.billId,'trade-detail-hint'));
  return details;
}
function groupedTimeline(detail, timeline) {
  const fills=detail.fills;
  const cash=detail.isStrategy ? detail.fundingEntries : detail.moneyEvents;
  const orderInfo=new Map(detail.orderEvidence ?? []);
  const memberIds=new Set();
  const entries=[];
  function addGroup(label,text,lines,timestamp,preferred=null) {
    const details=element('details',undefined,'trade-group');
    const summary=element('summary');
    summary.append(element('strong',label),element('span',text));
    const list=element('ol',undefined,'trade-fill-list');
    list.append(...lines.map(row=>fillEntry({...row,strategy:detail.isStrategy,orderBehavior:orderInfo.get(row.ord_id)},detail.financials.ccy)));
    details.append(summary);
    for (const id of new Set(lines.map(x=>x.ord_id).filter(Boolean))) {
      const order=orderInfo.get(id);
      if (!order || (preferred && preferred!==id)) continue;
      const options=Array.isArray(order.options) ? order.options.map(k=>phases[k] ?? '待核验').join(' / ') : '';
      details.append(element('p',(order.verified?'已核验订单行为：':'订单行为待确认：')+options+' · '+order.children+' 笔拆分成交','trade-detail-hint'));
    }
    details.append(list);
    entries.push({timestamp,element:details});
    for (const row of lines) memberIds.add(row.trade_id);
  }
  for (const g of detail.groups ?? []) {
    const ids=new Set(g.fillIds);
    const lines=fills.filter(row=>ids.has(row.trade_id) && !memberIds.has(row.trade_id));
    if (!lines.length) continue;
    const counts=Object.entries(g.counts ?? {}).filter(([k,v])=>phases[k]&&Number.isInteger(v)).map(([k,v])=>phases[k]+' '+v+' 笔').join('、');
    const inventory=g.before!=null&&g.after!=null ? ' · 仓位 '+g.before+' → '+g.after+' 张':'';
    addGroup('同秒成交组 · '+lines.length+' 笔',
      localTime(g.timestamp)+' · '+(counts||'组内阶段待核验')+inventory+'；展示顺序不代表成交先后。',lines,g.timestamp);
  }
  for (const [id,lines] of Map.groupBy(fills.filter(row=>!memberIds.has(row.trade_id)),row=>row.ord_id ?? ('single:'+row.trade_id))) {
    if (lines.length>1 || orderInfo.has(id)) {
      const order=orderInfo.get(id);
      const label=order?.verified && order.options?.length===1 ? (phases[order.options[0]]??'待核验')+'委托' : '同一委托';
      addGroup(label+' · '+lines.length+' 笔成交',
        stamp(lines[0].time)+' · '+(order?.quantity ? '已核对整单 '+order.quantity+' 张':'按成交查看，未推定为多次下单'),lines,lines[0].time?.ms ?? null,id);
    } else {
      const [row]=lines;
      const raw=element('ol',undefined,'trade-fill-list');
      raw.append(fillEntry({...row,strategy:detail.isStrategy,orderBehavior:orderInfo.get(row.ord_id)},detail.financials.ccy));
      entries.push({timestamp:row.time?.ms ?? null,element:raw});
    }
  }
  for (const event of cash ?? []) entries.push({timestamp:event.timestamp,element:eventEntry(event)});
  entries.sort((a,b)=>(a.timestamp??Infinity)-(b.timestamp??Infinity));
  if (entries.length) timeline.append(...entries.map(e=>e.element));
  else timeline.append(element('p','没有已关联事件。','trade-detail-hint'));
}

function renderDetail(detail) {
  const { cycleId, instId, posSide, status, opened, end, issues, fillCount, orderCount, financials, fills } = detail;
  const complete = status === 'zero-candidate';
  const verification = tradeStatus(status, issues);
  const { ccy, pnl, fee, net, funding } = financials;
  title.textContent = detail.isStrategy ? detail.label+' · '+instrumentName(instId)+' '+directionName(posSide)
    : instrumentName(instId)+' '+directionName(posSide)+' · 交易详情';
  const notices = [];
  if (verification.verified) {
    notices.push(element('p', '历史持仓记录与完整成交集合已核对，开平仓时间沿用原始导出精度。', 'trade-detail-notice'));
  }
  if (detail.isStrategy) {
    notices.push(element('p','历史成交归属已核对，策略类型尚未确认。首末成交时间不代表策略启动或停止时间。','trade-detail-notice'));
  } else if (!complete) {
    notices.push(element('p', '该周期归并状态待核对。以下内容仅代表已关联成交，完整持仓过程尚未核实。',
      'trade-detail-notice needs-review'));
  } else if (!verification.verified) {
    notices.push(element('p', '该周期按已关联成交累计归零，尚未经过交易所持仓快照确认。', 'trade-detail-notice'));
  }
  const overview = detailSection('交易基本信息', ...notices, fieldList([
    ['品种', instrumentName(instId)], ['方向', directionName(posSide)],
    ...(detail.isStrategy ? [] : [['交易周期 ID', cycleId]]),
    ['交易状态', detail.isStrategy ? '策略归属已确认' : verification.label],
    [detail.isStrategy?'首笔成交（北京时间）':'开仓时间（北京时间）',stamp(opened,detail.isStrategy?'未找到时间':'未找到开仓时间')],
    [detail.isStrategy?'末笔成交（北京时间）':'平仓时间（北京时间）',stamp(end,detail.isStrategy?'时间尚未确定':'平仓时间尚未确定')],
    [detail.isStrategy?'成交跨度':'持仓时长',duration(opened?.ms ?? null,end?.ms ?? null)],
    ...(detail.leverage ? [['杠杆', String(detail.leverage).replace(/(\.\d*?[1-9])0+$|\.0+$/, '$1')+'×']] : []),
    ...(detail.marginMode ? [['保证金模式',({cross:'全仓',isolated:'逐仓'})[detail.marginMode]??'未确认']] : []),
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
    ['净盈亏（不含资金费）', money(net, ccy)],
    ['已分配资金费', funding.count ? `${money(funding.amount, 'USDT', funding.missing)} · ${funding.count} 条账单` : '未分配'],
    ['净收益（含已分配资金费）', detail.netWithFunding==null?'未核定':money(detail.netWithFunding,ccy)],
    ...(detail.moneyEvents ?? []).filter(e=>e.category==='special').map(e=>[e.type+'（单列）',money(e.amount,e.currency)]),
  ], 'trade-detail-fields trade-detail-financials'),
  element('p', detail.isStrategy && detail.fundingUncertain ?
    '有 '+detail.fundingUncertain+' 笔资金费计入本组核对总额；两笔同额账单的具体归属未确认，不在逐笔明细重复列账。':
    '净盈亏 = 已实现盈亏 + 手续费。特殊资金事件单列，不再扣减。', 'trade-detail-hint'));
  const timeline = detailSection('交易过程时间线');
  const repeatedOrders=[...Map.groupBy(fills.filter(f=>f.ord_id),f=>f.ord_id).values()].some(group=>group.length>1);
  const enriched=detail.isStrategy || (detail.hasR4 && (detail.groups?.length || detail.orderEvidence?.length ||
    detail.moneyEvents?.length || repeatedOrders || fills.some(fill=>fill.evidencePhase || fill.liquidation)));
  if(enriched) {
    groupedTimeline(detail,timeline);
    content.replaceChildren(overview,amounts,timeline);
    return;
  }
  if (fills.some(fill => fill.sequence === null)) {
    timeline.append(element('p', '部分成交缺少保存的顺序，已按成交时间及成交 ID 补排；展示顺序不代表实际成交先后。', 'trade-detail-hint'));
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
