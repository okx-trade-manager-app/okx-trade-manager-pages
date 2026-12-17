import { createOkxRead, instruments, algoKinds, errorText } from './okx-read.mjs';
import { seal, unlock, vaultKey } from './okx-vault.mjs';
import { requestDatabase } from './db-client.js';
import { pullPreview } from './sync-pull.mjs';
import { localTime } from './trade-display.js';

const by=id=>document.getElementById(id);
const ui={form:by('okx-connect-form'),unlock:by('okx-unlock-form'),panel:by('okx-connection'),edit:by('okx-edit'),
  refresh:by('okx-refresh'),lock:by('okx-lock'),remove:by('okx-remove'),status:by('okx-status'),last:by('okx-last'),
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
const enabled=!!globalThis.crypto?.subtle && isSecureContext;
let client=null, account=null, pending=null, busy=false, generation=0;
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
  const saved=!!stored(vaultKey);
  ui.status.textContent=client?'已连接 · 只读':saved?'已保存，待解锁':'未连接';
  ui.last.textContent=last?localTime(last):'尚无';
  ui.lock.hidden=ui.refresh.hidden=ui.previewButton.hidden=!client;
  ui.remove.hidden=!saved;
  ui.edit.textContent=saved?'修改连接配置':'配置专用只读密钥';
  ui.unlock.hidden=!saved||!!client;
  for(const el of ui.panel.querySelectorAll('button,input')) if(el!==ui.lock&&el!==ui.remove)el.disabled=busy||!enabled;
}
function wipe(form){for(const e of form.querySelectorAll('input')) if(e.type!=='checkbox')e.value='';else e.checked=false;}
function lock(message='连接已锁定。再次读取前请解锁。'){
  ++generation;
  client?.close();pending?.close();client=pending=account=null;busy=false;
  wipe(ui.form);wipe(ui.unlock);ui.form.hidden=true;
  ui.snapshot.replaceChildren();ui.preview.replaceChildren();ui.note.textContent=message;syncControls();
}
function updateLast() {last=Date.now();try{localStorage.setItem(metaKey,String(last));}catch{}}
function guardedStart(){if(busy||!enabled||document.documentElement.dataset.appUpdating)return null;busy=true;syncControls();return ++generation;}
function finish(n){if(generation===n){busy=false;pending=null;syncControls();}}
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
  ui.snapshot.replaceChildren(equity,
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
async function attach(credentials,password,save,n){
  let candidate;
  try{
    candidate=await createOkxRead(credentials);
    if(n!==generation){candidate.close();return;}
    pending=candidate;
    const checked=await candidate.authenticate();
    if(n!==generation)return;
    if(save){
      const ciphertext=await seal(credentials,password);
      if(n!==generation)return;
      localStorage.setItem(vaultKey,ciphertext);
      localStorage.removeItem(metaKey);last=0;
    }
    client?.close();client=candidate;account=checked;pending=null;
    ui.snapshot.replaceChildren();ui.preview.replaceChildren();
    ui.form.hidden=ui.unlock.hidden=true;
    updateLast();
    ui.note.textContent='已确认只读，正在获取账户预览…';
    const snapshot=await loadSnapshot(candidate);
    if(n===generation)paint(snapshot);
  }catch(error){
    if(candidate!==client)candidate?.close();
    if(n===generation) ui.note.textContent=error?.key?denyText(error):
      '未能保存或解锁本地凭据，请核对解锁口令和浏览器存储设置。';
  }finally{
    credentials.key=credentials.secret=credentials.pass='';password='';
    finish(n);
  }
}
ui.edit.onclick=()=>{ui.form.hidden=!ui.form.hidden;if(!ui.form.hidden)by('okx-key').focus();else wipe(ui.form);};
ui.form.onsubmit=e=>{
  e.preventDefault();
  if(!by('okx-dedicated').checked)return;
  const n=guardedStart();if(n===null)return;
  const credentials={key:by('okx-key').value.trim(),secret:by('okx-secret').value.trim(),pass:by('okx-pass').value};
  const password=by('okx-local-pass').value;
  const confirmed=by('okx-local-confirm').value===password;
  wipe(ui.form);
  if(!confirmed){ui.note.textContent='两次输入的解锁口令不一致。';finish(n);return;}
  ui.note.textContent='正在测试 Global 专用只读连接…';
  void attach(credentials,password,true,n);
};
ui.unlock.onsubmit=async e=>{
  e.preventDefault();const n=guardedStart();if(n===null)return;
  const password=by('okx-unlock-pass').value;wipe(ui.unlock);
  ui.note.textContent='正在解锁并核对只读权限…';
  try{
    const credentials=await unlock(stored(vaultKey),password);
    if(n===generation)await attach(credentials,'',false,n);
    else credentials.key=credentials.secret=credentials.pass='';
  }catch{if(n===generation)ui.note.textContent='解锁失败：口令不正确或密文已损坏。';finish(n);}
};
ui.lock.onclick=()=>lock();
ui.remove.onclick=()=>{
  if(!confirm('清除这台设备上的 OKX 凭据和预览？历史交易数据库不受影响。'))return;
  lock('已解除本机连接。若需撤销 OKX 上的密钥，请在 OKX 操作。');
  try{localStorage.removeItem(vaultKey);localStorage.removeItem(metaKey);last=0;}
  catch{ui.note.textContent='浏览器目前无法清除已保存的密文。连接已锁定。';}syncControls();
};
ui.refresh.onclick=async()=>{
  if(!client)return;
  const n=guardedStart();if(n===null)return;
  const active=client;ui.note.textContent='正在读取 OKX…';
  try {const checked=await active.authenticate();if(n!==generation)return;account=checked;
    const snapshot=await loadSnapshot(active);if(n===generation)paint(snapshot);
  }catch(e){if(n===generation)ui.note.textContent=denyText(e)+' 已保留上次成功预览。';}
  finally{finish(n);}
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
  if(!client)return;
  const n=guardedStart();if(n===null)return;
  const active=client;
  try{
    account=await active.authenticate();if(n!==generation)return;
    const uid=account.uid;
    const ctx=await requestDatabase('sync-context',{uid});
    if(ctx.account==='mismatch'){ui.note.textContent='当前 OKX 账户与本机历史库不一致；未生成预览。';return;}
    const preview=await pullPreview(active,ctx.evidence,message=>{if(n===generation)ui.note.textContent=message;});
    if(n!==generation)return;
    const report=await requestDatabase('stage-preview',{uid,preview});
    if(n===generation){paintPreview(report);updateLast();ui.note.textContent='增量预览已完成；未写入手机历史数据库。';}
  }catch(e){if(n===generation)ui.note.textContent=e?.key?denyText(e):'无法完成增量预览，请确认已导入历史库并保持网络连接。';}
  finally{finish(n);}
};
window.addEventListener('pagehide',()=>lock(''));
document.addEventListener('visibilitychange',()=>{if(document.hidden&&(client||pending||busy))lock();});
if(!enabled)ui.note.textContent='请在受信任的 HTTPS 地址使用新版 Chrome。';
syncControls();
