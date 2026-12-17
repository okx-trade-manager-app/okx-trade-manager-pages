import { requestDatabase } from './db-client.js';
import { openTradeDetail } from './trade-detail.js';
import { directionName, duration, element, instrumentName, localTime, money, tradeStatus } from './trade-display.js';

const byId = id => document.getElementById(id);
const filterForm = byId('trade-filters');
const eventLibrary=byId('independent-events');
const list = byId('trade-list');
const results = byId('trade-results');
const previous = byId('trade-previous');
const next = byId('trade-next');
const buttons = document.querySelectorAll('[data-trade-view]');
const browser = byId('trade-browser');
let view = 'complete';
let page = 1;
let latest = 0;

function card(record) {
  const { cycleId, instId, posSide, status, openedAt, closedAt, fillCount, financials, result, issues } = record;
  const { ccy, net, fee, funding } = financials;
  const article = element('article', undefined, 'card trade-card');
  Object.assign(article.dataset, { cycleId, status });
  const head = element('div', undefined, 'trade-card-header');
  const identity = element('div', undefined, 'trade-identity');
  const instrument = instrumentName(instId);
  const direction = directionName(posSide);
  identity.append(element('h3', record.label ? record.label + ' · ' + instrument : instrument), element('span', direction, 'trade-direction ' + (posSide ?? '')));
  const pnl = element('div', undefined, 'trade-net ' + result);
  pnl.append(element('span', record.label ? '净收益 · 含资金费' : '净盈亏 · 不含资金费'), element('strong', money(record.label ? record.netWithFunding : net, ccy)));
  head.append(identity, pnl);
  const fields = element('dl', undefined, 'trade-fields');
  for (const [label, value] of [
    ['开仓时间', localTime(openedAt)], ['平仓时间', localTime(closedAt)],
    ['持仓时长', duration(openedAt, closedAt)], ['成交数量', String(fillCount)],
    ['手续费', money(fee.amount, ccy, fee.missing)],
    ['资金费', funding.count ? money(funding.amount, 'USDT', funding.missing) : '未分配'],
  ]) {
    const field = element('div');
    field.append(element('dt', label), element('dd', value));
    fields.append(field);
  }
  const detail = element('button', '查看详情', 'trade-control trade-detail-trigger');
  detail.type = 'button';
  detail.setAttribute('aria-label', `查看详情，${instrument} ${direction}，交易周期 ${cycleId}`);
  detail.addEventListener('click', () => openTradeDetail(cycleId, detail));
  article.append(head, element('p', record.label ? '历史成交归属已确认 · 策略类型未确认' : tradeStatus(status, issues).label, 'trade-status'), fields, detail);
  return article;
}

function showMessage(text, action) {
  browser.hidden = true;
  byId('trade-message').hidden = false;
  byId('trade-message-text').textContent = text;
  byId('trade-settings-link').hidden = action !== 'settings';
  byId('trade-retry').hidden = action !== 'retry';
}

function eventEntry(row) {
  const node=element('details',undefined,'event-card');
  const ts=localTime(row.timestamp);
  const summary=element('summary');
  summary.append(element('strong',row.type,'timeline-badge '+row.category),
    element('span',[ts,row.instrument?instrumentName(row.instrument):'',row.amount===null?'':money(row.amount,row.currency)].filter(Boolean).join(' · ')));
  node.append(summary,element('p',row.category==='margin'?'未可靠关联具体持仓；不改变合约数量，不计入交易盈亏。':
    row.category==='funding'?'两笔等额账单的具体持仓归属未确认；合计只计一次。':
    row.category==='liquidation'?'这是实际成交，未可靠归入普通交易周期。':'按原始账本单列，不再计入普通交易盈亏。','trade-detail-hint'));
  if (row.billId) node.append(element('p','账单 ID：'+row.billId,'trade-detail-hint'));
  if (row.tradeId) node.append(element('p','成交 ID：'+row.tradeId,'trade-detail-hint'));
  return node;
}
function showFilterSummary() {
  const selected=[...filterForm.querySelectorAll('select,input')].filter(e=>e.value && e.name!=='sort');
  byId('trade-filter-summary').textContent=selected.length
    ? '已选 '+selected.length+' 项 · '+selected.map(e=>e.selectedOptions?.[0]?.textContent ?? e.value).join(' / ')
    : '未筛选';
}
function showResults(value) {
  browser.hidden = false;
  byId('trade-message').hidden = true;
  byId('trade-complete').textContent = value.complete;
  byId('trade-other').textContent = value.other;
  byId('trade-strategy').textContent = value.strategies;
  for (const [name,n] of [['other',value.other],['strategy',value.strategies]])
    document.querySelector('[data-trade-view="'+name+'"]').hidden=!n && view!==name;
  byId('trade-basis').textContent=view==='strategy'?'策略收益含资金费，不并入普通交易。':'净盈亏不含资金费。';
  const bits=value.strategyOverview;
  const overview=byId('strategy-overview');
  overview.hidden=!bits;
  overview.replaceChildren();
  if (bits?.financials) {
    const {ccy,net,fills,bills}=bits.financials;
    const section=element('section',undefined,'card');
    section.append(element('strong','全部策略合计 · '+money(net,ccy)),
      element('p',fills+' 笔成交 · '+bills+' 笔资金费（包含两笔账单归属不明）','trade-detail-hint'));
    if (bits.sharedFunding.length) {
      const sharing=element('details',undefined,'event-library');
      sharing.append(element('summary','查看两笔待确认归属的资金费'),...bits.sharedFunding.map(eventEntry));
      section.append(sharing);
    }
    overview.append(section);
  } else if(bits) overview.append(element('p','策略资金费证据未能对账，暂不显示净收益。','trade-detail-hint'));
  const events=value.independentEvents;
  eventLibrary.hidden=!events.length;
  byId('independent-count').textContent=events.length?'· '+events.length+' 项':'';
  const container=byId('independent-event-rows');
  container.replaceChildren(...events.map(eventEntry));
  results.textContent = '筛选结果 ' + value.total + ' 条';
  list.replaceChildren(...value.records.map(card));
  if (!value.total) list.append(element('p', '没有符合条件的交易。', 'card trade-empty'));
  page = value.page;
  byId('trade-pagination').hidden = !value.total;
  byId('trade-page').textContent = `第 ${page} / ${value.pages} 页`;
  previous.disabled = page === 1;
  next.disabled = page === value.pages;
}

export async function loadTrades(scrollToResults = false) {
  const request = ++latest;
  const filters = Object.fromEntries(new FormData(filterForm));
  showFilterSummary();
  if (filters.start && filters.end && filters.start > filters.end) {
    results.textContent = '开始日期须早于或等于结束日期。';
    list.replaceChildren();
    byId('trade-pagination').hidden = true;
    return;
  }
  try {
    const value = await requestDatabase('trades', { filters: { ...filters, view, page } });
    if (request !== latest) return;
    if (!value) {
      showMessage('尚未导入历史交易数据库。', 'settings');
      return;
    }
    showResults(value);
    if (scrollToResults && !browser.closest('section').hidden) {
      results.focus({ preventScroll: true });
      results.scrollIntoView({ block: 'start' });
    }
  } catch {
    if (request === latest) showMessage('无法读取历史交易。', 'retry');
  }
}

function filterChanged() {
  page = 1;
  loadTrades();
}

for (const button of buttons) {
  button.addEventListener('click', () => {
    view = button.dataset.tradeView;
    for (const item of buttons) item.setAttribute('aria-pressed', String(item === button));
    filterChanged();
  });
}
filterForm.addEventListener('change', filterChanged);
filterForm.addEventListener('reset', () => queueMicrotask(filterChanged));
filterForm.addEventListener('submit', event => event.preventDefault());
previous.addEventListener('click', () => { page -= 1; loadTrades(true); });
next.addEventListener('click', () => { page += 1; loadTrades(true); });
byId('trade-retry').addEventListener('click', () => loadTrades());
