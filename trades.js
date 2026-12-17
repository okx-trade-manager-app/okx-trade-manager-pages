import { requestDatabase } from './db-client.js';
import { openTradeDetail } from './trade-detail.js';
import { directionName, duration, element, instrumentName, localTime, money, tradeStatus } from './trade-display.js';

const byId = id => document.getElementById(id);
const filterForm = byId('trade-filters');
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
  identity.append(element('h3', instrument), element('span', direction, 'trade-direction ' + (posSide ?? '')));
  const pnl = element('div', undefined, 'trade-net ' + result);
  pnl.append(element('span', '净盈亏'), element('strong', money(net, ccy)));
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
  article.append(head, element('p', tradeStatus(status, issues).label, 'trade-status'), fields, detail);
  return article;
}

function showMessage(text, action) {
  browser.hidden = true;
  byId('trade-message').hidden = false;
  byId('trade-message-text').textContent = text;
  byId('trade-settings-link').hidden = action !== 'settings';
  byId('trade-retry').hidden = action !== 'retry';
}

function showResults(value) {
  browser.hidden = false;
  byId('trade-message').hidden = true;
  byId('trade-complete').textContent = value.complete;
  byId('trade-other').textContent = value.other;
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
