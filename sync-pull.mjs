import { instruments,algoKinds,algoStates } from './okx-read.mjs';
const DAY=86400000;
const policy={ordersPending:{id:'ordId',date:['uTime','cTime']},orders:{id:'ordId',date:['uTime','cTime']},recentOrders:{id:'ordId',date:['uTime','cTime']},
  fills:{id:'billId',date:['fillTime','ts']},bills:{id:'billId',date:['ts']},algos:{id:'algoId',date:['uTime','cTime']}};
export const unix=(row,keys)=>keys.map(k=>row[k]).find(t=>typeof t==='string'&&/^\d{13}$/.test(t));
export async function pullWindow(client,kind,inst,{boundary=0,ordType,state,maxPages=12}={}){
  const p=policy[kind];
  if(!p||!instruments.includes(inst))throw Error('unsafe scope');
  const target=boundary?boundary-7*DAY:Date.now()-(kind==='recentOrders'?7:90)*DAY;
  const rows=[];
  let scope='page-cap',after,pages=0;
  for(let n=0;n<maxPages;n++){
    const page=await client.page(kind,inst,{after,ordType,state});
    pages++;
    if(!Array.isArray(page)||page.length>100||page.some(r=>r?.instId!==inst)){scope='invalid-page';break;}
    if(!page.length){scope='exhausted';break;}
    rows.push(...page);
    const times=page.map(row=>Number(unix(row,p.date)));
    if(times.every(t=>Number.isSafeInteger(t)&&t<target)){scope='overlap';break;}
    const next=page.at(-1)?.[p.id];
    if(typeof next!=='string'||!/^\d{1,30}$/.test(next)||(after!==undefined&&BigInt(next)>=BigInt(after))){
      scope='invalid-cursor';break;
    }
    after=next;
  }
  const times=rows.map(r=>Number(unix(r,p.date))).filter(Number.isSafeInteger);
  const requestedStart=boundary||null;
  // A returned empty page proves only that the endpoint has no more visible data; the exchange caps history.
  // No durable acceptance watermark is advanced for any preview.
  const outside=!boundary || (kind==='recentOrders'?boundary<Date.now()-7*DAY:
    kind==='algos'?scope!=='overlap'&&!times.some(t=>t<=boundary):boundary<Date.now()-89*DAY);
  return {kind,inst,ordType,state,rows,pages,scope,requestedStart,historyUnproven:outside,
    oldest:times.length?Math.min(...times):null,newest:times.length?Math.max(...times):null};
}
export async function pullPreview(client,baseline, progress=()=>{}, windows=null){
  const sampleStart=Date.now(),chunks=[],startPositions=[],endPositions=[];
  for(const inst of instruments)startPositions.push(...await client.page('positions',inst));
  for(const inst of instruments){
    for(const kind of ['orders','recentOrders','fills','bills',...(windows?['ordersPending']:[])]){
      progress('正在读取 '+inst.split('-')[0]+' '+({orders:'历史订单',ordersPending:'活动订单',recentOrders:'近期订单',fills:'成交',bills:'资金账单'})[kind]+'…');
      chunks.push(await pullWindow(client,kind,inst,{boundary:windows?.[inst+'/'+kind]??(kind==='ordersPending'?0:baseline[inst]?.[kind==='recentOrders'?'orders':kind])}));
    }
    progress('正在读取 '+inst.split('-')[0]+' 策略委托…');
    for(const ordType of algoKinds)for(const state of algoStates)
      chunks.push(await pullWindow(client,'algos',inst,{boundary:windows?.[inst+'/algos/'+ordType+'/'+state]??baseline[inst]?.algos,ordType,state}));
  }
  for(const inst of instruments)endPositions.push(...await client.page('positions',inst));
  return {chunks,startPositions,endPositions,sampleStart};
}
