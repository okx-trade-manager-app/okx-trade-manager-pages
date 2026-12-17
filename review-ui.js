import {requestDatabase} from './db-client.js';
import {fields} from './reviews.mjs';
import {duration,localTime,shortMoney,element,directionName,instrumentName} from './trade-display.js';
import {initialUI,saveUI} from './ui-state.js';
import {openTradeDetail} from './trade-detail.js';

const page=document.querySelector('[data-page="review"]');
const form=page.querySelector('#review-filters'),results=page.querySelector('#review-results'),message=page.querySelector('#review-status');
const tagPanel=page.querySelector('#review-tags'),tagFilter=form.elements.tag;
let filePage=Number(initialUI.reviewPage)||1,version=0,writes=0,dirtyEditors=new Set();
export const reviewBusy=()=>writes>0||dirtyEditors.size>0;
export function clearReviewDrafts(){dirtyEditors.clear();}
const button=(text,act)=>{const b=element('button',text,'trade-control');b.type='button';b.onclick=act;return b;};
const options=(select,rows)=>select.replaceChildren(...rows.map(([value,label])=>{const o=element('option',label);o.value=value;return o;}));
for(const [k,v] of Object.entries(initialUI.reviewFilters??{}))if(form.elements[k]&&k!=='tag')form.elements[k].value=v;
let tag=initialUI.reviewFilters?.tag??'',category=initialUI.reviewFilters?.category??'';
for(const n of ['start','end'])form.elements[n].disabled=Boolean(form.elements.period.value);
const filterShell=page.querySelector('#review-filter-shell');
filterShell.open=initialUI.reviewFilterOpen===true;
filterShell.ontoggle=()=>saveUI('reviewFilterOpen',filterShell.open);
const cats=(list,first='未分类')=>[['',first],...list.map(c=>[c.id,c.name])];
const categoryPick=(list,value='',label='分类')=>{const s=element('select');s.setAttribute('aria-label',label);options(s,cats(list));s.value=value??'';return s;};
const evaluation={good:'良好',normal:'正常',poor:'较差'};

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
   const quick=element('fieldset',undefined,'review-quick');quick.append(element('legend','执行评价（可选）'));
   const grade=element('input');grade.type='hidden';grade.name='evaluation';grade.value=data.review.body.evaluation??'';
   const grades=element('div',undefined,'review-chips');
   const toggle=(b,on)=>b.setAttribute('aria-pressed',String(on));
   for(const [value,label] of Object.entries(evaluation)){
    const b=button(label,()=>{
     grade.value=grade.value===value?'':value;
     for(const n of grades.children)toggle(n,n.dataset.value===grade.value);
     dirtyEditors.add(panel);
    });b.dataset.value=value;toggle(b,grade.value===value);grades.append(b);
   }
   quick.append(grades,grade);editor.append(quick);
   const memo=element('label','经验与改进（选填）'),summaryText=element('textarea');
   summaryText.name='summary';summaryText.value=data.review.body.summary??'';summaryText.rows=2;summaryText.maxLength=4000;memo.append(summaryText);
   const details=element('details',undefined,'review-long');
   details.dataset.anchor='review-expanded';
   details.open=initialUI.detail?.id===id&&initialUI.detail?.expanded?.includes('review-expanded')===true;
   details.append(element('summary','详细复盘（可选）'));
   if(data.review.rating)details.append(element('p','原评分：'+data.review.rating+' 星（保留）'));
   for(const text of data.review.legacy)details.append(element('p','原有复盘：'+text,'review-legacy'));

   for(const [key,label] of Object.entries(fields)){
    const wrap=element('label',label), input=element('textarea');
    input.name=key;input.rows=2;input.maxLength=4000;input.value=data.review.body[key]??'';wrap.append(input);details.append(wrap);
   }
   const tags=element('fieldset',undefined,'review-quick');tags.append(element('legend','标签'));
   const names=new Map(data.categories.map(c=>[c.id,c.name]));
   const groups=new Map(),selectedTags=new Set(data.review.tags);
   const chip=(t)=>{const b=button(t.name,()=>{
     if(selectedTags.has(t.id))selectedTags.delete(t.id);else selectedTags.add(t.id);
     for(const n of tags.querySelectorAll('button[data-tag]'))toggle(n,selectedTags.has(n.dataset.tag));
     dirtyEditors.add(panel);
   });b.dataset.tag=t.id;toggle(b,selectedTags.has(t.id));return b;};
   const addTag=(t,checked=false)=>{
    if(checked)selectedTags.add(t.id);
    const name=names.get(t.category)??'未分类';
    if(!groups.has(name)){
     const group=element('div',undefined,'review-chips');group.setAttribute('role','group');group.setAttribute('aria-label',name);
     tags.append(element('p',name,'review-tag-heading'),group);groups.set(name,group);
    }
    groups.get(name).append(chip(t));
   };
   const recent=data.tags.filter(t=>t.used>0).slice(0,6);
   if(recent.length){const group=element('div',undefined,'review-chips');group.setAttribute('role','group');group.setAttribute('aria-label','最近使用');
    tags.append(element('p','最近使用','review-tag-heading'),group);for(const t of recent)group.append(chip(t));}
   for(const t of data.tags)addTag(t);
   const add=element('details',undefined,'review-quick-tag');add.append(element('summary','新建标签'));
   const input=element('input');input.maxLength=36;input.placeholder='标签名称';input.setAttribute('aria-label','快速新增标签名称');
   input.onkeydown=e=>{if(e.key==='Enter')e.preventDefault();};
   const cat=categoryPick(data.categories);
   const addButton=button('新增并选中',async()=>{
    try{addButton.disabled=true;const name=input.value.trim();const id=await safeMutation({action:'tag-add',name,category:cat.value});
     addTag({id,name,category:cat.value},true);dirtyEditors.add(panel);input.value='';add.open=false;changed();
    }catch(e){status.textContent=e.message;}finally{addButton.disabled=false;}
   });
   const controlsRow=element('div',undefined,'review-tag-entry');
   const nameLabel=element('label','标签名称');nameLabel.append(input);
   const categoryLabel=element('label','分类');categoryLabel.append(cat);
   controlsRow.append(nameLabel,categoryLabel,addButton);
   add.append(controlsRow);
   editor.append(tags,add,memo,details);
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
     await safeMutation({action:'save',id,body:Object.fromEntries([...Object.keys(fields),'summary','evaluation'].map(k=>[k,values.get(k)])),tags:[...selectedTags]});
     dirtyEditors.delete(panel);status.textContent='复盘已保存到本机。';remove.hidden=false;changed();
    }catch(e){status.textContent=e.message;}finally{save.disabled=remove.disabled=false;}
   };
   area.replaceChildren(editor);
  }catch(e){loaded=false;area.replaceChildren(element('p',e.message),button('重试读取',load));}
 };
 panel.addEventListener('toggle',()=>{if(panel.open&&!loaded){loaded=true;void load();}});
 return panel;
}
function renderTags(tags,groups){
 const categoryList=tagPanel.querySelector('#review-category-list');
 categoryList.replaceChildren(...groups.map(c=>{
  const row=element('div',undefined,'review-tag-row'),input=element('input');input.value=c.name;input.maxLength=36;
  input.setAttribute('aria-label','分类名称：'+c.name);
  row.append(input,button('保存分类',()=>tagAction({action:'category-edit',id:c.id,name:input.value})),
   button('删除分类',()=>{if(confirm('删除此分类？标签会移到未分类，交易关联保留。'))void tagAction({action:'category-delete',id:c.id});}));
  return row;
 }));
 options(tagPanel.querySelector('#review-tag-add [name=category]'),cats(groups));
 const list=tagPanel.querySelector('#review-tag-list');
 list.replaceChildren(...tags.map(t=>{
  const row=element('div',undefined,'review-tag-row'), input=element('input');
  input.value=t.name;input.maxLength=36;input.setAttribute('aria-label','标签名称：'+t.name);
  const cat=categoryPick(groups,t.category,'标签分类：'+t.name);
  row.append(input,cat,button('保存标签',()=>tagAction({action:'tag-edit',id:t.id,name:input.value,category:cat.value})),
   button('删除',()=>{if(confirm('删除「'+t.name+'」及其交易关联？复盘正文仍保留。'))void tagAction({action:'tag-delete',id:t.id});}));
  return row;
 }));
}
async function tagAction(mutation){
 try{await safeMutation(mutation);message.textContent='已保存。';changed();}
 catch(e){message.textContent=e.message;}
}
page.querySelector('#review-tag-add').onsubmit=async e=>{
 e.preventDefault();const input=e.currentTarget.elements.name,c=e.currentTarget.elements.category.value;
 await tagAction({action:'tag-add',name:input.value,category:c});
 if(message.textContent==='已保存。')input.value='';
};
page.querySelector('#review-category-add').onsubmit=async e=>{
 e.preventDefault();const input=e.currentTarget.elements.name;
 await tagAction({action:'category-add',name:input.value});if(message.textContent==='已保存。')input.value='';
};
const percent=x=>x===null?'—':(100*x).toFixed(1)+'%';
export async function loadReviews(){
 if(page.hidden)return;
 const latest=++version, filters={...Object.fromEntries(new FormData(form)),tag,category,page:filePage};
 if(!filters.period&&filters.start&&filters.end&&filters.start>filters.end){results.textContent='开始日期不能晚于结束日期。';return;}
 results.setAttribute('aria-busy','true');
 try {
  const data=await requestDatabase('review-list',{filters});
  if(latest!==version)return;
  if(!data){results.textContent='请在设置中导入历史数据库。';return;}
  options(form.elements.category,[['','全部分类'],['uncategorized','未分类'],...data.categories.map(c=>[c.id,c.name])]);
  if(category&&!Array.from(form.elements.category.options).some(o=>o.value===category)){
   category='';saveUI('reviewFilters',{...filters,category:''});void loadReviews();return;
  }
  form.elements.category.value=category;
  options(tagFilter,[['','全部标签'],...data.tags.filter(t=>!category||(t.category??'uncategorized')===category).map(t=>[t.id,t.name])]);
  if(tag&&!data.tags.some(t=>t.id===tag&&(!category||(t.category??'uncategorized')===category))){tag='';filePage=1;saveUI('reviewPage',1);saveUI('reviewFilters',{...filters,tag:''});void loadReviews();return;}
  tagFilter.value=tag;renderTags(data.tags,data.categories);filePage=data.page;
  const overview=element('section',undefined,'card dash-card');
  overview.append(element('h2','复盘进度'),element('p',data.reviewed+' / '+data.count+' 笔 · 完成率 '+percent(data.count?data.reviewed/data.count:null)),
    element('p','按当前品种、方向及日期计算进度；标签可重叠，分组金额不可相加。','trade-detail-hint'));
  const breakdown=element('section');breakdown.append(element('h3','标签及执行评价'));
  const fmt=(label,t)=>element('p',label+' · '+t.count+' 笔 · 胜率 '+percent(t.winRate)+' · 净额 '+(t.net===null?'—':shortMoney(t.net,'USDT')));
  breakdown.append(...data.byTag.map(t=>fmt(t.name,t)),...data.byExecution.map(t=>fmt(evaluation[t.execution],t)));
  if(!data.byExecution.some(t=>t.count)&&!data.byTag.length)breakdown.append(element('p','还没有符合条件的标签或执行评价。'));
  overview.append(element('p','已复盘净额：'+(data.summary.net===null?'—':shortMoney(data.summary.net,'USDT'))),breakdown);
  const insights=element('section',undefined,'card dash-card');
  insights.append(element('h2','交易问题、经验与改进'));
  for(const problem of data.commonProblems)insights.append(element('p','重复记录 '+problem.count+' 次：'+problem.value,'review-legacy'));
  if(!data.insights.length)insights.append(element('p','这段时间没有已填写的记录。'));
  for(const i of data.insights){
   const row=element('details');row.append(element('summary',({summary:'经验与改进',problem:'交易问题',improve:'改进方向',good:'优点'})[i.kind]+' · '+localTime(i.when,'minute')),element('p',i.value,'review-legacy'));insights.append(row);
  }
  const cards=data.records.map(t=>{
   const card=element('article',undefined,'card review-card');
   const open=button((t.label?t.label+' · ':'')+instrumentName(t.inst)+' '+directionName(t.side)+' · '+(t.hasReview?'已复盘':'待复盘'),()=>openTradeDetail(t.id,open,{review:true}));
   card.append(open,element('strong',shortMoney(t.net,t.ccy)),element('p',localTime(t.closed,'minute')+' · '+duration(t.opened,t.closed)+' · '+(evaluation[t.evaluation]??(t.rating?t.rating+' 星（旧）':'未评价'))));
   const names=t.tags.map(id=>data.tags.find(t=>t.id===id)?.name).filter(Boolean);
   if(names.length)card.append(element('p',names.join(' · '),'trade-detail-hint'));
   return card;
  });
  const paging=element('div',undefined,'review-controls');
  const move=n=>{filePage=n;saveUI('reviewPage',n);void loadReviews();};
  const back=button('上一页',()=>move(data.page-1)),next=button('下一页',()=>move(data.page+1));
  back.disabled=data.page<=1;next.disabled=data.page>=data.pages;
  paging.append(back,element('span',data.page+' / '+data.pages),next);
  results.replaceChildren(overview,insights,element('h2','已复盘交易'),...(cards.length?cards:[element('p','没有符合条件的已复盘交易。')]),paging);
 }catch(e){if(latest===version)results.textContent=e.message;}
 finally{if(latest===version)results.removeAttribute('aria-busy');}
}
form.onsubmit=e=>{e.preventDefault();refresh();};
form.onchange=()=>refresh();
function refresh(){
 const next=form.elements.category.value;if(next!==category)tagFilter.value='';
 category=next;tag=tagFilter.value;
 for(const n of ['start','end'])form.elements[n].disabled=Boolean(form.elements.period.value);
 filePage=1;saveUI('reviewPage',1);saveUI('reviewFilters',Object.fromEntries(new FormData(form)));void loadReviews();}
for(const name of ['okx-reviews-changed','okx-sync-database-changed','okx-history-imported'])window.addEventListener(name,()=>void loadReviews());
