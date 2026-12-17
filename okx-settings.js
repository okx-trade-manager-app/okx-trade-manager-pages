import { createOkxRead, instruments, algoKinds, ReadError, errorText, validCredentials } from './okx-read.mjs';
import { unlock, vaultKey, saveDevice, loadDevice, clearDevice } from './okx-vault.mjs';
import { requestDatabase } from './db-client.js';
import { pullPreview } from './sync-pull.mjs';
import { localTime } from './trade-display.js';

const by=id=>document.getElementById(id);
const ui={form:by('okx-connect-form'),unlock:by('okx-unlock-form'),panel:by('okx-connection'),edit:by('okx-edit'),
  restore:by('okx-restore-sync'),restoreStatus:by('okx-restore-status'),remove:by('okx-remove'),status:by('okx-status'),last:by('okx-last'),
  note:by('okx-note'),previewButton:by('okx-incremental')};
const homeKey='okx-trade-manager:home-read:v1';
const metaKey='okx-trade-manager:last-okx-read:v1';
const stored=k=>{try{return localStorage.getItem(k);}catch{return null;}};
function denyText(error){return errorText[error?.key]??'这次未能完成读取，请检查设置或稍后重试。';}
const modeName={cross:'全仓',isolated:'逐仓',cash:'现货'};
const sideName={long:'做多',short:'做空',net:'单向',buy:'买入',sell:'卖出'};
const stateName={live:'挂单中',partially_filled:'部分成交',filled:'已成交',canceled:'已撤销',effective:'已触发',
  canceled_advanced:'已撤销',order_failed:'委托失败'};
const orderName={conditional:'条件／止盈止损',trigger:'触发委托',oco:'双向止盈止损',limit:'限价',market:'市价'};
const enabled=!!globalThis.crypto?.subtle && !!globalThis.indexedDB && isSecureContext;
let client=null,account=null,busy=false,saved=false,lastUid=null;
let refreshTask=null, home=null,homeNote='',homeSyncNote='',homeBusy=false;
let last=0,syncReport=null,authToken=null;
function emitHome(){
 window.dispatchEvent(new CustomEvent('okx-home-state',{detail:{...home,last,syncNote:homeSyncNote,busy:busy||homeBusy||!!refreshTask,connected:!!client||saved,
  note:homeNote||(navigator.onLine===false?'离线，显示上次读取':client?'已连接 · 只读':home?'未连接，显示上次读取':'未连接')}}));
}
function clearHome(){home=null;homeNote='';homeSyncNote='';try{localStorage.removeItem(homeKey);}catch{}emitHome();}
function readHome(token){try{const h=JSON.parse(stored(homeKey));if(h?.token===token&&h.data?.at)home=h.data;}catch{}emitHome();}
function num(x){return typeof x==='string'&&/^[-+]?\d+(?:\.\d+)?$/.test(x)&&Number.isFinite(Number(x))?x:null;}
function briefOrder(r){
 return {name:r.instId?.split('-')[0]+' 永续',instId:r.instId,size:num(r.sz), side:sideName[r.posSide]??sideName[r.side]??'未知',
  state:stateName[r.state]??'—',type:orderName[r.ordType]??'委托',price:num(r.px??r.orderPx),
  trigger:num(r.triggerPx),tp:num(r.tpTriggerPx),sl:num(r.slTriggerPx)};
}
async function refreshHomeAccount(){
 if(!client||homeBusy)return;
 const active=client, token=authToken;
 homeBusy=true;homeNote='正在读取账户和委托…';syncControls();
 try{
  const balance=await active.page('balance'), a=balance.flatMap(x=>x.details??[]).find(x=>x.ccy==='USDT');
  const positions=[],orders=[],algos=[];
  const specs=await active.contractSpecs().catch(()=>[]);
  const at=Date.now();
  const specById=Object.fromEntries(specs.filter(s=>instruments.includes(s.instId)&&s.ctType==='linear').map(s=>[s.instId,{value:s.ctVal,ccy:s.ctValCcy,multiplier:s.ctMult,at}]));
  for(const inst of instruments){
   positions.push(...await active.page('positions',inst));
   orders.push(...await active.page('ordersPending',inst,{limit:100}));
   for(const kind of algoKinds)algos.push(...await active.page('algoPending',inst,{ordType:kind,limit:100}));
  }
  if(active!==client||token!==authToken)return;
  const data={at,specById,asset:{eq:num(a?.eq),available:num(a?.availBal),upl:num(a?.upl)},
   positions:positions.filter(r=>num(r.pos)!==null&&Number(r.pos)!==0).map(r=>({
    name:r.instId?.split('-')[0]+' 永续',side:sideName[r.posSide]??'未知',instId:r.instId,size:num(r.pos),avg:num(r.avgPx),mark:num(r.markPx),
    leverage:num(r.lever),mode:modeName[r.mgnMode],upl:num(r.upl),roi:num(r.uplRatio)===null?null:Number(r.uplRatio),liq:Number(r.liqPx)>0?num(r.liqPx):null
   })),orders:orders.map(briefOrder),algos:algos.map(briefOrder)};
  home=data;homeNote=(orders.length>=100||algos.length>=100)?'活动委托较多，仅显示各接口首批记录':'';
  try{localStorage.setItem(homeKey,JSON.stringify({token,data}));}catch{}
 }catch(e){
  if(active===client)homeNote=denyText(e)+(home?' 显示上次读取。':'');
 }finally{homeBusy=false;syncControls();}
}

const scope=new URL('.',import.meta.url).pathname;
export const syncBusy=()=>busy||homeBusy||!!refreshTask;
function syncControls(){
  const legacy=!!stored(vaultKey);
  ui.status.textContent=client?'已连接 · 只读':saved?'已保存，待验证':legacy?'旧版配置待迁移':'未连接';
  ui.last.textContent=last?localTime(last):'尚无';
  ui.previewButton.hidden=!client&&!saved;
  ui.restore.hidden=!syncReport?.hasRecovery;
  ui.remove.hidden=!saved&&!legacy;ui.unlock.hidden=saved||!legacy;
  ui.edit.textContent=saved||legacy?'修改连接配置':'配置专用只读密钥';
  ui.previewButton.disabled=syncBusy()||!enabled;
  for(const el of [by('okx-connect'),by('okx-unlock'),ui.remove])el.disabled=syncBusy()||!enabled;
  ui.restore.disabled=syncBusy()||!enabled;
  emitHome();
}
function clearFields(form){for(const e of form.querySelectorAll('input'))e.value='';}
function guardedStart(){if(syncBusy()||!enabled||document.documentElement.dataset.appUpdating)return false;busy=true;syncControls();return true;}
function finish(){busy=false;syncControls();}
function authMessage(e){return (e?.stage==='time'?'连接阶段（OKX 公共服务及校时）：':'鉴权阶段（账户及只读权限）：')+denyText(e);}
function wipe(c){if(c)c.key=c.secret=c.pass='';}
function resetClient(){client?.close();client=null;account=null;authToken=null;}
async function checkConnection(credentials,token){
  let candidate;
  try{
    ui.note.textContent='正在连接 OKX、校时并核对只读权限…';
    candidate=await createOkxRead(credentials);
    candidate.startDeadline(40_000);
    const checked=await candidate.authenticate();
    candidate.clearDeadline();
    if(lastUid!==null&&lastUid!==checked.uid){last=0;
      try{localStorage.removeItem(metaKey);}catch{}}
    lastUid=checked.uid;
    readHome(token);
    resetClient();client=candidate;account=checked;authToken=token;
    try{localStorage.removeItem(vaultKey);}catch{}
    ui.note.textContent='已连接 · 只读。';
    await loadLastSync();
    return true;
  }catch(e){
    candidate?.close();
    resetClient();
    if(e?.notReadOnly){
      clearHome();
      saved=!await clearDevice(token);
      if(!saved){try{localStorage.removeItem(vaultKey);localStorage.removeItem(metaKey);}catch{}last=0;}
      ui.note.textContent='已拒绝并移除不是纯只读的配置。请使用权限仅为 Read 的 Key。';
    }else{
      ui.note.textContent=(saved?'配置已保存，无需重填。':'')+authMessage(e);
    }
  }finally{wipe(credentials);finish();}
}
async function fromDevice(){
  let info;
  try{info=await loadDevice();}
  catch{saved=true;ui.note.textContent='无法读取本机保存的配置。原配置未删除。';return false;}
  saved=!!info;
  if(!info){clearHome();return false;}
  readHome(info.token);
  if(navigator.onLine===false){wipe(info.credentials);return false;}
  return checkConnection(info.credentials,info.token);
}
async function saveThenCheck(credentials){
  let token;
  try{
    token=await saveDevice(credentials);
    clearHome();
    saved=true;ui.form.hidden=true;clearFields(ui.form);syncControls();
  }catch{
    wipe(credentials);ui.note.textContent='浏览器未能加密保存，请检查本机站点存储；未发送连接请求。';
    finish();return;
  }
  await checkConnection(credentials,token);
}
ui.edit.onclick=()=>{ui.form.hidden=!ui.form.hidden;if(!ui.form.hidden)by('okx-key').focus();else clearFields(ui.form);};
ui.form.onsubmit=e=>{
  e.preventDefault();
  const credentials={key:by('okx-key').value.trim(),secret:by('okx-secret').value.trim(),pass:by('okx-pass').value};
  if(!validCredentials(credentials)){ui.note.textContent='请检查三项 API 配置的格式。';wipe(credentials);return;}
  if(!guardedStart()){wipe(credentials);return;}
  void saveThenCheck(credentials);
};
ui.unlock.onsubmit=async e=>{
  e.preventDefault();if(!guardedStart())return;
  const password=by('okx-unlock-pass').value;clearFields(ui.unlock);
  let old;
  try{old=await unlock(stored(vaultKey),password);}
  catch{ui.note.textContent='旧版口令不正确或密文无法解密；原配置未删除。可重新填写 API 配置。';finish();return;}
  await saveThenCheck(old);
};
ui.remove.onclick=async()=>{
  if(!confirm('清除此浏览器保存的 OKX 凭据？历史交易数据库不受影响。')||!guardedStart())return;
  try{
    resetClient();await clearDevice();clearHome();
    localStorage.removeItem(vaultKey);localStorage.removeItem(metaKey);last=0;lastUid=null;saved=false;
    ui.form.hidden=true;clearFields(ui.form);clearFields(ui.unlock);
    void loadLastSync();
    ui.note.textContent='已解除本机连接。如需撤销 Key，请在 OKX 操作。';
  }catch{ui.note.textContent='浏览器未确认清除，请重试。';}
  finally{finish();}
};
function renderResult(r){
  syncReport=r??null;last=r?.at??0;
  ui.last.textContent=last?localTime(last):'尚无';
}
async function loadLastSync(){
  try{renderResult(await requestDatabase('sync-last'));}catch{}
}
async function runSync(active,checked){
  try{
    await navigator.locks.request('okx-trade-manager:phone-sync:'+scope,{ifAvailable:true},async lock=>{
      if(!lock){homeSyncNote=ui.note.textContent='另一个窗口正在同步。';return;}
      // Recheck Read permission and the identity before any potential database write.
      const ctx=await requestDatabase('sync-context',{uid:checked.uid});
      if(!ctx)throw Error('请先导入手机本地历史库。');
      if(ctx.account==='mismatch')throw Error('当前 OKX 账户与历史库不一致；未写入。');
      homeSyncNote='正在同步交易…';emitHome();
      ui.note.textContent='正在核对账户、读取新增交易…';
      const preview=await pullPreview(active,ctx.evidence,status=>{ui.note.textContent=status;},ctx.windows);
      if(active.signal?.aborted)throw new ReadError('timeout');
      if(active!==client||document.documentElement.dataset.appUpdating||navigator.onLine===false)throw Error('本次同步已暂停，原历史库保留。');
      const report=await requestDatabase('sync-commit',{uid:checked.uid,preview});
      renderResult(report);
      const t=report.newCycles.closed+report.newCycles.open;
      homeSyncNote=t?'新增 '+t+' 笔交易':'交易同步完成，无新增';
      ui.note.textContent=(t?'同步完成，新增 '+t+' 笔交易。':'同步完成，没有新增交易。')+
        (report.pending?'有 '+report.pending+' 笔成交待核对。':report.coverage?' 部分旧历史范围待核对。':'');
      window.dispatchEvent(new Event('okx-sync-database-changed'));
    });
  }catch(e){
    homeSyncNote=e?.key?denyText(e):e.message;
    ui.note.textContent=homeSyncNote+' 已保留本机数据。';
  }
}
async function performRefresh(page){
 homeSyncNote='';
 if(!client){
   if(!await fromDevice())return navigator.onLine===false?'离线，已保留本机数据':ui.note.textContent||'尚未连接，已保留本机数据';
 }else{
   if(navigator.onLine===false)return '离线，已保留本机数据';
   try{
     client.startDeadline(40_000);
     const checked=await client.authenticate();
     if(account.uid!==checked.uid)throw new ReadError('denied');
     account=checked;
   }catch(e){
     const token=authToken;resetClient();
     if(e?.notReadOnly){clearHome();try{saved=!await clearDevice(token);}catch{}}
     homeSyncNote=ui.note.textContent=authMessage(e);return homeSyncNote;
   }
 }
 const active=client, checked=account;
 try{
   if(page==='home'||page==='settings'||page==='startup'){
     active.startDeadline(30_000);
     await refreshHomeAccount();
   }
   active.startDeadline(80_000);
   await runSync(active,checked);
   return homeSyncNote||'刷新完成';
 }finally{active.clearDeadline();}
}
export function refreshOkx(page){
 if(refreshTask)return refreshTask;
 if(!enabled||busy||homeBusy||document.documentElement.dataset.appUpdating)return Promise.resolve('正在处理其他操作，请稍后刷新。');
 refreshTask=Promise.resolve().then(()=>performRefresh(page)).catch(()=>{
   homeSyncNote=ui.note.textContent='读取未完成，已保留本机数据。';return homeSyncNote;
 }).finally(()=>{refreshTask=null;syncControls();});
 syncControls();return refreshTask;
}
ui.previewButton.onclick=()=>void refreshOkx('settings');
by('okx-manage').ontoggle=e=>{if(!e.target.open){ui.form.hidden=true;clearFields(ui.form);clearFields(ui.unlock);}};

ui.restore.onclick=async()=>{
  if(!confirm('恢复会撤销最近一次同步后的本机数据库变更。确定使用同步恢复点吗？')||!guardedStart())return;
  try{
    await requestDatabase('restore-sync',{replace:true});await loadLastSync();
    ui.restoreStatus.textContent='已恢复到同步前的本机数据库。';
    window.dispatchEvent(new Event('okx-sync-database-changed'));
  }catch(e){ui.restoreStatus.textContent=e.message;}
  finally{finish();}
};
window.addEventListener('okx-history-imported',()=>void loadLastSync().then(syncControls));
window.addEventListener('pagehide',e=>{if(!e.persisted)resetClient();});
if(!enabled)ui.note.textContent='请在受信任的 HTTPS 地址使用新版 Chrome。';
syncControls();
if(enabled){void loadLastSync().then(syncControls);void refreshOkx('startup');}
window.addEventListener('okx-home-opened',emitHome);
window.addEventListener('okx-home-refresh',()=>void refreshOkx('home'));
window.addEventListener('offline',()=>{homeNote='离线，保留上次账户数据';syncControls();});
window.addEventListener('online',()=>{if(homeNote.startsWith('离线'))homeNote='已恢复网络，可手动刷新';syncControls();});
