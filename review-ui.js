import {requestDatabase} from './db-client.js';
import {fields} from './reviews.mjs';
import {duration,localTime,shortMoney,element,directionName,instrumentName} from './trade-display.js';
import {initialUI,saveUI} from './ui-state.js';
import {openTradeDetail} from './trade-detail.js';

const page=document.querySelector('[data-page="review"]');
const form=page.querySelector('form'),results=page.querySelector('#review-results'),message=page.querySelector('#review-status');
const tagPanel=page.querySelector('#review-tags'),tagFilter=form.elements.tag;
let filePage=Number(initialUI.reviewPage)||1,version=0,writes=0,dirtyEditors=new Set();
export const reviewBusy=()=>writes>0||dirtyEditors.size>0;
export function clearReviewDrafts(){dirtyEditors.clear();}
const button=(text,act)=>{const b=element('button',text,'trade-control');b.type='button';b.onclick=act;return b;};
const options=(select,rows)=>select.replaceChildren(...rows.map(([value,label])=>{const o=element('option',label);o.value=value;return o;}));
for(const [k,v] of Object.entries(initialUI.reviewFilters??{}))if(form.elements[k]&&k!=='tag')form.elements[k].value=v;
let tag=initialUI.reviewFilters?.tag??'';
function safeMutation(mutation){
 if(document.documentElement.dataset.appUpdating)return Promise.reject(Error('应用正在更新，请稍后保存。'));
 writes++;return requestDatabase('review-change',{mutation}).finally(()=>writes--);
}
function changed(){
 window.dispatchEvent(new Event('okx-reviews-changed'));
}
export function reviewEditor(id){
 const panel=element('details',undefined,'trade-detail-section review-editor');
 panel.dataset.anchor='review-editor';
 const summary=element('summary','交易复盘 · 新增或编辑');
 const area=element('div');
 panel.append(summary,area);
 let loaded=false;
 const load=async()=>{
  try{
   const data=await requestDatabase('review-get',{cycleId:id});
   if(!data)throw Error('没有可用的交易库。');
   loaded=true;
   const editor=element('form',undefined,'review-fields');
   const status=element('p');status.setAttribute('role','status');
   for(const text of data.review.legacy)editor.append(element('p','原有复盘：'+text,'review-legacy'));
   for(const [key,label] of Object.entries(fields)){
    const wrap=element('label',label), input=element('textarea');
    input.name=key;input.rows=2;input.maxLength=4000;input.value=data.review.body[key]??'';wrap.append(input);editor.append(wrap);
   }
   const label=element('label','综合评价（可选）'),rating=element('select');
   options(rating,[['','不评分'],...[1,2,3,4,5].map(k=>[String(k),k+' 星'])]);rating.value=data.review.rating??'';label.append(rating);editor.append(label);
   const tags=element('fieldset');tags.append(element('legend','标签'));
   if(!data.tags.length)tags.append(element('p','可在复盘页管理自定义标签。'));
   for(const t of data.tags){const l=element('label'),i=element('input');i.type='checkbox';i.name='tag';i.value=t.id;i.checked=data.review.tags.includes(t.id);l.append(i,document.createTextNode(t.name));tags.append(l);}
   editor.append(tags);
   const save=element('button','保存复盘','trade-control');save.type='submit';
   const remove=button('删除复盘',async()=>{
    if(!confirm('删除这笔复盘及其标签关联？交易记录不受影响。'))return;
    try{save.disabled=remove.disabled=true;await safeMutation({action:'delete',id});dirtyEditors.delete(panel);await load();changed();area.querySelector('[role=status]').textContent='已删除复盘。';}
    catch(e){status.textContent=e.message;}finally{save.disabled=remove.disabled=false;}
   });
   remove.hidden=!data.review.hasReview&&!data.review.tags.length;
   const controls=element('div',undefined,'review-controls');controls.append(save,remove);editor.append(controls,status);
   editor.oninput=()=>dirtyEditors.add(panel);
   editor.onsubmit=async event=>{
    event.preventDefault();
    try{
     save.disabled=remove.disabled=true;
     const values=new FormData(editor);
     await safeMutation({action:'save',id,body:Object.fromEntries(Object.keys(fields).map(k=>[k,values.get(k)])),rating:rating.value?Number(rating.value):null,tags:values.getAll('tag')});
     dirtyEditors.delete(panel);status.textContent='复盘已保存到本机。';remove.hidden=false;changed();
    }catch(e){status.textContent=e.message;}finally{save.disabled=remove.disabled=false;}
   };
   area.replaceChildren(editor);
  }catch(e){loaded=false;area.replaceChildren(element('p',e.message),button('重试读取',load));}
 };
 panel.addEventListener('toggle',()=>{if(panel.open&&!loaded){loaded=true;void load();}});
 return panel;
}
function renderTags(tags){
 const list=tagPanel.querySelector('#review-tag-list');
 list.replaceChildren(...tags.map(t=>{
  const row=element('div',undefined,'review-tag-row'), input=element('input');
  input.value=t.name;input.maxLength=36;input.setAttribute('aria-label','标签名称：'+t.name);
  row.append(input,button('保存名称',()=>tagAction({action:'tag-edit',id:t.id,name:input.value})),
   button('删除',()=>{if(confirm('删除「'+t.name+'」及其交易关联？复盘正文仍保留。'))void tagAction({action:'tag-delete',id:t.id});}));
  return row;
 }));
}
async function tagAction(mutation){
 try{await safeMutation(mutation);message.textContent='标签已更新。';changed();}
 catch(e){message.textContent=e.message;}
}
page.querySelector('#review-tag-add').onsubmit=async e=>{
 e.preventDefault();const input=e.currentTarget.elements.name;
 await tagAction({action:'tag-add',name:input.value});
 if(message.textContent==='标签已更新。')input.value='';
};
const percent=x=>x===null?'—':(100*x).toFixed(1)+'%';
export async function loadReviews(){
 if(page.hidden)return;
 const latest=++version, filters={...Object.fromEntries(new FormData(form)),tag,page:filePage};
 if(filters.start&&filters.end&&filters.start>filters.end){results.textContent='开始日期不能晚于结束日期。';return;}
 results.setAttribute('aria-busy','true');
 try {
  const data=await requestDatabase('review-list',{filters});
  if(latest!==version)return;
  if(!data){results.textContent='请在设置中导入历史数据库。';return;}
  options(tagFilter,[['','全部标签'],...data.tags.map(t=>[t.id,t.name])]);
  if(tag&&!data.tags.some(t=>t.id===tag)){tag='';filePage=1;saveUI('reviewPage',1);saveUI('reviewFilters',{...filters,tag:''});void loadReviews();return;}
  tagFilter.value=tag;renderTags(data.tags);filePage=data.page;
  const overview=element('section',undefined,'card dash-card');
  overview.append(element('h2','复盘进度'),element('p',data.reviewed+' / '+data.count+' 笔 · 完成率 '+percent(data.count?data.reviewed/data.count:null)),
    element('p','按当前品种、方向及日期计算进度；标签可重叠，分组金额不可相加。','trade-detail-hint'));
  const breakdown=element('details');breakdown.append(element('summary','标签及评分表现'));
  const fmt=(label,t)=>element('p',label+' · '+t.count+' 笔 · 胜率 '+percent(t.winRate)+' · 净额 '+(t.net===null?'—':shortMoney(t.net,'USDT')));
  breakdown.append(...data.byTag.map(t=>fmt(t.name,t)),...data.byRating.map(t=>fmt(t.rating+' 星',t)));
  if(!data.byRating.length&&!data.byTag.length)breakdown.append(element('p','还没有符合筛选条件的标签或评分。'));
  overview.append(breakdown);
  const cards=data.records.map(t=>{
   const card=element('article',undefined,'card review-card');
   const open=button((t.label?t.label+' · ':'')+instrumentName(t.inst)+' '+directionName(t.side)+' · '+(t.hasReview?'已复盘':'待复盘'),()=>openTradeDetail(t.id,open,{review:true}));
   card.append(open,element('strong',shortMoney(t.net,t.ccy)),element('p',localTime(t.closed,'minute')+' · '+duration(t.opened,t.closed)+' · '+(t.rating?t.rating+' 星':'未评分')));
   const names=t.tags.map(id=>data.tags.find(t=>t.id===id)?.name).filter(Boolean);
   if(names.length)card.append(element('p',names.join(' · '),'trade-detail-hint'));
   return card;
  });
  const paging=element('div',undefined,'review-controls');
  const move=n=>{filePage=n;saveUI('reviewPage',n);void loadReviews();};
  const back=button('上一页',()=>move(data.page-1)),next=button('下一页',()=>move(data.page+1));
  back.disabled=data.page<=1;next.disabled=data.page>=data.pages;
  paging.append(back,element('span',data.page+' / '+data.pages),next);
  results.replaceChildren(overview,...(cards.length?cards:[element('p','没有符合条件的交易。')]),paging);
 }catch(e){if(latest===version)results.textContent=e.message;}
 finally{if(latest===version)results.removeAttribute('aria-busy');}
}
form.onsubmit=e=>{e.preventDefault();refresh();};
form.onchange=()=>refresh();
function refresh(){tag=tagFilter.value;filePage=1;saveUI('reviewPage',1);saveUI('reviewFilters',Object.fromEntries(new FormData(form)));void loadReviews();}
for(const name of ['okx-reviews-changed','okx-sync-database-changed','okx-history-imported'])window.addEventListener(name,()=>void loadReviews());
