import { requestDatabase } from './db-client.js';
import { afterLayout, saveAnchor, saveUI, tradeUI, useAnchor } from './ui-state.js';
import { openTradeDetail, restoreTradeDetail } from './trade-detail.js';
import { directionName, duration, element, instrumentName, localTime, money, shortMoney, tradeStatus } from './trade-display.js';

const byId = id => document.getElementById(id);
const filterForm = byId('trade-filters');
const list = byId('trade-list');
const results = byId('trade-results');
const previous = byId('trade-previous');
const next = byId('trade-next');
const buttons = document.querySelectorAll('[data-trade-view]');
const browser = byId('trade-browser');
const shell = byId('trade-filter-shell');
let view = ['complete','strategy','other'].includes(tradeUI.view) ? tradeUI.view : 'complete';
let page = Number.isSafeInteger(tradeUI.page) ? tradeUI.page : 1;
let latest = 0,pages=1,pendingRefresh=false,currentAnchor=tradeUI.anchor;
const size=byId('trade-page-size'),jump=byId('trade-jump'),first=byId('trade-first'),last=byId('trade-last');
size.value=String([20,50,100].includes(Number(tradeUI.limit))?tradeUI.limit:50);
let restored = false, ready = false, renderedKey=null;
const selectionKey=()=>JSON.stringify([view,page,Number(size.value),Object.fromEntries(new FormData(filterForm))]);
const active = () => location.hash === '#trades' && !browser.closest('section').hidden;
for (const [name, value] of Object.entries(tradeUI.filters ?? {})) {
  const control = filterForm.elements.namedItem(name);
  if (control && typeof value === 'string') control.value = value;
}
if (!filterForm.elements.dateBasis.value) filterForm.elements.dateBasis.value = 'close';
function selectCategory() {
  for (const item of buttons) item.setAttribute('aria-pressed', String(item.dataset.tradeView === view));
  const sort = filterForm.elements.sort.options;
  sort[0].textContent = view==='complete'?'最近平仓':view==='strategy'?'末笔成交较新':'最近周期';
  sort[1].textContent = view==='complete'?'最早平仓':view==='strategy'?'末笔成交较早':'较早周期';
}
shell.open = tradeUI.expanded === true;
selectCategory();
function persist(force=false) {
  if (!active() || !restored || (!ready&&(!force||renderedKey!==selectionKey())) || document.documentElement.dataset.appUpdating) return;
  currentAnchor=saveAnchor(list, '[data-anchor]');
  saveUI('trade', { view, page, limit:Number(size.value), expanded: shell.open, filters: Object.fromEntries(new FormData(filterForm)),
    anchor: currentAnchor });
}
let scrollFrame;
window.addEventListener('scroll', () => {
  if (scrollFrame) return;
  scrollFrame=requestAnimationFrame(() => { scrollFrame=null; persist(); });
}, { passive: true });
window.addEventListener('pagehide',()=>persist(true));
window.addEventListener('okx-before-update',()=>persist(true));
shell.addEventListener('toggle', persist);


function card(record) {
  const { cycleId, instId, posSide, status, openedAt, closedAt, fillCount, financials, result, issues } = record;
  const { ccy, net } = financials;
  const article = element('article', undefined, 'card trade-card');
  Object.assign(article.dataset, { cycleId, status, anchor: cycleId });
  const head = element('div', undefined, 'trade-card-header');
  const identity = element('div', undefined, 'trade-identity');
  const instrument = instrumentName(instId);
  const direction = directionName(posSide);
  identity.append(element('h3', record.label ? record.label + ' · ' + instrument : instrument), element('span', direction, 'trade-direction ' + (posSide ?? '')));
  const pnl = element('div', undefined, 'trade-net ' + result);
  pnl.append(element('span', record.label ? '净收益 · 含资金费' : '净盈亏 · 不含资金费'), element('strong', shortMoney(record.label ? record.netWithFunding : net, ccy)));
  head.append(identity, pnl);
  const fields = element('dl', undefined, 'trade-fields');
  for (const [label, value] of [
    [record.label ? '首笔成交' : '开仓时间', localTime(openedAt, 'minute')],
    [record.label ? '末笔成交' : '平仓时间', localTime(closedAt, 'minute')],
    [record.label ? '成交跨度' : '持仓时长', duration(openedAt, closedAt)], ['成交笔数', String(fillCount)],
  ]) {
    const field = element('div');
    field.append(element('dt', label), element('dd', value));
    fields.append(field);
  }
  const detail = element('button', '›', 'trade-detail-trigger');
  detail.type = 'button';
  detail.setAttribute('aria-label', `查看详情，${instrument} ${direction}，交易周期 ${cycleId}`);
  detail.addEventListener('click', () => openTradeDetail(cycleId, detail));
  const review=element('button',record.reviewed?'已复盘 · 修改':'未复盘 · 新增','trade-control trade-review-trigger');
  review.type='button';
  review.onclick=e=>{e.stopPropagation();openTradeDetail(cycleId,review,{review:true});};
  article.append(head, fields, detail,review);
  if (!record.label && !(record.verification?.verified ?? tradeStatus(status,issues).verified)) {
    article.append(element('p', status === 'zero-candidate' ? '交易记录待核对' : tradeStatus(status, issues).label, 'trade-status'));
  }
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
function showFilterSummary(total = null) {
  const selected=[...filterForm.querySelectorAll('select,input')].filter(e=>e.value && !['sort','dateBasis'].includes(e.name));
  byId('trade-filter-summary').textContent=selected.length
    ? selected.length+' 项'+(total===null?'':' · '+total+' 笔')+' · '+
      selected.map(e=>e.type==='date'?(e.name==='start'?'起 ':'止 ')+e.value:(e.selectedOptions?.[0]?.textContent ?? e.value)).join(' / ')
    : '';
}
function showResults(value) {
  browser.hidden = false;
  byId('trade-message').hidden = true;
  byId('trade-complete').textContent = value.complete;
  byId('trade-other').textContent = value.other;
  byId('trade-strategy').textContent = value.strategies;
  for (const [name,n] of [['other',value.other],['strategy',value.strategies]])
    document.querySelector('[data-trade-view="'+name+'"]').hidden=!n && view!==name;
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
  results.hidden = true;
  list.dataset.total = value.total;
  showFilterSummary(value.total);
  list.replaceChildren(...value.records.map(card));
  if (!value.total) list.append(element('p', '没有符合条件的交易。', 'card trade-empty'));
  page = value.page;pages=value.pages;
  jump.elements.page.max=String(pages);jump.elements.page.value=String(page);
  first.disabled=page===1;last.disabled=page===pages;
  byId('trade-pagination').hidden = !value.total;
  byId('trade-page').textContent = `第 ${page} / ${value.pages} 页`;
  previous.disabled = page === 1;
  next.disabled = page === value.pages;
}

export async function loadTrades(scrollToResults = false) {
  const request = ++latest;
  const anchor=!scrollToResults?currentAnchor:null;
  ready = false;
  const filters = Object.fromEntries(new FormData(filterForm));
  showFilterSummary();
  if (filters.start && filters.end && filters.start > filters.end) {
    results.hidden = false;
    results.textContent = '开始日期须早于或等于结束日期。';
    list.replaceChildren();
    byId('trade-pagination').hidden = true;
    return;
  }
  try {
    const value = await requestDatabase('trades', { filters: { ...filters, view, page,limit:Number(size.value),anchor:anchor?.id } });
    if (request !== latest) return;
    if (!value) {
      showMessage('尚未导入历史交易数据库。', 'settings');
      return;
    }
    if ((view==='other' && !value.other) || (view==='strategy' && !value.strategies)) {
      view='complete'; page=1; selectCategory(); return loadTrades();
    }
    const position=restored&&!scrollToResults&&renderedKey===selectionKey()?saveAnchor(list,'[data-anchor]'):anchor;
    showResults(value);
    renderedKey=selectionKey();
    if(!active())return;
    const firstRender=!restored;
    if(firstRender&&!scrollToResults){
      afterLayout(()=>{
        if(!active()||request!==latest)return;
        useAnchor(list,position);
        ready=restored=true;
        persist();
        restoreTradeDetail();
      });
      return;
    }
    if (scrollToResults) {
      list.scrollIntoView({ block: 'start',behavior:'instant' });
      list.querySelector('button')?.focus({ preventScroll: true });
    } else if(position)useAnchor(list,position);
    ready = restored = true;
    persist();
    if(firstRender)restoreTradeDetail();
  } catch {
    if (request === latest) showMessage('无法读取历史交易。', 'retry');
  }
}

function filterChanged() {
  page = 1;
  currentAnchor=null;
  if (!restored) restored=true;
  loadTrades();
}

for (const button of buttons) {
  button.addEventListener('click', () => {
    view = button.dataset.tradeView;
    selectCategory();
    filterChanged();
  });
}
filterForm.addEventListener('change', filterChanged);
filterForm.addEventListener('reset', () => queueMicrotask(filterChanged));
filterForm.addEventListener('submit', event => event.preventDefault());
previous.addEventListener('click', () => go(page-1));
next.addEventListener('click', () => go(page+1));
byId('trade-retry').addEventListener('click', () => loadTrades());

function go(n){page=Math.max(1,Math.min(pages,n));currentAnchor=null;void loadTrades(true);}
first.onclick=()=>go(1);last.onclick=()=>go(pages);
jump.onsubmit=e=>{e.preventDefault();const n=Number(jump.elements.page.value);if(Number.isInteger(n))go(n);};
size.onchange=()=>go(1);
for(const name of ['okx-sync-database-changed','okx-reviews-changed','okx-history-imported'])window.addEventListener(name,()=>{
 if(!active())return;
 if(document.querySelector('dialog[open]'))pendingRefresh=true;
 else void loadTrades();
});
document.querySelector('#trade-detail').addEventListener('close',()=>{
 if(active()&&pendingRefresh){pendingRefresh=false;void loadTrades();}
});
