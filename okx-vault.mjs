import {validCredentials} from './okx-read.mjs';
const codec=new TextEncoder();
const b64=v=>btoa(String.fromCharCode(...v));
const decode=s=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
const aad=()=>codec.encode('okx-trade-manager:only-read:v1:'+location.origin+new URL('.',import.meta.url).pathname);
export const vaultKey='okx-trade-manager:connection-vault:v1';
async function derive(pass,salt){
  const bytes=codec.encode(pass);
  try{
    const material=await crypto.subtle.importKey('raw',bytes,'PBKDF2',false,['deriveKey']);
    return await crypto.subtle.deriveKey({name:'PBKDF2',hash:'SHA-256',salt,iterations:600000},material,
      {name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  }finally{bytes.fill(0);}
}
export async function seal(credentials,password){
  if(!validCredentials(credentials)||!isSecureContext||typeof password!=='string'||password.length<12||password.length>256)throw Error('invalid');
  const salt=crypto.getRandomValues(new Uint8Array(16)),iv=crypto.getRandomValues(new Uint8Array(12));
  const clear=codec.encode(JSON.stringify({key:credentials.key,secret:credentials.secret,pass:credentials.pass}));
  try{
    const key=await derive(password,salt);
    const ciphertext=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad()},key,clear));
    return JSON.stringify({v:1,salt:b64(salt),iv:b64(iv),ciphertext:b64(ciphertext)});
  }finally{clear.fill(0);}
}
export async function unlock(serial,password){
  if(!isSecureContext||typeof serial!=='string'||serial.length>4000||typeof password!=='string'||password.length<12||password.length>256)throw Error('invalid');
  const {v,salt,iv,ciphertext}=JSON.parse(serial);
  const s=decode(salt),i=decode(iv),c=decode(ciphertext);
  if(v!==1||s.length!==16||i.length!==12||c.length<17||c.length>2048)throw Error('invalid');
  const key=await derive(password,s);
  const clear=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:i,additionalData:aad()},key,c));
  try{
    const result=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(clear));
    if(!validCredentials(result))throw Error('invalid');
    return result;
  }finally{clear.fill(0);}
}

const dbName=()=> 'okx-trade-manager:vault:v2:'+new URL('.',import.meta.url).pathname;
const localAAD=()=>codec.encode(dbName()+':'+location.origin);
function openVault(){
  return new Promise((resolve,reject)=>{
    if(!isSecureContext||!globalThis.indexedDB){reject(Error('vault unavailable'));return;}
    const req=indexedDB.open(dbName(),1);
    req.onupgradeneeded=()=>req.result.createObjectStore('device');
    req.onsuccess=()=>{req.result.onversionchange=()=>req.result.close();resolve(req.result);};
    req.onerror=()=>reject(req.error);
    req.onblocked=()=>reject(Error('vault blocked'));
  });
}
async function records(mode,work){
  const db=await openVault();
  try{return await new Promise((resolve,reject)=>{
    const tx=db.transaction('device',mode),store=tx.objectStore('device');
    let result;
    tx.oncomplete=()=>resolve(result);
    tx.onabort=()=>reject(tx.error??Error('vault transaction failed'));
    try{work(store,value=>{result=value;});}catch(e){tx.abort();reject(e);}
  });}finally{db.close();}
}
const getRecord=id=>records('readonly',(store,done)=>{
  const r=store.get(id);r.onsuccess=()=>done(r.result);
});
export async function saveDevice(credentials){
  if(!validCredentials(credentials))throw Error('invalid credential format');
  const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  const iv=crypto.getRandomValues(new Uint8Array(12)),token=crypto.randomUUID();
  const clear=codec.encode(JSON.stringify({key:credentials.key,secret:credentials.secret,pass:credentials.pass}));
  try{
    const cipher=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:localAAD()},key,clear);
    await records('readwrite',store=>store.put({v:2,key,iv,cipher,token},'connection'));
    return token;
  }finally{clear.fill(0);}
}
export async function loadDevice(){
  const saved=await getRecord('connection');
  if(!saved)return null;
  if(saved.v!==2||saved.key?.extractable!==false||saved.key.algorithm?.name!=='AES-GCM')throw Error('invalid vault');
  const clear=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:saved.iv,additionalData:localAAD()},saved.key,saved.cipher));
  try{
    const credentials=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(clear));
    if(!validCredentials(credentials))throw Error('invalid vault');
    return {credentials,token:saved.token};
  }finally{clear.fill(0);}
}
export async function clearDevice(token){
  return records('readwrite',(store,done)=>{
    if(token===undefined){store.delete('connection');done(true);return;}
    const r=store.get('connection');
    r.onsuccess=()=>{const match=r.result?.token===token;if(match)store.delete('connection');done(match);};
  });
}
export function loadBinding(){return getRecord('history-proof');}
export function saveBinding(proof){return records('readwrite',store=>store.put(proof,'history-proof'));}
