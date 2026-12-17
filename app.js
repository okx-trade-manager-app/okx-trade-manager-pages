import './database.js';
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
const settingsDetails={
 'restore':document.querySelector('#database-restore'),
 'imports':document.querySelector('details.database-import'),
 'data':document.querySelector('#database-technical'),
 'connection':document.querySelector('#okx-manage'),
};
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
window.addEventListener('okx-before-update',remember);
for(const [name,panel] of Object.entries(settingsDetails)){
 if(initialUI.settingsSections?.[name]||(name==='restore'&&initialUI.settingsOpen===true))panel.open=true;
 panel.addEventListener('toggle',()=>saveUI('settingsSections',Object.fromEntries(Object.entries(settingsDetails).map(([key,n])=>[key,n.open]))));
}
const editable=node=>node instanceof Element&&node.closest('input,textarea,select,[contenteditable="true"]');
document.addEventListener('contextmenu',e=>{if(!editable(e.target))e.preventDefault();});
