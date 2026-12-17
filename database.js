import { requestDatabase } from './db-client.js';

const input = document.querySelector('#database-file');
const initialImport = document.querySelector('#database-import-initial');
const existingImport = document.querySelector('#database-import-existing');
const restore = document.querySelector('#database-restore');
const status = document.querySelector('#database-status');
const homeStatus = document.querySelector('#home-database-status');
const details = document.querySelector('#database-details');
const result = document.querySelector('#database-result');
let busy = false;
export function databaseBusy() { return busy; }
let summary = null;

function renderSummary(value) {
  summary = value;
  initialImport.hidden = Boolean(value);
  existingImport.hidden = !value;
  const destination = value ? restore : initialImport;
  if (input.parentElement !== destination) destination.append(input);
  input.setAttribute('aria-describedby', value ? 'database-restore-hint' : 'database-file-hint');
  if (!value) restore.open = false;
  status.textContent = value ? '已就绪' : '未导入';
  homeStatus.textContent = value ? '手机本地数据库已就绪' : '手机本地数据库未导入';
  details.hidden = !value;
  for (const field of details.querySelectorAll('[data-db-field]')) {
    const name = field.dataset.dbField;
    field.textContent = value ? (name === 'version' ? 'V' + value.version : String(value[name])) : '';
  }
}

async function refreshDatabase() {
  if (busy) return;
  busy = true;
  input.disabled = true;
  try {
    renderSummary(await requestDatabase('status'));
    input.disabled = false;
  } catch (error) {
    status.textContent = '无法读取';
    homeStatus.textContent = '手机本地数据库无法读取';
    details.hidden = true;
    result.textContent = error.message;
  } finally {
    busy = false;
  }
}

input.addEventListener('change', async () => {
  const [file] = input.files;
  input.value = '';
  if (!file) return;
  if (document.documentElement.dataset.appUpdating) {
    result.textContent = '应用正在更新，请更新后再导入。';
    return;
  }
  const replace = Boolean(summary);
  if (replace && !window.confirm('替换会覆盖此设备上的本地交易数据和复盘记录。确定替换吗？')) {
    result.textContent = '已取消替换。';
    return;
  }

  input.disabled = true;
  busy = true;
  result.textContent = '正在校验并导入数据库…';
  try {
    renderSummary(await requestDatabase('import', { file, replace }));
    restore.open = false;
    result.textContent = '数据库已导入。';
    input.disabled = false;
  } catch (error) {
    busy = false;
    await refreshDatabase();
    result.textContent = error.message;
  } finally {
    busy = false;
  }
});

window.addEventListener('hashchange', () => {
  if (location.hash === '#settings') refreshDatabase();
});
window.addEventListener('pageshow', event => {
  if (event.persisted) refreshDatabase();
});
refreshDatabase();
