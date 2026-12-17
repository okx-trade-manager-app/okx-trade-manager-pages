const records=(db,t)=>db.selectObjects('SELECT * FROM '+t);
const key=(row,fields)=>JSON.stringify(fields.map(f=>row[f]));
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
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
 if(x.has('okx_account_uid')&&x.get('okx_account_uid')!==y.get('okx_account_uid'))return false;
 for(const [table,fields] of Object.entries(required)){
  if(!old.has(table))continue;
  const from=records(current,table);
  if(!from.length)continue;
  if(!next.has(table))return false;
  const id=table==='historical_reconciliation_evidence'&&!Object.hasOwn(from[0],'evidence_id')?
    Object.keys(from[0]):fields;
  const lookup=new Map(records(candidate,table).map(r=>[key(r,id),r]));
  for(const r of from){
   const n=lookup.get(key(r,id));
   if(!n)return false;
   if(table==='trade_reviews'&&!same(r,n)&&!(n.updated_at_ms>r.updated_at_ms))return false;
   if(['tags','historical_reconciliation_evidence'].includes(table)&&!same(r,n))return false;
   if(['orders','algo_orders'].includes(table)){
     if(n.inst_id!==r.inst_id||(n.updated_at_ms??0)<(r.updated_at_ms??0))return false;
     if((n.updated_at_ms??0)===(r.updated_at_ms??0)&&
       ['state','filled_size'].some(f=>r[f]!==null&&r[f]!==undefined&&n[f]!==r[f]))return false;
   }
   if(table==='trade_cycles'&&(n.inst_id!==r.inst_id||n.pos_side!==r.pos_side||
     (r.status==='zero-candidate'&&(n.status!==r.status||n.closed_at_ms!==r.closed_at_ms))||
     (n.source_fill_count??0)<(r.source_fill_count??0)))return false;
   if(table==='trade_cycle_fills'&&r.cycle_id!==n.cycle_id)return false;
   if(table==='funding_allocations'&&r.amount!==n.amount)return false;
   if(table==='sync_state'&&((Number(r.cursor)||0)>(Number(n.cursor)||0)||(r.last_success_at_ms??0)>(n.last_success_at_ms??0)))return false;
   if(table==='fills'&&['filled_at_ms','price','size','pnl','fee','fee_ccy','side','pos_side'].some(f=>n[f]!==r[f]))return false;
   if(table==='bills'&&['inst_id','ts_ms','bill_type','bill_subtype','pnl','funding_fee','balance_change','fee','ccy'].some(f=>n[f]!==r[f]))return false;
  }
 }
 return true;
}
