import {decimalText,parseDecimal} from './shared/decimal.mjs';
// OKX Global public instruments, verified 2026-12-17 UTC. Do not
// extrapolate this snapshot backwards to historical fills.
const checked=Date.UTC(2026,11,16,16);
const publicSpecs={
 'BTC-USDT-SWAP':{value:'0.01',ccy:'BTC',multiplier:'1'},
 'ETH-USDT-SWAP':{value:'0.1',ccy:'ETH',multiplier:'1'},
};
export function quantityUnit(inst,spec,at){
 if(!Number.isFinite(at)||!Object.hasOwn(publicSpecs,inst))return {unit:'张'};
 const row=spec?.at===at ? spec : at>=checked ? publicSpecs[inst] : null;
 const value=parseDecimal(row?.value),multiplier=parseDecimal(row?.multiplier);
 if(row?.ccy!==publicSpecs[inst].ccy||!(value?.units>0n)||!(multiplier?.units>0n))return {unit:'张'};
 return {unit:row.ccy,factor:{units:value.units*multiplier.units,scale:value.scale+multiplier.scale}};
}
export function quantityNumber(input,unit){
 const q=parseDecimal(String(input??''));
 if(!q)return null;
 const result=unit?.factor?{units:q.units*unit.factor.units,scale:q.scale+unit.factor.scale}:q;
 return decimalText(result).replace(/(\.\d*?[1-9])0+$|\.0+$/,'$1');
}
export function quantityText(input,unit){const n=quantityNumber(input,unit);return n===null?'—':n+' '+(unit?.unit??'张');}
