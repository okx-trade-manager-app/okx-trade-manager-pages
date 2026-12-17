import { quantityText,quantityUnit } from './quantity.mjs';
import {requestDatabase} from './db-client.js';
import {element,localTime,shortMoney,duration} from './trade-display.js';
import {initialUI,saveUI} from './ui-state.js';
const by=id=>document.getElementById(id);
const money=v=>v==null?'—':shortMoney(typeof v==='number'?v.toFixed(12):String(v),'USDT');
const fmt=v=>typeof v==='number'&&Number.isFinite(v)?v.toLocaleString('zh-CN',{maximumFractionDigits:2}):'—';
const percent=v=>typeof v==='number'?fmt(v*100)+'%':'—';
function list(data){
 const dl=element('dl',undefined,'dash-metrics');
 for(const [label,value] of data){
  const n=element('div');n.append(element('dt',label),element('dd',String(value??'—')));dl.append(n);
 }
 return dl;
}
function card(title,...nodes){const n=element('section',undefined,'card dash-card');n.append(element('h2',title),...nodes);return n;}
function rowLabel(key){return {long:'做多',short:'做空',unknown:'方向未知',ordinary:'普通交易',strategy:'策略交易'}[key]??key.replace('-USDT-SWAP','');}
const pointName=(row,short=false)=>row?.[2]===undefined?String(row?.[0]??''):(short?localTime(row[2],'second').split(' ').at(-1):localTime(row[2],'second'));
function spark(values,range=[]){
 const rows=values.filter(row=>row[1]!=null&&Number.isFinite(Number(row[1])));
 if(!rows.length)return element('p','暂无可绘制数据','trade-detail-hint');
 const rowsTime=rows.map(r=>r[2]??Date.parse(r[0]+'T23:59:59.999+08:00'));
 const first=range[0]??Date.parse(rows[0][0]+'T00:00:00+08:00');
 const last=Math.max(first+1,range[1]??Date.parse(rows.at(-1)[0]+'T23:59:59.999+08:00'));
 const valuesNum=rows.map(row=>Number(row[1])),low=Math.min(0,...valuesNum),high=Math.max(0,...valuesNum),span=high-low||1;
 const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');
 svg.setAttribute('viewBox','0 0 360 164');svg.setAttribute('class','dash-curve');svg.setAttribute('tabindex','0');
 svg.setAttribute('role','group');svg.setAttribute('aria-label','累计净盈亏，左右方向键选择数据点，时间为北京时间');
 const wrap=element('div'), selected=element('p',undefined,'trade-detail-hint curve-selection');selected.setAttribute('aria-live','polite');
 const node=(tag,attrs,content)=>{const n=document.createElementNS(ns,tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,String(v));if(content!==undefined)n.textContent=content;svg.append(n);return n;};
 const x=t=>58+286*(t-first)/(last-first);
 const y=v=>high===low?76:122-(v-low)/span*99;
 const grid=(x1,y1,x2,y2,css)=>node('line',{x1,y1,x2,y2,class:css});
 const label=(str,x,y,anchor='start')=>node('text',{x,y,'text-anchor':anchor,class:'curve-label'},str);
 const axisNumber=n=>Intl.NumberFormat('zh-CN',{notation:'compact',maximumSignificantDigits:4}).format(n);
 const axisTime=t=>localTime(t).slice(5,10)+(rows[0][0]===rows.at(-1)[0]&&last-first<86400000?' '+localTime(t).slice(11,16):'');
 grid(58,23,58,122,'curve-axis');grid(58,122,344,122,'curve-axis');grid(58,y(0),344,y(0),'curve-zero');
 for(const value of [...new Set([high,low,0])])label(axisNumber(value),54,y(value)+3,'end');
 label('USDT',4,13);label(axisTime(first),58,140);label(axisTime(last),344,140,'end');label('北京时间',201,158,'middle');
 const tone=v=>v>0?'curve-up':v<0?'curve-down':'curve-flat';
 let px=x(first),prev=0;
 for(let i=0;i<rows.length;i++){
  const next=x(rowsTime[i]),v=valuesNum[i];
  grid(px,y(prev),next,y(prev),tone(prev));
  if(prev*v<0){grid(next,y(prev),next,y(0),tone(prev));grid(next,y(0),next,y(v),tone(v));}
  else grid(next,y(prev),next,y(v),tone(v||prev));
  px=next;prev=v;
 }
 grid(px,y(prev),x(last),y(prev),tone(prev));
 const guide=grid(px,23,px,122,'curve-guide'), dot=node('circle',{r:4});
 let current=rows.length-1;
 const pick=i=>{
  current=Math.max(0,Math.min(rows.length-1,i));const v=valuesNum[current],pos=x(rowsTime[current]);
  guide.setAttribute('x1',pos);guide.setAttribute('x2',pos);
  dot.setAttribute('cx',pos);dot.setAttribute('cy',y(v));dot.setAttribute('class',tone(v));
  selected.textContent=pointName(rows[current])+' · '+money(rows[current][1]);};
 const pointer=e=>{
  const pos=svg.getScreenCTM()?.inverse();if(!pos)return;
  const t=new DOMPoint(e.clientX,e.clientY).matrixTransform(pos).x;
  let best=0;for(let i=1;i<rows.length;i++)if(Math.abs(x(rowsTime[i])-t)<=Math.abs(x(rowsTime[best])-t))best=i;
  if(best!==current)pick(best);
 };
 svg.onpointerdown=e=>{svg.setPointerCapture(e.pointerId);pointer(e);};
 svg.onpointermove=e=>{if(svg.hasPointerCapture(e.pointerId))pointer(e);};
 svg.onkeydown=e=>{
  const next={ArrowLeft:current-1,ArrowRight:current+1,Home:0,End:rows.length-1}[e.key];
  if(next!==undefined){e.preventDefault();pick(next);}
 };
 pick(current);wrap.append(svg,selected);
 const details=element('details',undefined,'curve-details');details.append(element('summary','查看明细'));
 details.ontoggle=()=>{if(details.open&&details.children.length===1){
  const data=element('ol');for(const row of rows)data.append(element('li',pointName(row)+' · '+money(row[1])));details.append(data);
 }};wrap.append(details);return wrap;
}
function chart(title, entries, trend=false, limit=24, range){
 if(trend)return card(title,spark(entries,range));
 const result=element('div',undefined,'dash-chart'), selected=element('p','点击图表项目查看金额和数量。','trade-detail-hint');
 selected.setAttribute('aria-live','polite');
 const bars=element('div',undefined,'dash-bars');
 const window=entries.slice(-limit), cap=window.reduce((a,x)=>Math.max(a,Math.abs(Number(x[1]))||0),1e-12);
 for(const row of window){
   const [label,v,count]=row, caption=trend?pointName(row):rowLabel(String(label));
   const action=element('button',undefined,'dash-point');action.type='button';
   const sign=label==='亏损'?-1:label==='保本'?0:Math.sign(Number(v)||0), tone=sign>0?'dash-up':sign<0?'dash-down':'dash-even',t=Math.max(0,Math.min(20,Math.round(Math.abs(Number(v))/cap*20)||0));
   action.append(element('span',caption),element('span',v===null?'—':trend||typeof count==='number'&&typeof v==='string'?money(v):fmt(Number(v)),
      'dash-value '+tone));
   if(!trend&&v!=null){const track=element('span',undefined,'dash-track');track.setAttribute('aria-hidden','true');
    const fill=element('span',undefined,'dash-fill '+tone);fill.style.width=(t?t*2.5:1)+'%';
    if(sign<0)fill.style.right='50%';else fill.style.left='50%';track.append(fill);action.append(track);}
   action.onclick=()=>{selected.textContent=caption+'：'+(count===undefined||typeof v==='string'?money(v):fmt(v)+' 笔')+
     (typeof v==='string'&&count!==undefined?'，'+count+' 条':'');};
   bars.append(action);
 }
 if(!window.length)bars.append(element('p','暂无可绘制数据。'));
 result.append(bars,selected);
 if(entries.length>limit){
  const more=element('details');more.append(element('summary','查看更早的 '+(entries.length-limit)+' 项'));
  const range=entries.slice(0,-limit).reverse(), select=element('select');
  select.setAttribute('aria-label','选择较早的数据');
  select.append(new Option('选择日期', ''));
  range.forEach(([d],i)=>select.append(new Option(trend?pointName(range[i]):rowLabel(String(d)),String(i))));
  select.onchange=()=>{if(select.value!==''){const [d,v,c]=range[Number(select.value)];selected.textContent=rowLabel(d)+'：'+money(v)+(c==null?'':'，'+c+' 条');}};
  more.append(select);result.append(more);
 }
 return card(title,result);
}
function rowsOfCurve(rows){
 if(rows.length&&rows.every(r=>r[0]===rows[0][0]))return rows;
 return [...new Map(rows.map(r=>[r[0],[r[0],r[1]]])).values()];
}
const hold=v=>v==null?'—':duration(0,v);
const sf=by('stats-filters'), custom=[...sf.querySelectorAll('.stats-custom')];
let homeData=null,period=initialUI.homePeriod??'all', tick=0, homeTick=0, statsGranularity='day';
for(const name of ['period','start','end','instrument','direction','mode']){
 const node=sf.elements[name], saved=initialUI.statsFilters?.[name];
 if(typeof saved==='string'&&(node.type==='date'||[...node.options].some(o=>o.value===saved)))node.value=saved;
}
function homePerformance(){
 const n=by('home-performance'), v=homeData?.[period];
 for(const b of by('home-period').querySelectorAll('button'))b.setAttribute('aria-pressed',String(b.dataset.period===period));
 if(!v){n.replaceChildren(element('p','导入或恢复数据库后即可查看。','trade-detail-hint'));return;}
 n.replaceChildren(element('p','普通完整交易 · 不含资金费 · 按北京时间平仓日期','trade-detail-hint'),
   list([['净盈亏',money(v.net)],['完整交易',fmt(v.count)],['胜率',percent(v.winRate)],['手续费',money(v.fee)]]),spark(rowsOfCurve(v.curve),v.curveRange));
}
by('home-period').onclick=e=>{if(e.target.dataset.period){period=e.target.dataset.period;saveUI('homePeriod',period);homePerformance();}};
async function refreshHome(){
 const seq=++homeTick;
 try{const r=await requestDatabase('stats',{filters:{home:true}});if(seq===homeTick){homeData=r;homePerformance();}}
 catch{if(seq===homeTick)by('home-performance').replaceChildren(element('p','暂时无法读取本地统计。'));}
}
async function refreshStats(){
 const seq=++tick, n=by('stats-results'), f=Object.fromEntries(new FormData(sf));
 n.replaceChildren(card('正在读取统计',element('p','正在按当前筛选计算…')));
 custom.forEach(x=>x.hidden=f.period!=='custom');
 if(f.period==='custom'&&f.start&&f.end&&f.start>f.end){n.replaceChildren(card('请检查日期',element('p','开始日期不能晚于结束日期。')));return;}
 try{
  const r=await requestDatabase('stats',{filters:f});
  if(seq!==tick)return;
  if(!r){n.replaceChildren(card('尚无交易数据库',element('p','请在设置中导入历史库或恢复完整备份。')));return;}
  const g=r.ledger??r;
  const explanation=f.mode==='ledger'?'账户金额按成交、资金费实际发生日统计，每条原始记录只计一次，不含充值、提现、保证金调整及未纳入本口径的特殊资金事件。交易质量按完整周期平仓日计算，普通和策略分别用各自净额。':
   f.mode==='ordinary'?'普通交易以平仓日归期。净盈亏不含资金费，与交易列表一致；资金费另列已归属部分。':
   '策略交易按末笔实际成交日归期。净收益含资金费，末笔成交时间不代表策略停止。';
  const summary=card('财务概览',element('p',explanation,'trade-detail-hint'),
   list([['已实现盈亏',money(g.pnl)],['手续费',money(g.fee)],['资金费'+(f.mode==='ordinary'?'（已归属）':''),money(g.funding)],
    [f.mode==='strategy'?'净收益':'净盈亏',money(g.net)]]));
  if(f.mode==='ordinary'&&r.fundingPending)summary.append(element('p','部分历史交易的资金费覆盖尚未核实；此处仅统计已归属金额。','trade-detail-hint'));
  if(r.ledger?.notClassified)summary.append(element('p','有 '+r.ledger.notClassified+' 条资金费未提供方向，未计入此方向筛选。','trade-detail-hint'));
  const k=card('交易表现与风险',list([['完整交易',fmt(r.count)],['盈利 / 亏损 / 保本',[r.wins,r.losses,r.even].map(fmt).join(' / ')],
    ['胜率',percent(r.winRate)],['平均盈利',money(r.avgUp)],['平均亏损',money(r.avgDown)],['盈亏比',fmt(r.payoff)],
    ['利润因子',fmt(r.profitFactor)],['最大单笔盈利',money(r.best)],['最大单笔亏损',money(r.worst)],['累计净额最大回撤',money(g.draw)],
    ['平均持仓',hold(r.avgHold)],['最长持仓',hold(r.maxHold)],['交易频率',r.frequency==null?'—':fmt(r.frequency)+' 笔 / 日']]));
  if(r.count!==r.known)k.append(element('p','已计算胜率以金额完整的 '+r.known+' 笔为分母，合计含缺失项时显示「—」。','trade-detail-hint'));
  const candle=chart('分期盈亏',g.periods[statsGranularity]);
  const gran=element('select');gran.setAttribute('aria-label','盈亏分组');
  for(const [id,title] of Object.entries({day:'按日',week:'按周',month:'按月'}))gran.append(new Option(title,id));
  gran.value=statsGranularity;gran.onchange=()=>{statsGranularity=gran.value;void refreshStats();};candle.insertBefore(gran,candle.children[1]);
  n.replaceChildren(summary,k,chart('累计净盈亏（非账户权益）',rowsOfCurve(g.curve),true,10,g.curveRange),candle,
    chart('盈亏交易分布',[['盈利',r.wins,r.wins],['亏损',r.losses,r.losses],['保本',r.even,r.even]]),
    chart('品种对比',g.instruments),chart('多空对比',g.directions),chart('交易类别',r.classes),chart('持仓时长与表现',r.duration));
 }catch{if(seq===tick)n.replaceChildren(card('无法读取统计',element('p','请确认本机数据库可用后再试。')));}
}
sf.onchange=()=>{saveUI('statsFilters',Object.fromEntries(new FormData(sf)));void refreshStats();};
sf.onsubmit=e=>e.preventDefault();
export function refreshDashboard(page){
 if(page==='home'){void refreshHome();window.dispatchEvent(new Event('okx-home-opened'));}
 if(page==='stats')void refreshStats();
}
for(const name of ['okx-sync-database-changed','okx-history-imported'])window.addEventListener(name,()=>{const p=document.querySelector('[data-page]:not([hidden])')?.dataset.page;if(p==='stats')void refreshStats();if(p==='home')void refreshHome();});
by('home-refresh').onclick=()=>window.dispatchEvent(new Event('okx-home-refresh'));
function orderViews(title,rows,at,specs){
 const d=element('details');d.append(element('summary',title+' · '+rows.length+' 条'));
 for(const r of rows){
  const entry=element('article',undefined,'dash-item');
  entry.append(element('strong',r.name+' · '+r.side+' · '+r.type),
    list([['状态',r.state],['数量', quantityText(r.size,quantityUnit(r.instId??r.name?.split(' ')[0]+'-USDT-SWAP',specs?.[r.instId],at))],['委托价',r.price],['触发价',r.trigger],['止盈触发',r.tp],['止损触发',r.sl]]));d.append(entry);
 }
 return d;
}
window.addEventListener('okx-home-state',({detail:s})=>{
 by('home-refresh').disabled=!!s.busy||!s.connected;
 by('home-market-status').textContent=[s.note,s.syncNote,s.at?'账户读取 '+localTime(s.at):'',s.last?'交易同步 '+localTime(s.last):''].filter(Boolean).join(' · ');
 if(!s.at){
  by('home-account').replaceChildren(element('p','尚未取得账户数据。'));
  by('home-positions').textContent='—';by('home-orders').textContent='—';return;
 }
 by('home-account').replaceChildren(list([['USDT 权益',money(s.asset.eq)],['可用余额',money(s.asset.available)],['未实现盈亏',money(s.asset.upl)]]));
 by('home-positions').replaceChildren(...(s.positions.length?s.positions.map(p=>{
  const n=element('article',undefined,'dash-item');n.append(element('strong',p.name+' · '+p.side),
   list([['持仓数量',quantityText(p.size,quantityUnit(p.instId??p.name?.split(' ')[0]+'-USDT-SWAP',s.specById?.[p.instId],s.at))],['开仓均价',p.avg],['标记价格',p.mark],['杠杆',p.leverage&&p.leverage+'×'],['保证金模式',p.mode],
    ['未实现盈亏',money(p.upl)],['未实现收益率',percent(p.roi)],...(p.liq?[['强平价格',p.liq]]:[])]));return n;
 }):[element('p','当前无持仓')]));
 by('home-orders').replaceChildren(...(s.orders.length||s.algos.length?
  [orderViews('普通委托',s.orders,s.at,s.specById),orderViews('条件／止盈止损委托',s.algos,s.at,s.specById)]:[element('p','当前无委托')]));
});
