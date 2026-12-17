// Only named read-only Global endpoints. No configurable host or request method.
export const OKX='https://openapi.okx.com';
export const instruments=['BTC-USDT-SWAP','ETH-USDT-SWAP'];
export const algoKinds=['conditional','trigger','oco'];
export const algoStates=['effective','canceled','order_failed'];
const routes={balance:'account/balance',positions:'account/positions',ordersPending:'trade/orders-pending',
  algoPending:'trade/orders-algo-pending',orders:'trade/orders-history-archive',recentOrders:'trade/orders-history',
  fills:'trade/fills-history',recentFills:'trade/fills',bills:'account/bills-archive',recentBills:'account/bills',
  algos:'trade/orders-algo-history'};
const enc=new TextEncoder();
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export class ReadError extends Error {
  constructor(key, retryAfter=0){super(key);this.key=key;this.retryAfter=retryAfter;}
}
function safeError(http,code,wait) {
  if(http===429 || ['50011','50040','50061'].includes(code)) return new ReadError('rate',wait);
  if(['50101','50119'].includes(code))return new ReadError('region');
  if(http>=500) return new ReadError('server');
  if(['50102','50107','50112'].includes(code)) return new ReadError('clock');
  if(['50101','50103','50105','50110','50119','50111','50113','50114','50120','50121'].includes(code))
    return new ReadError(({50110:'ip',50113:'signature',50105:'passphrase',50120:'permission',50121:'ip'})[code]??'invalidKey');
  if(http===401||http===403) return new ReadError('denied');
  return new ReadError('unexpected');
}
export const errorText=Object.freeze({rate:'OKX 读取频率受限，请稍后重试。',server:'OKX 暂时不可用，请稍后重试。',
  clock:'签名时间不正确，请核对手机时间或重新测试连接。',ip:'当前网络出口不在这把密钥的 IP 白名单。',
  signature:'OKX 签名校验失败，请核对 Secret。',passphrase:'OKX Passphrase 不正确。',permission:'只接受权限仅为 Read 的专用密钥。',
  region:'Global 接口不接受此密钥，请核对账户地区及正式／模拟环境。',invalidKey:'OKX 不接受这把密钥，请检查是否失效或属于不同地区。',denied:'OKX 拒绝了请求，请检查权限、地区和网络。',
  timeout:'本次读取超时。',offline:'手机处于离线状态。',network:'无法连接 OKX，请检查当前网络；已保存的历史不受影响。',
  locked:'连接已取消，请重新测试。',unexpected:'OKX 返回无法使用的数据，已保留上次成功结果。'});
const text=(value,length)=>typeof value==='string' && value.length>0 && value.length<=length && /^[\x21-\x7e]+$/.test(value);
export function validCredentials(c){ return !!c && text(c.key,160)&&text(c.secret,256)&&text(c.pass,160); }
export async function createOkxRead(credentials,{fetcher=globalThis.fetch, wait=pause, now=Date.now,authTimeout=12000,readTimeout=10000}={}) {
  if(!validCredentials(credentials))throw new ReadError('invalidKey');
  let {key,pass}=credentials;
  const raw=enc.encode(credentials.secret);
  let h;
  try {h=await crypto.subtle.importKey('raw',raw,{name:'HMAC',hash:'SHA-256'},false,['sign']);}
  finally {raw.fill(0);}
  let offset=0,uid=null,last=0;
  const rootAbort=new AbortController();
  let deadline;
  async function request(path,signed, stage="business"){
    let attempts=0;
    for(;;){
      if(rootAbort.signal.aborted)throw new ReadError('locked');
      if(deadline?.aborted)throw new ReadError('timeout');
      if(globalThis.navigator?.onLine===false)throw new ReadError('offline');
      if(last)await wait(Math.max(0,275-(now()-last)));
      if(rootAbort.signal.aborted)throw new ReadError('locked');
      if(deadline?.aborted)throw new ReadError('timeout');
      const stamp=new Date(now()+offset).toISOString(),headers={};
      if(signed){
        if(!h)throw new ReadError('locked');
        const mac=await crypto.subtle.sign('HMAC',h,enc.encode(stamp+'GET'+path));
        Object.assign(headers,{'OK-ACCESS-KEY':key,'OK-ACCESS-PASSPHRASE':pass,'OK-ACCESS-TIMESTAMP':stamp,
          'OK-ACCESS-SIGN':btoa(String.fromCharCode(...new Uint8Array(mac)))});
      }
      if(rootAbort.signal.aborted)throw new ReadError('locked');
      if(deadline?.aborted)throw new ReadError('timeout');
      const auth=stage!=="business";
      const t=AbortSignal.timeout(auth?authTimeout+(attempts?4000:0):readTimeout);
      let error, response;
      try{
        last=now();
        response=await fetcher(OKX+path,{method:'GET',headers,credentials:'omit',redirect:'error',cache:'no-store',
          signal:AbortSignal.any([t,rootAbort.signal,...(deadline?[deadline]:[])])});
        let payload;
        try{payload=await response.json();}catch{}
        if(rootAbort.signal.aborted) throw new ReadError('locked');
        if(t.aborted||deadline?.aborted)throw new ReadError('timeout');
        if(response.ok && payload?.code==='0' && Array.isArray(payload.data)) return payload.data;
        const retryHeader=response.headers.get('Retry-After');
        const retryAfter=retryHeader && /^\d+$/.test(retryHeader) ? Number(retryHeader)*1000 :
          retryHeader ? Math.max(0,Date.parse(retryHeader)-now())||0 : 0;
        error=safeError(response.status,payload?.code,retryAfter);
      }catch(e){
        error=e instanceof ReadError?e:new ReadError(rootAbort.signal.aborted?'locked':t.aborted||deadline?.aborted?'timeout':
          globalThis.navigator?.onLine===false?'offline':'network');
      }
      error.stage=stage;
      if(deadline?.aborted || attempts++ || !(auth?['rate','timeout','network','server']:['rate','server']).includes(error.key) || error.retryAfter>6000)throw error;
      await wait(Math.max(error.retryAfter,error.key==='rate'?1500:650));
    }
  }
  async function authenticate(){
    uid=null;
    const [clock]=await request('/api/v5/public/time',false,'time');
    if(!/^\d{13}$/.test(clock?.ts??''))throw new ReadError('clock');
    offset=Number(clock.ts)-now();
    const [cfg]=await request('/api/v5/account/config',true,'account');
    if(typeof cfg?.perm!=='string'||!cfg.perm)throw Object.assign(new ReadError('unexpected'),{stage:'account'});
    if(cfg.perm!=='read_only')throw Object.assign(new ReadError('permission'),{stage:'account',notReadOnly:true});
    if(typeof cfg.uid!=='string'||!/^\d{1,30}$/.test(cfg.uid))throw new ReadError('unexpected');
    uid=cfg.uid;
    return {uid,mode:cfg.posMode};
  }
  function page(kind,inst,{after,ordType,state,limit=100}={}){
    if(!uid || rootAbort.signal.aborted)throw new ReadError('locked');
    if(!Object.hasOwn(routes,kind)||!Number.isInteger(limit)||limit<1||limit>100)throw new ReadError('unexpected');
    const p=new URLSearchParams();
    if(kind==='balance')p.set('ccy','USDT');
    else {
      if(!instruments.includes(inst))throw new ReadError('unexpected');
      p.set('instType','SWAP');p.set('instId',inst);
      if(kind!=='positions')p.set('limit',String(limit));
      if(kind==='bills'||kind==='recentBills'){p.set('ccy','USDT');p.set('ctType','linear');}
      if(after!==undefined){if(!/^\d{1,30}$/.test(after))throw new ReadError('unexpected');p.set('after',after);}
      if(kind==='algos'||kind==='algoPending'){
        if(!algoKinds.includes(ordType))throw new ReadError('unexpected');
        p.set('ordType',ordType);
        if(kind==='algos'){if(!algoStates.includes(state))throw new ReadError('unexpected');p.set('state',state);}
      }
    }
    return request('/api/v5/'+routes[kind]+'?'+p,true);
  }
  const contractSpecs=()=>request('/api/v5/public/instruments?instType=SWAP',false);
  return {authenticate,page,contractSpecs,get signal(){return deadline;},startDeadline(ms){deadline=AbortSignal.timeout(ms);},clearDeadline(){deadline=undefined;},close(){rootAbort.abort();h=null;uid=null;key=pass='';}};
}
