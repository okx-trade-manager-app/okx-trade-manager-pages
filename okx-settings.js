import { createOkxRead, instruments, algoKinds, errorText, validCredentials } from './okx-read.mjs';
import { unlock, vaultKey, saveDevice, loadDevice, clearDevice, loadBinding, saveBinding } from './okx-vault.mjs';
import { requestDatabase } from './db-client.js';
import { pullPreview } from './sync-pull.mjs';
import { localTime } from './trade-display.js';

const by=id=>document.getElementById(id);
const ui={form:by('okx-connect-form'),unlock:by('okx-unlock-form'),panel:by('okx-connection'),edit:by('okx-edit'),
  refresh:by('okx-refresh'),retest:by('okx-retest'),proof:by('okx-binding-file'),binding:by('okx-binding-status'),remove:by('okx-remove'),status:by('okx-status'),last:by('okx-last'),
  note:by('okx-note'),snapshot:by('okx-snapshot'),previewButton:by('okx-incremental'),preview:by('okx-preview')};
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
let last=Number(stored(metaKey))||0;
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
  ui.retest.hidden=!saved;ui.remove.hidden=!saved&&!legacy;ui.unlock.hidden=saved||!legacy;
  ui.edit.textContent=saved||legacy?'修改连接配置':'配置专用只读密钥';
  for(const el of ui.panel.querySelectorAll('button,input'))el.disabled=busy||!enabled||(el===ui.proof&&!client);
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
function updateLast() {last=Date.now();try{localStorage.setItem(metaKey,String(last));}catch{}ui.last.textContent=localTime(last);}
function guardedStart(){if(busy||!enabled||document.documentElement.dataset.appUpdating)return false;busy=true;syncControls();return true;}
function finish(){busy=false;syncControls();}
function authMessage(e){return (e?.stage==='time'?'连接阶段（OKX 公共服务及校时）：':'鉴权阶段（账户及只读权限）：')+denyText(e);}
function wipe(c){if(c)c.key=c.secret=c.pass='';}
function resetClient(){client?.close();client=null;account=null;}
async function bindContext(activeAccount,proof){
  try{
    const ctx=await requestDatabase('sync-context',{uid:activeAccount.uid,proof});
    ui.binding.textContent=ctx.account==='matched'?'历史账户已核对。增量仍仅预览。':
      ctx.account==='mismatch'?'当前 OKX 账户与历史库不一致，已阻止增量预览。':
      '历史账户待核对：需与本机历史库一致的核对文件。';
    return ctx;
  }catch(e){ui.binding.textContent='尚无法核对本机历史库。';throw e;}
}
async function checkConnection(credentials,token){
  let candidate;
  try{
    ui.note.textContent='正在连接 OKX、校时并核对只读权限…';
    candidate=await createOkxRead(credentials);
    const checked=await candidate.authenticate();
    if(lastUid!==null&&lastUid!==checked.uid){ui.snapshot.replaceChildren();ui.preview.replaceChildren();last=0;
      try{localStorage.removeItem(metaKey);}catch{}}
    lastUid=checked.uid;
    resetClient();client=candidate;account=checked;
    try{localStorage.removeItem(vaultKey);}catch{}
    ui.note.textContent='只读连接已通过。点击「获取最新数据」读取账户。';
    try{await bindContext(checked,await loadBinding());}catch{}
  }catch(e){
    candidate?.close();
    resetClient();
    if(e?.notReadOnly){
      ui.snapshot.replaceChildren();ui.preview.replaceChildren();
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
    if(!savedInfo){finish();return;}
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
    resetClient();await clearDevice();
    localStorage.removeItem(vaultKey);localStorage.removeItem(metaKey);last=0;lastUid=null;saved=false;
    ui.form.hidden=true;clearFields(ui.form);clearFields(ui.unlock);ui.snapshot.replaceChildren();ui.preview.replaceChildren();
    ui.binding.textContent='历史账户待重新核对。';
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
ui.proof.onchange=async()=>{
  const file=ui.proof.files[0];ui.proof.value='';
  if(!file||!account||!guardedStart())return;
  try{
    if(file.size>8192)throw Error('invalid proof');
    const proof=JSON.parse(await file.text()),ctx=await bindContext(account,proof);
    if(ctx.account!=='matched')throw Error('not matched');
    await saveBinding(proof);
    ui.note.textContent='历史账户绑定已保存在本机。仍只提供增量预览。';
  }catch{ui.note.textContent='核对文件、当前账户或本机历史库不能相互验证，未保存新绑定。';}
  finally{finish();}
};
function paintPreview(r){
  const lines=[create('p','临时预览：未写入本机历史库。'+(r.account==='unbound'?'本机库未绑定 OKX 账户，不确认归并。':''))];
  const kindName={orders:'订单',fills:'成交',bills:'资金账单',algos:'策略委托'};
  for(const inst of instruments){
    const part=create('p',inst+'：'+Object.entries(r.counts[inst]).map(([k,c])=>kindName[k]+' 新 '+c.new+'／更新 '+c.updated+'／重叠 '+c.already+'／旧区间待核对 '+c.preBoundary).join('；'));
    part.className='okx-row';lines.push(part);
    const inventory=r.inventory.find(x=>x.inst===inst);
    lines.push(create('p',!inventory?.compared?'当前仓位未能可靠对账；可能是历史覆盖或账户归属未确认。':
      inventory.matched?'新增成交重放的仓位与 OKX 快照一致。':'新增成交与 OKX 快照不一致，不纳入已核验周期。'));
  }
  const status={'zero-candidate':'已闭合预览',open:'未平仓预览',pending:'待核对'};
  lines.push(showRows('新增周期',r.cycles,c=>[c.inst,sideName[c.direction]??'方向待核对',status[c.status],
    c.fills+' 笔成交','不含资金费净额 '+values(c.netExFunding),'已归属资金费 '+values(c.funding)].join(' · ')));
  lines.push(showRows('各来源覆盖范围',r.coverage,c=>[c.inst,c.resource,
    c.complete?'覆盖已检查':'范围不完整或待确认',c.pages+' 页',c.oldest?localTime(c.oldest):'无返回起点',
    c.newest?localTime(c.newest):'无返回终点'].join(' · ')));
  lines.push(create('p','未分配资金费 '+r.unallocatedFunding+' 笔；无效／未归属记录 '+r.rejected+'；冲突 '+r.conflicts+'。'));
  ui.preview.replaceChildren(...lines);
}
ui.previewButton.onclick=async()=>{
  if(!client||!account||!guardedStart())return;
  const active=client;
  try{
    const proof=await loadBinding(), uid=account.uid;
    const ctx=await bindContext(account,proof);
    if(ctx.account==='mismatch'){ui.note.textContent='当前账户与历史库不一致；未生成预览。';return;}
    const preview=await pullPreview(active,ctx.evidence,message=>{ui.note.textContent=message;});
    const report=await requestDatabase('stage-preview',{uid,preview,proof});
    paintPreview(report);updateLast();ui.note.textContent='增量预览已完成；未写入手机历史数据库。';
  }catch(e){ui.note.textContent=e?.key?denyText(e):'无法完成增量预览，请确认已导入历史库并保持网络连接。';}
  finally{finish();}
};
window.addEventListener('pagehide',()=>{resetClient();});
window.addEventListener('pageshow',e=>{if(e.persisted){syncControls();void fromDevice(true);}});
if(!enabled)ui.note.textContent='请在受信任的 HTTPS 地址使用新版 Chrome。';
syncControls();
if(enabled)void fromDevice(true);
