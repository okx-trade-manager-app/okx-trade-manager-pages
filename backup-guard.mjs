const records=(db,t)=>db.selectObjects('SELECT * FROM '+t);
const key=(row,fields)=>JSON.stringify(fields.map(f=>row[f]));
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const has=(db,t)=>db.selectObjects("SELECT name FROM sqlite_schema WHERE type='table'").some(r=>r.name===t);
function revisionMap(db,table,id){
 return new Map((has(db,table)?records(db,table):[]).map(r=>[String(r[id]),r]));
}
export function reviewSuperset(current,candidate){
 for(const [table,id] of [['phone_reviews','ref'],['phone_tag_changes','tag_id'],['phone_tag_categories','id']]){
  const next=revisionMap(candidate,table,id);
  for(const [key,r] of revisionMap(current,table,id)){
   const n=next.get(key);
   if(!n||n.updated_at_ms<r.updated_at_ms||(n.updated_at_ms===r.updated_at_ms&&!same(n,r)))return false;
  }
 }
 const newMeta=revisionMap(candidate,'phone_tag_meta','tag_id');
 for(const [id,row] of revisionMap(current,'phone_tag_meta','tag_id')){
  const next=newMeta.get(id),a=revisionMap(current,'phone_tag_changes','tag_id').get(id),b=revisionMap(candidate,'phone_tag_changes','tag_id').get(id);
  if(next&&(next.used_at_ms??0)>=(row.used_at_ms??0)&&next.category===row.category)continue;
  if(b&&(b.updated_at_ms>(a?.updated_at_ms??0))&&(b.deleted||(next&&(next.used_at_ms??0)>=(row.used_at_ms??0))))continue;
  return false;
 }
 const tagChanges=revisionMap(candidate,'phone_tag_changes','tag_id');
 const reviewChanges=revisionMap(candidate,'phone_reviews','ref');
 const priorTags=revisionMap(current,'phone_tag_changes','tag_id');
 const priorReviews=revisionMap(current,'phone_reviews','ref');
 const later=(n,p)=>n&&(n.updated_at_ms>(p?.updated_at_ms??0));
 for(const [table,ids] of [['trade_reviews',['cycle_id']],['tags',['tag_id']],['trade_cycle_tags',['cycle_id','tag_id']],['phone_strategy_tags',['ref','tag_id']]]){
  if(!has(current,table))continue;
  const lookup=new Map((has(candidate,table)?records(candidate,table):[]).map(r=>[key(r,ids),r]));
  for(const r of records(current,table)){
   const n=lookup.get(key(r,ids)),ref=String(r.ref??r.cycle_id);
   if(same(r,n))continue;
   if(table==='trade_reviews'&&n?.updated_at_ms>r.updated_at_ms)continue;
   if(table==='trade_reviews'&&reviewChanges.get(ref)?.deleted&&reviewChanges.get(ref).updated_at_ms>(r.updated_at_ms??0))continue;
   if(table==='tags'&&later(tagChanges.get(String(r.tag_id)),priorTags.get(String(r.tag_id))))continue;
   if(ids.length===2&&((tagChanges.get(String(r.tag_id))?.deleted&&later(tagChanges.get(String(r.tag_id)),priorTags.get(String(r.tag_id))))||later(reviewChanges.get(ref),priorReviews.get(ref))))continue;
   return false;
  }
 }
 return true;
}
export function backupSuperset(current, candidate){
 const required={
   orders:['ord_id'], fills:['inst_id','trade_id'], bills:['bill_id'], algo_orders:['algo_id'],
   algo_order_links:['algo_id','ord_id','inst_id'], historical_reconciliation_evidence:['evidence_id'],
   trade_cycles:['cycle_id'],trade_cycle_fills:['inst_id','trade_id'], funding_allocations:['bill_id','inst_id','cycle_id'],
   trade_reviews:['cycle_id'], tags:['tag_id'],trade_cycle_tags:['cycle_id','tag_id'],
   phone_sync_ledger:['kind','inst_id','origin_id'],sync_state:['resource','inst_id','query_scope']};
 const tables=db=>new Set(db.selectObjects("SELECT name FROM sqlite_schema WHERE type='table'").map(r=>r.name));
 const old=tables(current),next=tables(candidate);
 const settings=db=>new Map(records(db,'app_settings').map(r=>[r.key,r.value]));
 const x=settings(current),y=settings(candidate);
 if(!reviewSuperset(current,candidate))return false;
 for(const [k,v] of x){
  if(k==='phone_r5_last_sync'&&(JSON.parse(y.get(k)??'{}').at??0)<(JSON.parse(v).at??0))return false;
  if(['phone_r5_initial_windows','phone_r5_association'].includes(k)&&y.get(k)!==v)return false;
  if(k.startsWith('phone_funding_windows:')){
   const before=JSON.parse(v),after=JSON.parse(y.get(k)??'[]');
   if(before.some(([a,b])=>!after.some(([i,j])=>i<=a&&j>=b)))return false;
  }
 }
 if(x.has('okx_account_uid')&&x.get('okx_account_uid')!==y.get('okx_account_uid'))return false;
 for(const [table,fields] of Object.entries(required)){
  if(!old.has(table))continue;
  const from=records(current,table);
  if(!from.length)continue;
  if(!next.has(table))return false;
  const id=table==='historical_reconciliation_evidence'&&!Object.hasOwn(from[0],'evidence_id')?
    Object.keys(from[0]):fields;
  const lookup=new Map(records(candidate,table).map(r=>[key(r,id),r]));
  if(['trade_reviews','tags','trade_cycle_tags'].includes(table))continue;
  for(const r of from){
   const n=lookup.get(key(r,id));
   if(!n)return false;
   if(table==='trade_reviews'&&!same(r,n)&&!(n.updated_at_ms>r.updated_at_ms))return false;
   if(['tags','historical_reconciliation_evidence'].includes(table)&&!same(r,n))return false;
   if(['orders','algo_orders'].includes(table)){
     if(table==='orders'){
      const a=JSON.parse(r.raw_json??'{}'),b=JSON.parse(n.raw_json??'{}');
      if(a.lever&&(!b.lever||a.lever!==b.lever))return false;
     }
     if(n.inst_id!==r.inst_id||(n.updated_at_ms??0)<(r.updated_at_ms??0))return false;
     if((n.updated_at_ms??0)===(r.updated_at_ms??0)&&
       ['state','filled_size'].some(f=>r[f]!==null&&r[f]!==undefined&&n[f]!==r[f]))return false;
   }
   if(table==='trade_cycles'&&(n.inst_id!==r.inst_id||n.pos_side!==r.pos_side||
     (r.status==='zero-candidate'&&(n.status!==r.status||n.closed_at_ms!==r.closed_at_ms))||
     (n.source_fill_count??0)<(r.source_fill_count??0)))return false;
   if(table==='trade_cycle_fills'&&r.cycle_id!==n.cycle_id)return false;
   if(table==='funding_allocations'&&r.amount!==n.amount)return false;
   if(table==='sync_state'&&((Number(r.cursor)||0)>(Number(n.cursor)||0)||(r.last_success_at_ms??0)>(n.last_success_at_ms??0)||
    (r.coverage_start_ms!=null&&(n.coverage_start_ms==null||n.coverage_start_ms>r.coverage_start_ms))))return false;
   if(table==='fills'&&['filled_at_ms','price','size','pnl','fee','fee_ccy','side','pos_side'].some(f=>n[f]!==r[f]))return false;
   if(table==='bills'&&['inst_id','ts_ms','bill_type','bill_subtype','pnl','funding_fee','balance_change','fee','ccy'].some(f=>n[f]!==r[f]))return false;
  }
 }
 return true;
}
