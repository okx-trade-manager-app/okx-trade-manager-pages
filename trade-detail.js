import { afterLayout, initialUI, saveAnchor, saveUI, useAnchor } from './ui-state.js';
import { quantityUnit,quantityText,quantityNumber } from './quantity.mjs';
import { reviewEditor,clearReviewDrafts } from './review-ui.js';
import { positionPath } from './position-path.mjs';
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
const body = document.querySelector('#trade-detail-body');
const message = document.querySelector('#trade-detail-message');
const content = document.querySelector('#trade-detail-content');
let activeId;
let returnFocus;
let latest = 0;
let closingFromHistory = false;
let detailReady = false;
const savedDetail = initialUI.detail;
function persistDetail() {
  if (!dialog.open || !detailReady || !activeId || document.documentElement.dataset.appUpdating) return;
  saveUI('detail', { id: activeId, anchor: saveAnchor(content, '[data-anchor]', body),
    expanded: [...content.querySelectorAll('details[data-anchor][open]')].map(el=>el.dataset.anchor) });
}
body.addEventListener('scroll', persistDetail, {passive:true});
content.addEventListener('toggle', persistDetail, true);
window.addEventListener('pagehide', persistDetail);
window.addEventListener('okx-before-update',persistDetail);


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

function fillEntry(fill, currency, qty) {
  const item = element('li');
  item.dataset.tradeId = fill.trade_id;
  if (fill.sequence !== null) item.dataset.sequence = fill.sequence;
  const details = element('details', undefined, 'trade-fill');
  details.dataset.anchor = 'fill:'+fill.trade_id;
  const summary = element('summary');
  const effectivePhase=fill.evidencePhase?.phase ?? fill.phase;
  const knownOpeningOrder=fill.orderBehavior?.verified && fill.orderBehavior.options?.length===1 && fill.orderBehavior.options[0]==='open';
  const phase = fill.liquidation ? '强平成交' : knownOpeningOrder && effectivePhase==='add' ?
    '开仓委托的后续成交' : (phases[effectivePhase] ?? (fill.strategy ? '策略成交' : phases.unverified));
  const time = stamp(fill.time);
  summary.append(element('strong', phase), element('span', [time, fill.size && quantityText(fill.size,qty), fill.price && '@ '+fill.price,
    fill.move && '仓位 '+quantityNumber(fill.move.before,qty)+' → '+quantityText(fill.move.after,qty)].filter(Boolean).join(' · ')));
  const original=element('details',undefined,'trade-original');
  original.dataset.anchor='fill-raw:'+fill.trade_id;
  original.append(element('summary','原始记录'));
  const bill = fill.matched_bill;
  details.append(summary, fieldList([
    ['成交时间', time],
    ['成交方向', { buy: '买入', sell: '卖出' }[fill.side] ?? '未记录'],
    ['持仓方向', { long: '多仓', short: '空仓' }[fill.pos_side] ?? '未记录'],
    ['成交阶段', fill.evidencePhase ? phase+' · '+fill.evidencePhase.source : phase],
    ['成交数量', quantityText(fill.size,qty)], ['成交价格', fill.price ?? '未记录'],
    ['手续费', money(fill.fee, fill.fee_ccy)], ['单笔已实现盈亏', money(fill.pnl, currency)],
  ]));
  original.append(fieldList([
    ['原始成交数量（张）', fill.size ?? '未记录'], ['成交 ID', fill.trade_id], ['普通订单 ID', fill.matched_order_id ?? unmatched(fill.ord_id)], ['成交类型代码', fill.sub_type ?? '未记录'],
    ['策略委托 ID', fill.algoIds.length ? fill.algoIds.join('、') : '未匹配'],
    ['账单信息', bill ? `${bill.id} · 类型 ${bill.type ?? '未记录'} · 子类型 ${bill.subtype ?? '未记录'}`
      : unmatched(fill.bill_id)],
  ]));
  details.append(original);
  item.append(details);
  return item;
}

function eventEntry(event) {
  const details=element('details',undefined,'event-card');
  details.dataset.anchor='money:'+event.category+':'+(event.billId??event.timestamp);
  const summary=element('summary');
  summary.append(element('strong',event.type,'timeline-badge '+event.category),
    element('span',localTime(event.timestamp)+' · '+money(event.amount,event.currency)));
  details.append(summary,
    element('p',event.category==='margin'?'资金变化，不改变合约数量或交易盈亏。':
      event.category==='funding'?'按已核验归属单独列入资金费。':'原账本已记载，相关特殊费用单列，不再次扣减。','trade-detail-hint'));
  if (event.billId) {
    const raw=element('details',undefined,'trade-original');
    raw.dataset.anchor='bill:'+event.billId;
    raw.append(element('summary','原始账单'),element('p','账单 ID：'+event.billId,'trade-detail-hint'));
    details.append(raw);
  }
  return details;
}
function groupedTimeline(detail, timeline) {
  const qty=detail.qty;
  const fills=detail.fills.map(row=>({...row,move:detail.path?.moves.get(row.trade_id)})).sort((a,b)=>(a.time?.ms??Infinity)-(b.time?.ms??Infinity));
  const cash=detail.isStrategy ? detail.fundingEntries : detail.moneyEvents;
  const orderInfo=new Map(detail.orderEvidence ?? []);
  const memberIds=new Set();
  const entries=[];
  function addGroup(label,text,lines,timestamp,preferred=null) {
    const details=element('details',undefined,'trade-group');
    details.dataset.anchor='group:'+(preferred??lines[0].trade_id);
    const summary=element('summary');
    summary.append(element('strong',label),element('span',text));
    const list=element('ol',undefined,'trade-fill-list');
    list.append(...lines.map(row=>fillEntry({...row,strategy:detail.isStrategy,orderBehavior:orderInfo.get(row.ord_id)},detail.financials.ccy,qty)));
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
    const inventory=g.entireGroupVerified&&g.before!=null&&g.after!=null ? ' · 仓位 '+quantityNumber(g.before,qty)+' → '+quantityText(g.after,qty):'';
    addGroup('同秒成交组 · '+lines.length+' 笔',
      localTime(g.timestamp)+' · '+(counts||'组内阶段待核验')+inventory+'；展示顺序不代表成交先后。',lines,g.timestamp);
  }
  for (const [id,lines] of Map.groupBy(fills.filter(row=>!memberIds.has(row.trade_id)),row=>row.ord_id ?? ('single:'+row.trade_id))) {
    if (lines.length>1 || orderInfo.has(id)) {
      const order=orderInfo.get(id);
      const label=order?.verified && order.options?.length===1 ? (phases[order.options[0]]??'待核验')+'委托' : '同一委托';
      addGroup(label+' · '+lines.length+' 笔成交',
        stamp(lines[0].time)+' · '+(order?.quantity ? '已核对整单 '+quantityText(order.quantity,qty):'按成交查看，未推定为多次下单'),lines,lines[0].time?.ms ?? null,id);
    } else {
      const [row]=lines;
      const raw=element('ol',undefined,'trade-fill-list');
      raw.append(fillEntry({...row,strategy:detail.isStrategy,orderBehavior:orderInfo.get(row.ord_id)},detail.financials.ccy,qty));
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
  detail.path = positionPath(detail);
  detail.qty=quantityUnit(instId,detail.instrumentSpec,opened?.ms);
  const complete = status === 'zero-candidate';
  const verification = {...tradeStatus(status, issues), ...detail.verification};
  const { ccy, pnl, fee, net, funding } = financials;
  title.textContent = detail.isStrategy ? detail.label+' · '+instrumentName(instId)+' '+directionName(posSide)
    : instrumentName(instId)+' '+directionName(posSide)+' · 交易详情';
  const notices = [];
  if (detail.isStrategy) {
    notices.push(element('p','历史成交归属已核对，策略类型尚未确认。首末成交时间不代表策略启动或停止时间。','trade-detail-notice'));
  } else if (!complete) {
    notices.push(element('p', '该周期归并状态待核对。以下内容仅代表已关联成交，完整持仓过程尚未核实。',
      'trade-detail-notice needs-review'));
  } else if (!verification.verified) {
    notices.push(element('p', '已关联成交仍有未核对事项，请查看下方原因。', 'trade-detail-notice'));
  }
  const overview = detailSection('交易基本信息', ...notices, fieldList([
    ['品种', instrumentName(instId)], ['方向', directionName(posSide)],
    ...(!detail.isStrategy && !verification.verified ? [['交易状态',verification.label]] : []),

    [detail.isStrategy?'首笔成交（北京时间）':'开仓时间（北京时间）',localTime(opened?.ms,'second',detail.isStrategy?'未找到时间':'未找到开仓时间')],
    [detail.isStrategy?'末笔成交（北京时间）':'平仓时间（北京时间）',localTime(end?.ms,'second',detail.isStrategy?'时间尚未确定':'平仓时间尚未确定')],
    [detail.isStrategy?'成交跨度':'持仓时长',duration(opened?.ms ?? null,end?.ms ?? null)],
    ...(detail.leverage ? [['杠杆', String(detail.leverage).replace(/(\.\d*?[1-9])0+$|\.0+$/, '$1')+'×']] : []),
    ...(detail.marginMode ? [['保证金模式',({cross:'全仓',isolated:'逐仓'})[detail.marginMode]??'未确认']] : []),
    ...(detail.path?.averages[0] ? [['开仓均价（按成交量加权）', '约 '+detail.path.averages[0]]] : []),
    ...(detail.path?.averages[1] ? [['平仓均价（按成交量加权）', '约 '+detail.path.averages[1]]] : []),
    ...(detail.path?.peak ? [['最大持仓', quantityText(detail.path.peak,detail.qty)]] : []),
    ['成交次数', String(fillCount)], ['已关联委托', String(orderCount)],
  ]));
  if(detail.groups?.some(group=>group.entireGroupVerified))overview.append(element('p','持仓已核对；同秒成交仅显示能确认的整组变化，不推定组内顺序。','trade-detail-hint'));
  if (verification.reasons.length) {
    const reasons = element('ul', undefined, 'trade-detail-reasons');
    reasons.append(...verification.reasons.map(issue => element('li', issue)));
    overview.append(reasons);
  }
  const primary=detail.isStrategy?detail.netWithFunding:net;
  const amounts = detailSection('盈亏概览',
    element('p',detail.isStrategy?'净收益 · 含资金费':'净盈亏 · 不含资金费','trade-detail-hint'),
    element('p', money(primary,ccy), 'detail-net'), fieldList([
    ['已实现盈亏 PnL', money(pnl.amount, ccy, pnl.missing)],
    ['手续费', money(fee.amount, ccy, fee.missing)],
    ...(detail.isStrategy ? [['净盈亏（不含资金费）', money(net, ccy)]] : []),
    ['资金费', detail.isStrategy ? money(funding.amount,'USDT',funding.missing) :
      detail.fundingStatus==='zero' ? '0.00 USDT' : detail.fundingStatus==='allocated' ? money(funding.amount,'USDT') :
      funding.count&&!funding.missing ? '待核对（已归属 '+money(funding.amount,'USDT')+'）' : '待核对'],
    ...(!detail.isStrategy ? [['净收益（含资金费）', detail.netWithFunding==null?'待核对':money(detail.netWithFunding,ccy)]] : []),
    ...(detail.moneyEvents ?? []).filter(e=>e.category==='special').map(e=>[e.type+'（单列）',money(e.amount,e.currency)]),
  ], 'trade-detail-fields trade-detail-financials'),
  element('p', detail.isStrategy && detail.fundingUncertain ?
    '有 '+detail.fundingUncertain+' 笔资金费计入本组核对总额；两笔同额账单的具体归属未确认，不在逐笔明细重复列账。':
    '净盈亏 = 已实现盈亏 + 手续费。特殊资金事件单列，不再扣减。', 'trade-detail-hint'));
  const timeline = detailSection('交易过程时间线');
  const raw=element('details',undefined,'trade-original');
  raw.dataset.anchor='original';
  raw.append(element('summary','原始记录'),fieldList([[detail.isStrategy?'策略 ID':'交易周期 ID',cycleId]]));
  const chart=positionChart(detail.path,detail.qty);
  groupedTimeline(detail,timeline);
  const blocks=[amounts,reviewEditor(cycleId),overview,chart,timeline,raw];
  blocks.forEach((block,i)=> { block.dataset.anchor ??= 'section:'+i; });
  content.replaceChildren(...blocks);
}

function positionChart(path,qty) {
  if (!path) return detailSection('持仓变化',element('p','缺少可核验的仓位序列，暂不绘图。','trade-detail-hint'));
  const ns='http://www.w3.org/2000/svg';
  const svg=document.createElementNS(ns,'svg');
  svg.setAttribute('viewBox','0 0 340 147');
  svg.setAttribute('role','img');
  svg.setAttribute('aria-label','持仓数量随成交时间变化，虚线为无法确认组内顺序的整组变化');
  const {points}=path;
  const high=Math.max(...points.flatMap(p=>[Number(p.before),Number(p.after)]));
  const start=points[0].time, span=points.at(-1).time-start;
  const y=n=>110-83*Number(n)/high;
  // A zero time span remains a single instant, never spread into a fabricated path.
  const x=p=>61+(span?(p.time-start)/span:0)*263;
  function axisLine(x1,y1,x2,y2) {
    const node=document.createElementNS(ns,'line');
    for(const [key,value] of Object.entries({x1,y1,x2,y2})) node.setAttribute(key,String(value));
    node.setAttribute('stroke','currentColor');
    node.classList.add('position-axis');
    svg.append(node);
  }
  function axisText(value,x,y,anchor) {
    const node=document.createElementNS(ns,'text');
    node.setAttribute('x',String(x)); node.setAttribute('y',String(y));
    node.setAttribute('text-anchor',anchor); node.classList.add('position-axis-label');
    node.textContent=value; svg.append(node);
  }
  axisText('持仓（'+qty.unit+'）',4,13,'start');
  axisLine(61,27,61,110); axisLine(61,110,324,110);
  const yLabel=new Intl.NumberFormat('zh-CN',{notation:'compact',maximumSignificantDigits:3});
  for(const q of [high,high/2,0]) {
    const tick=y(q);
    axisLine(57,tick,61,tick);
    if(q>0) axisLine(61,tick,324,tick);
    axisText(yLabel.format(Number(quantityNumber(q.toFixed(12),qty))),52,tick+4,'end');
  }
  const tickTime=ms=>localTime(ms,span<60000?'second':'minute').replace(/^\d{4}[/-]/,'');
  axisText(tickTime(start),61,130,'start');
  if(span) axisText(tickTime(points.at(-1).time),324,130,'end');
  axisText('北京时间',192,145,'middle');
  const line=(d,dash)=> {
    const shape=document.createElementNS(ns,'path');
    shape.setAttribute('d',d); shape.setAttribute('fill','none'); shape.setAttribute('stroke','currentColor');
    shape.setAttribute('stroke-width','2');
    if(dash) shape.setAttribute('stroke-dasharray','3 3');
    svg.append(shape);
  };
  const peakPoint=path.peak ? points.findIndex(p=>Number(p.after)===Number(path.peak)) : -1;
  points.forEach((p,i)=>{
    const a=x(p,i), b=y(p.before), c=y(p.after);
    if(i) line('M '+x(points[i-1],i-1)+' '+b+' H '+a);
    line('M '+a+' '+b+' V '+c,p.grouped);
    const dot=document.createElementNS(ns,'circle');
    dot.setAttribute('cx',String(a)); dot.setAttribute('cy',String(c)); dot.setAttribute('r',i===peakPoint?'4':'2.5');
    dot.setAttribute('fill','currentColor');
    const label=document.createElementNS(ns,'title');
    label.textContent=p.tag+(i===peakPoint?'（最大持仓）':'')+'：'+quantityNumber(p.before,qty)+' → '+quantityText(p.after,qty)+'，北京时间 '+localTime(p.time);
    dot.append(label); svg.append(dot);
  });
  const nodes=element('details',undefined,'trade-original');
  nodes.dataset.anchor='position-points';
  const steps=element('ol',undefined,'position-steps');
  steps.append(...points.map((p,i)=>element('li',localTime(p.time)+' · '+p.tag+(i===peakPoint?'（最大持仓）':'')+' · '+quantityNumber(p.before,qty)+' → '+quantityText(p.after,qty)+'')));
  nodes.append(element('summary','查看仓位节点'),steps);
  return detailSection('持仓变化',svg,element('p',path.peak?'已核验最大持仓 '+quantityText(path.peak,qty)
    :'图中只显示可核验节点；无法确认同秒组内峰值。','trade-detail-hint'),nodes);
}

async function showTradeDetail(cycleId, trigger, restore, openReview=false) {
  detailReady = false;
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
    if (!detail && restore) { closeDetail(); return; }
    if (!detail) {
      message.textContent = '找不到该交易，或该周期已失效。';
      return;
    }
    renderDetail(detail);
    message.hidden = true;
    content.hidden = false;
    if (restore) {
      const expanded=new Set(restore.expanded ?? []);
      for (const node of content.querySelectorAll('details[data-anchor]')) node.open=expanded.has(node.dataset.anchor);
    }
    const settle=()=>{
      if (request!==latest || !dialog.open) return;
      if (restore) useAnchor(content,restore.anchor,body);
      if(openReview){const panel=content.querySelector('.review-editor');panel.open=true;panel.scrollIntoView({block:'start'});}
      detailReady=true;
      persistDetail();
    };
    if(restore)afterLayout(settle);else settle();
  } catch (error) {
    if (request === latest) message.textContent = error.message || '无法读取交易详情。';
  }
}

export function openTradeDetail(cycleId, trigger, {review=false}={}) {
  if (dialog.open) return;
  history.pushState({ ...history.state, tradeDetail: cycleId }, '');
  showTradeDetail(cycleId, trigger, null, review);
}

function dismiss() {
  if (!dialog.open) return;
  ++latest;
  detailReady=false;
  saveUI('detail',null);
  const cycleId = activeId;
  activeId = undefined;
  dialog.close();
  clearReviewDrafts();
  const trigger = returnFocus;
  returnFocus = undefined;
  requestAnimationFrame(() => {
    if (dialog.open || !['#trades','#review'].includes(location.hash)) return;
    const target = trigger?.isConnected ? trigger : findTrigger(cycleId) ?? document.querySelector('#trades-title');
    if (!target.closest('section')?.hidden) target.focus({ preventScroll: true });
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
  const cycleId = ['#trades','#review'].includes(location.hash) ? history.state?.tradeDetail : undefined;
  if (!cycleId) dismiss();
  else if (cycleId !== activeId) showTradeDetail(cycleId, findTrigger(cycleId));
}
window.addEventListener('popstate', restoreFromHistory);
window.addEventListener('hashchange', () => {
  if (!['#trades','#review'].includes(location.hash)) dismiss();
});
export function restoreTradeDetail() {
  if (dialog.open || !['#trades','#review'].includes(location.hash)) return;
  const id=history.state?.tradeDetail ?? savedDetail?.id;
  if (typeof id!=='string' || !id || id.length>120) return;
  if (history.state?.tradeDetail!==id) history.pushState({ ...history.state, tradeDetail:id },'');
  showTradeDetail(id,findTrigger(id),savedDetail?.id===id?savedDetail:{});
}
