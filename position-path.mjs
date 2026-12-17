import { addDecimals, decimalText, decimalZero, parseDecimal } from './shared/decimal.mjs';

function max(a,b) { return addDecimals(a,b,-1n).units >= 0n ? a : b; }
function delta(row, side) {
  const quantity=parseDecimal(row.size);
  if (!quantity || quantity.units<=0n || row.pos_side!==side || !['buy','sell'].includes(row.side)) return null;
  return { ...quantity, units: ((side==='long')===(row.side==='buy') ? 1n : -1n)*quantity.units };
}

// Only a closed, verified ordinary cycle gives a known zero starting inventory.
export function positionPath(detail) {
  const { fills, posSide, issues, status, groups }=detail;
  if (detail.isStrategy || status!=='zero-candidate' || !(detail.verification?.verified || issues.includes('historical-position-verified')) ||
      !['long','short'].includes(posSide) || !fills.length ||
      fills.some(row=>!row.time || !delta(row,posSide))) return null;
  let inventory=decimalZero, peak=decimalZero, peakKnown=true;
  const points=[], moves=new Map();
  const buckets=Map.groupBy(fills,r=>Math.floor(r.time.ms/1000)*1000);
  for (const [second,rows] of [...buckets].sort(([a],[b])=>a-b)) {
    const exact=rows.length===1 || (rows.every(r=>r.time.precision==='millisecond') &&
      new Set(rows.map(r=>r.time.ms)).size===rows.length &&
      !groups?.some(g=>g.fillIds.some(id=>rows.some(r=>r.trade_id===id))));
    const events=exact?[...rows].sort((a,b)=>a.time.ms-b.time.ms).map(r=>[r]):[rows];
    for (const event of events) {
      // A range reported in R4 must agree with the inventory independently computed from fills.
      const before=inventory;
      const changes=event.map(r=>delta(r,posSide));
      for (const change of changes) inventory=addDecimals(inventory,change);
      if (inventory.units<0n) return null;
      if (event.length>1) {
        const proof=groups?.find(g=>g.fillIds.length===event.length && event.every(r=>g.fillIds.includes(r.trade_id)));
        const a=parseDecimal(String(proof?.before)), b=parseDecimal(String(proof?.after));
        const sameDirection=changes.every(c=>c.units>0n)||changes.every(c=>c.units<0n);
        if (!(sameDirection&&event.every(r=>r.synced))&&
            (!proof?.entireGroupVerified || !a || !b || addDecimals(a,before,-1n).units ||
            addDecimals(b,inventory,-1n).units)) return null;
        if (changes.some(x=>x.units>0n) && changes.some(x=>x.units<0n)) peakKnown=false;
      }
      if (inventory.units===0n && points.length && event!==events.at(-1)) return null;
      peak=max(peak,inventory);
      const tag=event.length>1?'同秒整组':event[0].liquidation?'强平':before.units===0n?'开仓':
        inventory.units===0n?'平仓':changes[0].units>0n?'加仓':'减仓';
      const point={time:exact?event[0].time.ms:second, before:decimalText(before), after:decimalText(inventory), tag, grouped:!exact};
      points.push(point);
      if (event.length===1) moves.set(event[0].trade_id,point);
    }
  }
  if (inventory.units!==0n || points.length<2 || points.slice(0,-1).some(p=>parseDecimal(p.after).units===0n)) return null;
  const averages=[true,false].map(entry=>{
    const rows=fills.filter(r=>(delta(r,posSide).units>0n)===entry);
    if (rows.some(r=>!parseDecimal(r.price) || parseDecimal(r.price).units<=0n)) return null;
    const q=rows.reduce((a,r)=>a+Number(r.size),0);
    const amount=rows.reduce((a,r)=>a+Number(r.size)*Number(r.price),0);
    if (!q || !Number.isFinite(amount/q)) return null;
    const precision=Math.min(12,Math.max(...rows.map(r=>parseDecimal(r.price).scale)));
    return (amount/q).toFixed(precision);
  });
  return { points, peak: peakKnown?decimalText(peak):null, moves, averages };
}
