import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {knownUnpermitted} from '../src/process-policy';

test('process detection leaves candidate workspace unchanged without actions or popups; other errors remain visible',async()=>{
  const elements=new Map<string,any>(),calls:string[]=[];
  const element=(id:string)=>{
    if(!elements.has(id))elements.set(id,{textContent:'',hidden:true,value:'',elements:{handle:{value:''},seat:{value:''}},
      close(){},showModal(){calls.push('popup');},addEventListener(){},append(){}});
    return elements.get(id);
  };
  let update:(state:unknown)=>void=()=>{};
  const bridge=new Proxy({subscribe:(callback:typeof update)=>{update=callback;}},{get(target,key){
    if(key==='subscribe')return target.subscribe;
    return async()=>{calls.push(String(key));return {};};
  }});
  const source=await readFile(new URL('../ui/app.js',import.meta.url),'utf8');
  runInNewContext(source,{window:{contest:bridge},document:{getElementById:element,querySelectorAll:()=>[],querySelector:()=>element('identity'),createElement:()=>element('button')},setInterval:()=>0});
  await Promise.resolve();await Promise.resolve();
  const state={user:{displayName:'Student'},room:{name:'Room',allowedApps:[],contestUrl:'https://codeforces.com/contest/123'},connected:true,inventoryStatus:'Hoạt động'};
  update(state);
  const snapshot=()=>JSON.stringify([...elements].map(([id,e])=>[id,e.textContent,e.hidden]));
  const before=snapshot(),beforeCalls=[...calls];
  const detected=knownUnpermitted(['chrome.exe','chatgpt.exe'],[]);
  assert.deepEqual(detected,['chatgpt.exe','chrome.exe']);
  // Even a legacy state payload containing detection names cannot interrupt the UI.
  update({...state,detected});
  assert.equal(snapshot(),before);assert.deepEqual(calls,beforeCalls);
  assert.match(element('inventory').textContent,/Chỉ khớp tên đã biết/);
  update({...state,exitRequest:{action:'quit',busy:false,emergencyAvailable:true}});
  assert.equal(calls.at(-1),'popup');assert.equal(element('exit-emergency').hidden,false);
  element('exit-code').value='123456';
  update({...state,exitRequest:null});
  assert.equal(element('exit-code').value,'');
  update({...state,error:'Unrelated connection error'});
  assert.equal(element('error').textContent,'Unrelated connection error');assert.equal(element('error').hidden,false);
});
