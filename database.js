import { requestDatabase } from './db-client.js';

const input = document.querySelector('#database-file');
const initialImport = document.querySelector('#database-import-initial');
const existingImport = document.querySelector('#database-import-existing');
const restore = document.querySelector('#database-restore');
const status = document.querySelector('#database-status');
const homeStatus = document.querySelector('#home-database-status');
const details = document.querySelector('#database-details');
const result = document.querySelector('#database-result');
const exportButton=document.querySelector('#database-export');
const backupStatus=document.querySelector('#backup-status');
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
  exportButton.disabled = !value;
  status.textContent = value ? '已就绪' : '未导入';
  homeStatus.textContent = value ? '手机本地数据库已就绪' : '手机本地数据库未导入';
  details.hidden = !value;
  document.querySelector('#database-technical').hidden=!value;
  for (const field of document.querySelectorAll('[data-db-field]')) {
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

exportButton.addEventListener('click', async () => {
  if(busy||!summary||document.documentElement.dataset.appUpdating)return;
  busy=true; input.disabled=exportButton.disabled=true;
  backupStatus.textContent='正在生成本机快照…';
  try{
    const {bytes,at,counts}=await requestDatabase('backup');
    const url=URL.createObjectURL(new Blob([bytes],{type:'application/vnd.sqlite3'}));
    const item=document.createElement('a');
    const date=new Date(at).toISOString().replace(/[:.]/g,'-');
    item.href=url; item.download='okx-trade-manager-backup-'+date+'.sqlite';
    document.body.append(item);item.click();item.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
    backupStatus.textContent='备份已生成（'+new Date(at).toLocaleString('zh-CN')+'，'+
      bytes.byteLength.toLocaleString('zh-CN')+' 字节，V'+counts.version+'）：订单 '+counts.orders+'、策略委托 '+counts.algos+
      '、成交 '+counts.fills+'、账单 '+counts.bills+'、完整周期 '+counts.cycles+'、研究证据 '+counts.evidence+'、复盘 '+counts.reviews+'、标签 '+counts.tags+'。请在下载中检查。';
  }catch{backupStatus.textContent='备份未生成，原数据库不受影响。';}
  finally{busy=false;input.disabled=exportButton.disabled=false;}
});

input.addEventListener('change', async () => {
  const [file] = input.files;
  input.value = '';
  if (!file || busy) return;
  if (document.documentElement.dataset.appUpdating) {
    result.textContent = '应用正在更新，请更新后再导入。';
    return;
  }
  const replace = Boolean(summary);
  if (replace && !window.confirm('将校验并恢复完整备份；如果缺少手机现有交易、复盘或标签，将拒绝覆盖。确定继续？')) {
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
    window.dispatchEvent(new Event('okx-history-imported'));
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

window.addEventListener('okx-sync-database-changed',refreshDatabase);

window.addEventListener('okx-reviews-changed',()=>void refreshDatabase());
