import { createOkxRead, instruments, algoKinds, errorText, validCredentials } from './okx-read.mjs';
import { unlock, vaultKey, saveDevice, loadDevice, clearDevice } from './okx-vault.mjs';
import { requestDatabase } from './db-client.js';
import { pullPreview } from './sync-pull.mjs';
import { localTime } from './trade-display.js';

const by=id=>document.getElementById(id);
const ui={form:by('okx-connect-form'),unlock:by('okx-unlock-form'),panel:by('okx-connection'),edit:by('okx-edit'),
  refresh:by('okx-refresh'),retest:by('okx-retest'),restore:by('okx-restore-sync'),newCycles:by('okx-new-cycles'),remove:by('okx-remove'),status:by('okx-status'),last:by('okx-last'),
  note:by('okx-note'),snapshot:by('okx-snapshot'),previewButton:by('okx-incremental'),preview:by('okx-preview')};
const homeKey='okx-trade-manager:home-read:v1';
const metaKey='okx-trade-manager:last-okx-read:v1';
const stored=k=>{try{return localStorage.getItem(k);}catch{return null;}};
function denyText(error){return errorText[error?.key]??'这次未能完成读取，请检查设置或稍后重试。';}
const modeName={cross:'全仓',isolated:'逐仓',cash:'现货'};
const sideName={long:'做多',short:'做空',net:'单向',buy:'买入',sell:'卖出'};
const stateName={live:'挂单中',partially_filled:'部分成交',filled:'已成交',canceled:'已撤销',effective:'已触发',
  canceled_advanced:'已撤销',order_failed:'委托失败'};
const orderName={conditional:'条件／止盈止损',trigger:'触发委托',oco:'双向止盈止损',limit:'限价',market:'市价'};
const values=x=>x===undefined||x===null||x===''?'未提供':String(x);
const fmtTime=t=>/^\d{13}$/.test(t??'')?localTime(Number(t), 'second'):'未提供';
const numberOf=(s)=>/^[-+]?\d+(?:\.\d+)?$/.test(s??'')?s:'未提供';
const enabled=!!globalThis.crypto?.subtle && !!globalThis.indexedDB && isSecureContext;
let client=null,account=null,busy=false,saved=false,lastUid=null;
let last=0,lastAttempt=0,syncReport=null,authToken=null,timer=0,home=null,homeNote='',homeSyncNote='',homeBusy=false;
const homeVisible=()=>!document.querySelector('[data-page="home"]').hidden;
function emitHome(){
 window.dispatchEvent(new CustomEvent('okx-home-state',{detail:{...home,last,syncNote:homeSyncNote,busy:busy||homeBusy,connected:!!client,
  note:homeNote||(navigator.onLine===false?'离线，显示上次读取':client?'已连接 · 只读':home?'未连接，显示上次读取':'未连接')}}));
}
function clearHome(){home=null;homeNote='';homeSyncNote='';try{localStorage.removeItem(homeKey);}catch{}emitHome();}
function readHome(token){try{const h=JSON.parse(stored(homeKey));if(h?.token===token&&h.data?.at)home=h.data;}catch{}emitHome();}
function num(x){return typeof x==='string'&&/^[-+]?\d+(?:\.\d+)?$/.test(x)&&Number.isFinite(Number(x))?x:null;}
function briefOrder(r){
 return {name:r.instId?.split('-')[0]+' 永续',size:num(r.sz), side:sideName[r.posSide]??sideName[r.side]??'未知',
  state:stateName[r.state]??'—',type:orderName[r.ordType]??'委托',price:num(r.px??r.orderPx),
  trigger:num(r.triggerPx),tp:num(r.tpTriggerPx),sl:num(r.slTriggerPx)};
}
async function refreshHomeAccount(force=false){
 if(!client||homeBusy||busy||(!force&&(!homeVisible()||Date.now()-(home?.at??0)<INTERVAL))||navigator.onLine===false){emitHome();return;}
 const active=client, token=authToken;
 homeBusy=true;homeNote='正在读取账户和委托…';syncControls();
 try{
  const balance=await active.page('balance'), a=balance.flatMap(x=>x.details??[]).find(x=>x.ccy==='USDT');
  const positions=[],orders=[],algos=[];
  for(const inst of instruments){
   positions.push(...await active.page('positions',inst));
   orders.push(...await active.page('ordersPending',inst,{limit:100}));
   for(const kind of algoKinds)algos.push(...await active.page('algoPending',inst,{ordType:kind,limit:100}));
  }
  if(active!==client||token!==authToken)return;
  const data={at:Date.now(),asset:{eq:num(a?.eq),available:num(a?.availBal),upl:num(a?.upl)},
   positions:positions.filter(r=>num(r.pos)!==null&&Number(r.pos)!==0).map(r=>({
    name:r.instId?.split('-')[0]+' 永续',side:sideName[r.posSide]??'未知',size:num(r.pos),avg:num(r.avgPx),mark:num(r.markPx),
    leverage:num(r.lever),mode:modeName[r.mgnMode],upl:num(r.upl),roi:num(r.uplRatio)===null?null:Number(r.uplRatio),liq:Number(r.liqPx)>0?num(r.liqPx):null
   })),orders:orders.map(briefOrder),algos:algos.map(briefOrder)};
  home=data;homeNote=(orders.length>=100||algos.length>=100)?'活动委托较多，仅显示各接口首批记录':'';
  try{localStorage.setItem(homeKey,JSON.stringify({token,data}));}catch{}
 }catch(e){
  if(active===client)homeNote=denyText(e)+(home?' 显示上次读取。':'');
 }finally{homeBusy=false;syncControls();scheduleAuto();}
}

const INTERVAL=5*60*1000;
const scope=new URL('.',import.meta.url).pathname;
export const syncBusy=()=>busy;
function create(tag,value){const n=document.createElement(tag);if(value!==undefined)n.textContent=value;return n;}
function showRows(title,rows,render){
  const wrap=create('details'); const sum=create('summary',title+' · '+rows.length+' 条');
  wrap.append(sum);
  if(!rows.length)wrap.append(create('p','当前没有可显示的记录。'));
  else for(const row of rows){const entry=create('p',render(row));entry.className='okx-row';wrap.append(entry);}
  return wrap;
}
function syncControls(){
  const legacy=!!stored(vaultKey);
  ui.status.textContent=client?'已连接 · 只读':saved?'已保存，待验证':legacy?'旧版配置待迁移':'未连接';
  ui.last.textContent=last?localTime(last):'尚无';
  ui.refresh.hidden=ui.previewButton.hidden=!client;
  ui.restore.hidden=!syncReport?.hasRecovery;
  ui.retest.hidden=!saved;ui.remove.hidden=!saved&&!legacy;ui.unlock.hidden=saved||!legacy;
  ui.edit.textContent=saved||legacy?'修改连接配置':'配置专用只读密钥';
  for(const el of ui.panel.querySelectorAll('button,input'))el.disabled=busy||homeBusy||!enabled;
  emitHome();
}
async function loadSnapshot(active){
  const balance=await active.page('balance');
  const positions=[],orders=[],algos=[],recentOrders=[],fills=[],bills=[],failures=[];
  async function optional(name,run){try{return await run();}catch(e){failures.push(name+'：'+denyText(e));return [];}}
  for(const inst of instruments){
    positions.push(...await active.page('positions',inst));
    orders.push(...await optional(inst+' 普通委托',()=>active.page('ordersPending',inst,{limit:10})));
    for(const kind of algoKinds)algos.push(...await optional(inst+' '+orderName[kind],()=>active.page('algoPending',inst,{ordType:kind,limit:4})));
    recentOrders.push(...await optional(inst+' 近期订单',()=>active.page('recentOrders',inst,{limit:5})));
    fills.push(...await optional(inst+' 最新成交',()=>active.page('recentFills',inst,{limit:5})));
    bills.push(...await optional(inst+' 最新账单',()=>active.page('recentBills',inst,{limit:5})));
  }
  return {balance,positions:positions.filter(p=>p.pos!==''&&Number(p.pos)!==0),orders,algos,recentOrders,fills,bills,failures};
}
function paint(s){
  // Do not replace a previous complete result with a failed/partial refresh.
  if(s.failures.length&&ui.snapshot.childElementCount) {
    ui.note.textContent='本次有接口未读成功，已保留上次结果。'+s.failures[0];return;
  }
  const equity=create('p','账户总权益：'+numberOf(s.balance[0]?.totalEq)+' USD');
  const assets=s.balance.flatMap(r=>r.details??[]).filter(r=>r.ccy==='USDT');
  const orders=r=>[r.instId,sideName[r.posSide]??sideName[r.side]??'方向未提供',orderName[r.ordType]??'委托',
    stateName[r.state]??'状态未提供','数量 '+numberOf(r.sz),'委托价 '+numberOf(r.px),fmtTime(r.uTime??r.cTime)].join(' · ');
  ui.snapshot.replaceChildren(equity,create('p','本次账户数据读取：'+localTime(Date.now())),
    showRows('USDT 资产',assets,r=>['现金余额 '+numberOf(r.cashBal),'权益 '+numberOf(r.eq),'可用余额 '+numberOf(r.availBal)].join(' · ')),
    showRows('BTC／ETH 持仓',s.positions,r=>[r.instId,sideName[r.posSide]??'方向未提供',modeName[r.mgnMode]??'模式未提供',
      '仓位 '+numberOf(r.pos)+' 张','均价 '+numberOf(r.avgPx),'标记价 '+numberOf(r.markPx),'未实现盈亏 '+numberOf(r.upl)+' '+values(r.ccy)].join(' · ')),
    showRows('当前普通委托',s.orders,orders),
    showRows('当前条件／止盈止损委托',s.algos,r=>orders(r)+' · 止盈触发 '+numberOf(r.tpTriggerPx)+' · 止损触发 '+numberOf(r.slTriggerPx)+' · 触发价 '+numberOf(r.triggerPx)),
    showRows('近期订单',s.recentOrders,orders),
    showRows('最新成交',s.fills,r=>[r.instId,sideName[r.side]??'方向未提供',fmtTime(r.fillTime??r.ts),
      '成交 '+numberOf(r.fillSz)+' 张','价格 '+numberOf(r.fillPx),'手续费 '+numberOf(r.fee)+' '+values(r.feeCcy)].join(' · ')),
    showRows('最新资金账单',s.bills,r=>[r.instId,fmtTime(r.ts),r.type==='8'?'资金费':'资金事件 '+values(r.type)+'/'+values(r.subType),
      '金额 '+numberOf(r.balChg??r.pnl)+' '+values(r.ccy)].join(' · ')));
  if(!s.failures.length)updateLast();
  ui.note.textContent=s.failures.length?'初次读取有未完成接口：'+s.failures[0]:'读取完成。只是账户预览，未改手机历史库。';
}

function clearFields(form){for(const e of form.querySelectorAll('input'))e.value='';}
function updateLast() {}
function guardedStart(){if(busy||homeBusy||!enabled||document.documentElement.dataset.appUpdating)return false;busy=true;syncControls();return true;}
function finish(){busy=false;syncControls();}
function authMessage(e){return (e?.stage==='time'?'连接阶段（OKX 公共服务及校时）：':'鉴权阶段（账户及只读权限）：')+denyText(e);}
function wipe(c){if(c)c.key=c.secret=c.pass='';}
function resetClient(){client?.close();client=null;account=null;authToken=null;}
async function checkConnection(credentials,token){
  let candidate;
  try{
    ui.note.textContent='正在连接 OKX、校时并核对只读权限…';
    candidate=await createOkxRead(credentials);
    const checked=await candidate.authenticate();
    if(lastUid!==null&&lastUid!==checked.uid){ui.snapshot.replaceChildren();ui.preview.replaceChildren();last=0;
      try{localStorage.removeItem(metaKey);}catch{}}
    lastUid=checked.uid;
    readHome(token);
    resetClient();client=candidate;account=checked;authToken=token;
    try{localStorage.removeItem(vaultKey);}catch{}
    ui.note.textContent='已连接。同步结果稍后显示。';
    await loadLastSync();
    scheduleAuto();
    if(homeVisible())setTimeout(()=>void refreshHomeAccount(),100);
  }catch(e){
    candidate?.close();
    resetClient();
    if(e?.notReadOnly){
      ui.snapshot.replaceChildren();ui.preview.replaceChildren();clearHome();
      saved=!await clearDevice(token);
      if(!saved){try{localStorage.removeItem(vaultKey);localStorage.removeItem(metaKey);}catch{}last=0;}
      ui.note.textContent='已拒绝并移除不是纯只读的配置。请使用权限仅为 Read 的 Key。';
    }else{
      ui.note.textContent=(saved?'配置已保存，无需重填。':'')+authMessage(e);
    }
  }finally{wipe(credentials);finish();}
}
async function fromDevice(auto=false){
  if(!guardedStart())return;
  try{
    const savedInfo=await loadDevice();
    saved=!!savedInfo;
    if(!savedInfo){clearHome();finish();return;}
    readHome(savedInfo.token);
    if(document.visibilityState==='hidden'&&auto){wipe(savedInfo.credentials);finish();return;}
    await checkConnection(savedInfo.credentials,savedInfo.token);
  }catch{
    saved=true;
    ui.note.textContent='浏览器无法读取已保存的密文，原配置未删除。可重新填写一次。';
    finish();
  }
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
ui.retest.onclick=()=>fromDevice();
ui.remove.onclick=async()=>{
  if(!confirm('清除此浏览器保存的 OKX 凭据？历史交易数据库不受影响。')||!guardedStart())return;
  try{
    resetClient();await clearDevice();clearHome();
    localStorage.removeItem(vaultKey);localStorage.removeItem(metaKey);last=0;lastUid=null;saved=false;
    ui.form.hidden=true;clearFields(ui.form);clearFields(ui.unlock);ui.snapshot.replaceChildren();ui.preview.replaceChildren();
    clearTimeout(timer);void loadLastSync();
    ui.note.textContent='已解除本机连接。如需撤销 Key，请在 OKX 操作。';
  }catch{ui.note.textContent='浏览器未确认清除，请重试。';}
  finally{finish();}
};
ui.refresh.onclick=async()=>{
  if(!client||!guardedStart())return;
  const active=client;ui.note.textContent='正在读取账户、仓位与委托…';
  try{
    const snapshot=await loadSnapshot(active);
    paint(snapshot);
  }catch(e){ui.note.textContent='业务数据读取：'+denyText(e)+' 已保留上次成功结果。';}
  finally{finish();}
};

function renderResult(r){
  syncReport=r??null;last=r?.at??0;
  ui.last.textContent=last?localTime(last):'尚无';
  ui.newCycles.textContent=r?.newCycles?String(r.newCycles.closed+r.newCycles.open)+' 笔':'尚无';
  if(!r?.counts){ui.preview.replaceChildren();return;}
  const c=r.counts;
  ui.preview.replaceChildren(create('p','订单新增 '+c.orders+'、更新 '+c.updates+'；成交 '+c.fills+'；账单 '+c.bills+'；策略委托 '+c.algos+'。'),
    create('p','保留待核对成交 '+r.pending+' 笔；未归属资金费 '+r.funding.waiting+' 笔；接口待补覆盖 '+r.coverage+' 个。'),
    ...Object.entries(r.positions).map(([inst,state])=>create('p',inst+': '+(state==='matched'?'仓位已核对':'仓位或历史范围待核对'))));
}
async function loadLastSync(){
  try{renderResult(await requestDatabase('sync-last'));}catch{}
}
function scheduleAuto({immediate=false}={}){
  clearTimeout(timer);
  if(!client||document.hidden||navigator.onLine===false)return;
  const wait=immediate?800:Math.max(800,INTERVAL-(Date.now()-Math.max(last,lastAttempt)));
  timer=setTimeout(()=>{if(client&&!document.hidden&&navigator.onLine!==false)void runSync(false);},wait);
}
async function runSync(manual){
  if(homeBusy){if(!manual)timer=setTimeout(()=>void runSync(false),1000);return;}
  if(!client||!account||(!manual&&document.hidden)||navigator.onLine===false||!guardedStart())return;
  const active=client, previously=account.uid;
  try{
    await navigator.locks.request('okx-trade-manager:phone-sync:'+scope,{ifAvailable:true},async lock=>{
      if(!lock){ui.note.textContent='另一个窗口正在同步。';return;}
      // Recheck Read permission and the identity before any potential database write.
      const ctx=await requestDatabase('sync-context',{uid:previously});
      if(!ctx)throw Error('请先导入手机本地历史库。');
      if(ctx.account==='mismatch')throw Error('当前 OKX 账户与历史库不一致；未写入。');
      if(!manual&&ctx.last?.at&&Date.now()-ctx.last.at<INTERVAL){await loadLastSync();return;}
      lastAttempt=Date.now();
      homeSyncNote='正在同步交易…';emitHome();
      ui.note.textContent='正在核对账户、读取新增交易…';
      const checked=await active.authenticate();
      if(active!==client||previously!==checked.uid)throw Error('OKX 账户发生变化；本次未写入。');
      const preview=await pullPreview(active,ctx.evidence,()=>{},ctx.windows);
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
    if(e?.notReadOnly){const token=authToken;resetClient();clearHome();if(token){try{saved=!await clearDevice(token);}catch{}}
      ui.note.textContent='已拒绝非纯只读的配置，历史库未写入。';}
    else ui.note.textContent=e?.key?denyText(e)+' 原历史库保留。':e.message;
    homeSyncNote=e.message?.includes('不一致')?'账户与本机库不一致，未写入':'交易未完成同步，本机记录保留';
  }finally{lastAttempt=Date.now();finish();scheduleAuto();if(!manual&&homeVisible())void refreshHomeAccount();}
}
ui.previewButton.onclick=()=>runSync(true);
ui.restore.onclick=async()=>{
  if(!confirm('恢复会撤销最近一次同步后的本机数据库变更。确定使用同步恢复点吗？')||!guardedStart())return;
  clearTimeout(timer);
  try{
    await requestDatabase('restore-sync',{replace:true});await loadLastSync();
    ui.note.textContent='已恢复到同步前的本机数据库。';
    window.dispatchEvent(new Event('okx-sync-database-changed'));
  }catch(e){ui.note.textContent=e.message;}
  finally{lastAttempt=Date.now();finish();scheduleAuto();}
};
window.addEventListener('online',()=>{if(client)scheduleAuto({immediate:true});else if(saved)void fromDevice(true);});
document.addEventListener('visibilitychange',()=>{if(!document.hidden){if(client)scheduleAuto();else if(saved)void fromDevice(true);}});
window.addEventListener('okx-history-imported',()=>{void loadLastSync();if(client)scheduleAuto({immediate:true});});
window.addEventListener('pagehide',()=>{clearTimeout(timer);resetClient();});
window.addEventListener('pageshow',e=>{if(e.persisted){syncControls();void fromDevice(true);}});
if(!enabled)ui.note.textContent='请在受信任的 HTTPS 地址使用新版 Chrome。';
syncControls();
if(enabled){void loadLastSync();void fromDevice(true);}

window.addEventListener('okx-home-opened',()=>{emitHome();void refreshHomeAccount();});
window.addEventListener('okx-home-refresh',async()=>{if(!client)return;await refreshHomeAccount(true);await runSync(true);});
window.addEventListener('offline',()=>{homeNote='离线，保留上次账户数据';emitHome();});
window.addEventListener('online',()=>{homeNote='';if(homeVisible())void refreshHomeAccount(true);else emitHome();});
