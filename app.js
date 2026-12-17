import './database.js';
import './okx-settings.js';
import './pwa-update.js';
import {refreshDashboard} from './dashboard.js';
import { afterLayout, initialUI, saveUI } from './ui-state.js';
import { loadReviews } from './review-ui.js';
import { restoreTradeDetail } from './trade-detail.js';
import { loadTrades } from './trades.js';

const pages = [...document.querySelectorAll('[data-page]')];
const links = document.querySelectorAll('.bottom-nav a');

function showPage(moveFocus = false) {
  const requested = location.hash.slice(1);
  const active = pages.find(page => page.dataset.page === requested) ?? pages[0];
  for (const page of pages) page.hidden = page !== active;
  for (const link of links) {
    if (link.hash === '#' + active.dataset.page) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }

  const heading = active.querySelector('h1');
  document.title = active === pages[0] ? 'OKX Trade Manager' : heading.textContent + ' · OKX Trade Manager';
  if (active.dataset.page === 'trades') loadTrades();
  if(active.dataset.page==='review')void loadReviews().then(()=>{if(location.hash==='#review'){window.scrollTo(0,pagePositions['review']??0);if(history.state?.tradeDetail)restoreTradeDetail();}});
  refreshDashboard(active.dataset.page);
  if (moveFocus) {
    heading.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
}

history.scrollRestoration='manual';
if (!location.hash && pages.some(p=>p.dataset.page===initialUI.page)) {
  history.replaceState(history.state,'','#'+initialUI.page);
}
let pagePositions={ ...initialUI.pagePositions };
let settingsOpen=initialUI.settingsOpen===true;
const restorePanel=document.querySelector('#database-restore');
const route=()=>pages.find(el=>!el.hidden)?.dataset.page ?? 'home';
function remember() {
  const name=route();
  if (name!=='trades') {
    pagePositions={ ...pagePositions, [name]:scrollY };
    saveUI('pagePositions',pagePositions);
  }
}
showPage();
saveUI('page',route());
afterLayout(()=>{ if(route()!=='trades') window.scrollTo(0,pagePositions[route()]??0); });
window.addEventListener('hashchange', () => {
  if (route()===location.hash.slice(1)) return;
  remember();
  showPage(true);
  const now=route();
  saveUI('page',now);
  if(now!=='trades'&&now!=='review') window.scrollTo(0,pagePositions[now]??0);
});
window.addEventListener('pagehide', remember);
if(settingsOpen) restorePanel.open=true;
restorePanel.addEventListener('toggle',()=>{saveUI('settingsOpen',restorePanel.open);});

window.addEventListener('okx-sync-database-changed',()=>{if(location.hash==='#trades'&&!document.querySelector('dialog[open]'))void loadTrades();});
