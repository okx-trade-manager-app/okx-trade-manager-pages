import './database.js';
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
  if (moveFocus) {
    heading.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
}

showPage();
window.addEventListener('hashchange', () => showPage(true));

const offlineStatus = document.querySelector('#offline-status');
if ('serviceWorker' in navigator) {
  const updateOfflineStatus = () => {
    if (navigator.serviceWorker.controller) offlineStatus.textContent = '应用外壳可离线打开';
  };
  navigator.serviceWorker.addEventListener('controllerchange', updateOfflineStatus);
  updateOfflineStatus();
  navigator.serviceWorker.register('./sw.js').catch(error => {
    offlineStatus.textContent = '离线缓存未能启用';
    console.warn('Service Worker 注册失败', error);
  });
} else {
  offlineStatus.textContent = '当前环境无法启用离线缓存';
}
