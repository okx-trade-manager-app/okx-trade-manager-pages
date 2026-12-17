import {queryTradeHistory,queryTradeDetail} from './trade-history.mjs';
import {dateRange} from './trade-stats.mjs';
import {parseDecimal,addDecimals,decimalZero,decimalText} from './shared/decimal.mjs';

export const fields={entry:'开仓原因',exit:'平仓原因',plan:'交易计划',execution:'执行情况',good:'做得好的地方',problem:'存在的问题',improve:'改进方向'};
const table=(db,name)=>!!db.selectValue('SELECT 1 FROM sqlite_schema WHERE type=? AND name=?',['table',name]);
const ref=id=>typeof id==='string'&&(/^(?:[1-9]\d{0,18}|BTC-[AB])$/.test(id));
function init(db){
 db.exec(`CREATE TABLE IF NOT EXISTS phone_reviews (
   ref TEXT PRIMARY KEY, body TEXT NOT NULL CHECK(json_valid(body)), rating INTEGER CHECK(rating BETWEEN 1 AND 5),
   deleted INTEGER NOT NULL CHECK(deleted IN (0,1)), updated_at_ms INTEGER NOT NULL) STRICT;
 CREATE TABLE IF NOT EXISTS phone_strategy_tags (
   ref TEXT NOT NULL REFERENCES phone_reviews(ref), tag_id INTEGER NOT NULL REFERENCES tags,
   PRIMARY KEY(ref,tag_id)) STRICT;
 CREATE TABLE IF NOT EXISTS phone_tag_changes (
   tag_id INTEGER PRIMARY KEY, deleted INTEGER NOT NULL CHECK(deleted IN (0,1)), updated_at_ms INTEGER NOT NULL) STRICT;
 CREATE TABLE IF NOT EXISTS phone_tag_categories (
   id INTEGER PRIMARY KEY,name TEXT NOT NULL,deleted INTEGER NOT NULL CHECK(deleted IN (0,1)),updated_at_ms INTEGER NOT NULL) STRICT;
 CREATE TABLE IF NOT EXISTS phone_tag_meta (
   tag_id INTEGER PRIMARY KEY REFERENCES tags,category INTEGER REFERENCES phone_tag_categories(id),used_at_ms INTEGER NOT NULL DEFAULT 0) STRICT;`);
}
function categories(db){
 return table(db,'phone_tag_categories')?db.selectObjects('SELECT CAST(id AS TEXT) id,name FROM phone_tag_categories WHERE deleted=0 ORDER BY name,id'):[];
}
function tagRows(db){
 const extra=table(db,'phone_tag_meta');
 return db.selectObjects('SELECT CAST(t.tag_id AS TEXT) AS id,t.name,t.kind,'+
   (extra?'CAST(m.category AS TEXT) category,COALESCE(m.used_at_ms,0) used FROM tags t LEFT JOIN phone_tag_meta m ON t.tag_id=m.tag_id':
    'NULL category,0 used FROM tags t')+' ORDER BY used DESC,t.name COLLATE NOCASE,t.tag_id');
}
function reviews(db){
 const out=new Map();
 for(const r of db.selectObjects('SELECT CAST(cycle_id AS TEXT) AS ref,strategy,reason,lessons,notes FROM trade_reviews')){
   out.set(r.ref,{body:{entry:r.reason??'',improve:r.lessons??''},legacy:[r.strategy,r.notes].filter(Boolean),rating:null,hasReview:true,tags:[]});
 }
 if(table(db,'phone_reviews'))for(const r of db.selectObjects('SELECT * FROM phone_reviews')){
   const legacy=out.get(r.ref)?.legacy??[];
   if(r.deleted){out.delete(r.ref);continue;}
   out.set(r.ref,{body:JSON.parse(r.body),legacy,rating:r.rating,hasReview:true,tags:[]});
 }
 const links=db.selectObjects('SELECT CAST(cycle_id AS TEXT) AS ref, CAST(tag_id AS TEXT) AS id FROM trade_cycle_tags');
 if(table(db,'phone_strategy_tags'))links.push(...db.selectObjects('SELECT ref, CAST(tag_id AS TEXT) AS id FROM phone_strategy_tags'));
 for(const {ref,id} of links){
   if(!out.has(ref))out.set(ref,{body:{},legacy:[],rating:null,hasReview:false,tags:[]});
   out.get(ref).tags.push(id);
 }
 return out;
}
const empty=()=>({body:{},legacy:[],rating:null,hasReview:false,tags:[]});
export function reviewGet(db,id){
 if(!ref(id))throw Error('无效的复盘对象。');
 return {review:reviews(db).get(id)??empty(),tags:tagRows(db),categories:categories(db)};
}
function tally(rows){
 let sum=decimalZero,wins=0,priced=0;
 for(const r of rows){const x=parseDecimal(r.net);if(!x)continue;priced++;if(x.units>0n)wins++;sum=addDecimals(sum,x);}
 return {count:rows.length,winRate:priced?wins/priced:null,net:priced===rows.length&&priced?decimalText(sum):null};
}
export function reviewList(db,{instrument='',direction='',profit='',start='',end='',state='',rating='',tag='',search='',page=1,category='',kind='',period='',now=Date.now()}={}){
 const items=[];
 if(period==='week'||period==='month')[start,end]=dateRange(period,now);
 for(const view of ['ordinary','strategy'].filter(v=>!kind||v===kind)) {
  items.push(...queryTradeHistory(db,{view,instrument,direction,profit,start,end,allRecords:true}).records);
 }
 const index=reviews(db),tags=tagRows(db),groups=categories(db);
 const eligible=items.map(r=>{const v=index.get(r.cycleId)??empty();
  return {id:r.cycleId,inst:r.instId,side:r.posSide,opened:r.openedAt,closed:r.closedAt,label:r.label??null,
   net:r.label?r.netWithFunding:r.financials.net,ccy:r.financials.ccy,evaluation:v.body.evaluation,...v};
 }).sort((a,b)=>(b.closed??0)-(a.closed??0));
 const filtered=eligible.filter(r=>(!state||r.hasReview===(state==='done'))&&(!rating||r.rating===Number(rating))&&
   (!category||r.tags.some(id=>tags.some(t=>t.id===id&&(t.category??'uncategorized')===category)))&&(!tag||r.tags.includes(tag))&&(!search||[...Object.values(r.body),...r.legacy,...r.tags.map(id=>tags.find(t=>t.id===id)?.name??'')]
      .some(t=>t.toLocaleLowerCase().includes(String(search).trim().toLocaleLowerCase()))));
 const visible=filtered.filter(r=>state==='todo'||r.hasReview);
 const pages=Math.max(1,Math.ceil(visible.length/20)),current=Math.max(1,Math.min(Number(page)||1,pages));
 return {records:visible.slice((current-1)*20,current*20).map(({body,legacy,...r})=>r),pages,page:current,total:visible.length,
   reviewed:eligible.filter(r=>r.hasReview).length,count:eligible.length,tags,categories:groups,
   summary:tally(filtered.filter(r=>r.hasReview)),
   commonProblems:[...Map.groupBy(filtered.filter(r=>r.hasReview&&r.body.problem?.trim()),r=>r.body.problem.trim())]
    .map(([value,rows])=>({value,count:rows.length})).sort((a,b)=>b.count-a.count).filter(r=>r.count>1).slice(0,5),
   insights:filtered.filter(r=>r.hasReview).flatMap(r=>['summary','problem','improve','good'].flatMap(k=>r.body[k]?[{id:r.id,when:r.closed,kind:k,value:r.body[k]}]:[])).slice(0,12),
   byExecution:['good','normal','poor'].map(execution=>({execution,...tally(filtered.filter(r=>r.hasReview&&r.body.evaluation===execution))})),
   byTag:tags.map(t=>({...t,...tally(filtered.filter(r=>r.hasReview&&r.tags.includes(t.id)))})).filter(r=>r.count),
   byRating:[1,2,3,4,5].map(rating=>({rating,...tally(filtered.filter(r=>r.rating===rating))})).filter(r=>r.count)};
}
function stamp(db){
 const last=db.selectValue(`SELECT MAX(t) FROM (SELECT MAX(updated_at_ms) t FROM phone_reviews UNION ALL
  SELECT MAX(updated_at_ms) FROM phone_tag_changes UNION ALL SELECT MAX(updated_at_ms) FROM phone_tag_categories UNION ALL SELECT MAX(updated_at_ms) FROM trade_reviews)`)??0;
 return Math.max(Date.now(),last+1);
}
export const presetReviewKey='phone_review_presets_v1';
const presets=[
 ['执行表现',['按计划交易','及时止损','及时止盈','仓位合理','控制情绪']],
 ['交易问题',['冲动开仓','追涨杀跌','过度加仓','扛单','提前平仓','频繁交易']],
 ['交易策略',['趋势交易','突破交易','震荡交易','反转交易']],
 ['心理状态',['冷静','急躁','贪婪','恐惧','报复性交易']],
];
export function initReviewPresets(db){
 if(db.selectValue('SELECT value FROM app_settings WHERE key=?',[presetReviewKey]))return false;
 db.exec('BEGIN IMMEDIATE');
 try{
  init(db);
  const existing=new Map(categories(db).map(c=>[c.name,c.id]));
  const tags=new Set(tagRows(db).map(t=>t.name));
  const now=stamp(db);
  let nextCategory=db.selectValue('SELECT COALESCE(MAX(id),0)+1 FROM phone_tag_categories');
  let nextTag=db.selectValue('SELECT MAX(id)+1 FROM (SELECT 0 id UNION ALL SELECT tag_id FROM tags UNION ALL SELECT tag_id FROM phone_tag_changes)');
  for(const [name,labels] of presets){
   let category=existing.get(name);
   if(!category){
    category=nextCategory++;
    db.exec({sql:'INSERT INTO phone_tag_categories VALUES(?,?,0,?)',bind:[category,name,now]});
   }
   for(const label of labels)if(!tags.has(label)){
    const id=nextTag++;tags.add(label);
    db.exec({sql:"INSERT INTO tags(tag_id,name,kind) VALUES(?,?,'custom')",bind:[id,label]});
    db.exec({sql:'INSERT INTO phone_tag_meta(tag_id,category) VALUES(?,?)',bind:[id,category]});
    db.exec({sql:'INSERT INTO phone_tag_changes VALUES(?,0,?)',bind:[id,now]});
   }
  }
  db.exec({sql:'INSERT INTO app_settings(key,value) VALUES(?,?)',bind:[presetReviewKey,'1']});
  db.exec('COMMIT');return true;
 }catch(e){db.exec('ROLLBACK');throw e;}
}

export function changeReview(db,{action,id,body={},rating,tags=[],name,category}){
 db.exec('BEGIN IMMEDIATE');
 try{
  init(db);
  const now=stamp(db);
  if(['save','delete'].includes(action)){
   if(!ref(id)||!queryTradeDetail(db,id))throw Error('找不到该交易。');
   const strategy=id.startsWith('BTC-');
   const allowed=new Set(tagRows(db).map(t=>t.id)), selected=[...new Set(tags)];
   if(selected.some(t=>!allowed.has(t)))throw Error('标签已变化，请重新打开后再保存。');
   const prior=reviews(db).get(id);
   if(rating===undefined)rating=prior?.rating??null;
   const values={...(prior?.body??{}),...Object.fromEntries([...Object.keys(fields),'summary'].filter(k=>Object.hasOwn(body,k)).map(k=>[k,String(body[k]??'').trim().slice(0,4000)]))};
   if(Object.hasOwn(body,'evaluation'))values.evaluation=['good','normal','poor'].includes(body.evaluation)?body.evaluation:'';

   if(rating!==null&&(!Number.isInteger(rating)||rating<1||rating>5))throw Error('评分应为 1 到 5 星。');
   if(action==='save'&&!Object.values(values).some(Boolean)&&rating===null&&!selected.length&&!reviews(db).get(id)?.hasReview)
    throw Error('填一项备注、评分或标签即可保存。');
   const deleted=action==='delete';
   db.exec({sql:`INSERT INTO phone_reviews VALUES(?,?,?,?,?) ON CONFLICT(ref) DO UPDATE SET
     body=excluded.body,rating=excluded.rating,deleted=excluded.deleted,updated_at_ms=excluded.updated_at_ms`,
     bind:[id,JSON.stringify(deleted?{}:values),deleted?null:rating,Number(deleted),now]});
   const links=strategy?'phone_strategy_tags':'trade_cycle_tags',column=strategy?'ref':'cycle_id';
   db.exec({sql:`DELETE FROM ${links} WHERE ${column}=?`,bind:[id]});
   if(!deleted)for(const tag of selected){
    db.exec({sql:`INSERT INTO ${links} VALUES(?,?)`,bind:[id,tag]});
    db.exec({sql:'INSERT INTO phone_tag_meta(tag_id,used_at_ms) VALUES(?,?) ON CONFLICT(tag_id) DO UPDATE SET used_at_ms=excluded.used_at_ms',bind:[tag,now]});
   }
   if(!strategy){
    if(deleted)db.exec({sql:'DELETE FROM trade_reviews WHERE cycle_id=?',bind:[id]});
    else db.exec({sql:`INSERT INTO trade_reviews(cycle_id,reason,lessons,updated_at_ms) VALUES(?,?,?,?)
      ON CONFLICT(cycle_id) DO UPDATE SET reason=excluded.reason,lessons=excluded.lessons,updated_at_ms=excluded.updated_at_ms`,
      bind:[id,values.entry||null,values.improve||null,now]});
   }
  }else if(['category-add','category-edit','category-delete'].includes(action)){
   const list=categories(db);
   if(action!=='category-add'&&!list.some(x=>x.id===id))throw Error('找不到该分类。');
   if(action==='category-delete'){
    db.exec({sql:'UPDATE phone_tag_categories SET deleted=1,updated_at_ms=? WHERE id=?',bind:[now,id]});
    const moved=db.selectObjects('SELECT tag_id FROM phone_tag_meta WHERE category=?',[id]);
    db.exec({sql:'UPDATE phone_tag_meta SET category=NULL WHERE category=?',bind:[id]});
    for(const t of moved)db.exec({sql:'INSERT OR REPLACE INTO phone_tag_changes VALUES(?,0,?)',bind:[t.tag_id,now]});
   }else{
    name=String(name??'').trim();
    if(!name||name.length>36||list.some(c=>c.id!==id&&c.name.toLocaleLowerCase()===name.toLocaleLowerCase()))throw Error('请输入未使用的分类名称（最多 36 字）。');
    if(action==='category-add'){
     id=String(db.selectValue('SELECT COALESCE(MAX(id),0)+1 FROM phone_tag_categories'));
     db.exec({sql:'INSERT INTO phone_tag_categories VALUES(?,?,0,?)',bind:[id,name,now]});
    }else db.exec({sql:'UPDATE phone_tag_categories SET name=?,updated_at_ms=? WHERE id=?',bind:[name,now,id]});
   }
  }else if(['tag-add','tag-edit','tag-delete'].includes(action)){
   const known=tagRows(db);
   if(action!=='tag-add'&&!known.some(t=>t.id===id))throw Error('找不到该标签。');
   if(action==='tag-delete'){
    for(const table of ['trade_cycle_tags','phone_strategy_tags','phone_tag_meta','tags'])db.exec({sql:'DELETE FROM '+table+' WHERE tag_id=?',bind:[id]});
   }else{
    name=String(name??'').trim();
    if(!name||name.length>36||known.some(t=>t.id!==id&&t.name.toLocaleLowerCase()===name.toLocaleLowerCase()))throw Error('请输入未使用的标签名称（最多 36 字）。');
    if(action==='tag-add'){
     id=String(db.selectValue('SELECT MAX(id)+1 FROM (SELECT 0 id UNION ALL SELECT tag_id FROM tags UNION ALL SELECT tag_id FROM phone_tag_changes)'));
     db.exec({sql:"INSERT INTO tags(tag_id,name,kind) VALUES(?,?,'custom')",bind:[id,name]});
    }else db.exec({sql:'UPDATE tags SET name=? WHERE tag_id=?',bind:[name,id]});
   }
   if(action!=='tag-delete'&&category!==undefined){
    if(category&&!categories(db).some(c=>c.id===category))throw Error('找不到该标签分类。');
    db.exec({sql:'INSERT INTO phone_tag_meta(tag_id,category) VALUES(?,?) ON CONFLICT(tag_id) DO UPDATE SET category=excluded.category',bind:[id,category||null]});
   }
   db.exec({sql:'INSERT OR REPLACE INTO phone_tag_changes VALUES(?,?,?)',bind:[id,Number(action==='tag-delete'),now]});
  }else throw Error('未知的复盘操作。');
  db.exec('COMMIT');return action==='tag-add'||action==='category-add'?id:true;
 }catch(e){db.exec('ROLLBACK');throw e;}
}

export const reviewCount=db=>[...reviews(db).values()].filter(r=>r.hasReview).length;
