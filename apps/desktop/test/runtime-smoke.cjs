// Run manually after a Windows directory build. Uses only its own Electron process.
const {spawn}=require('node:child_process');
const {mkdtempSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join,resolve}=require('node:path');
const assert=require('node:assert/strict');
const WebSocket=require('ws');
const binary=resolve(__dirname,'../release/win-unpacked/ICPC Monitoring.exe');
const child=spawn(binary,['--remote-debugging-port=19425',`--user-data-dir=${mkdtempSync(join(tmpdir(),'icpc-desktop-smoke-'))}`],{windowsHide:true,stdio:'ignore'});
let socket;
async function main(){
  let page;
  for(let i=0;i<80;i++){
    try{const pages=await (await fetch('http://127.0.0.1:19425/json/list')).json();page=pages.find(p=>p.url.endsWith('/ui/index.html'));if(page)break;}catch{}
    await new Promise(resolve=>setTimeout(resolve,250));
  }
  assert.ok(page,'trusted local Electron renderer starts');
  socket=new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{socket.once('open',resolve);socket.once('error',reject);});
  const result=new Promise((resolve,reject)=>{socket.on('message',raw=>{const response=JSON.parse(raw);if(response.id===1){if(response.error)reject(response.error);else resolve(response.result.result.value);}});});
  socket.send(JSON.stringify({id:1,method:'Runtime.evaluate',params:{expression:`new Promise(resolve=>{const poll=()=>{if(document.readyState!=='complete')return setTimeout(poll,25);resolve(JSON.stringify({title:document.title,login:!!document.querySelector('#login-form'),bridge:typeof window.contest?.login,node:typeof process,require:typeof require,token:window.contest?.token}));};poll();})`,awaitPromise:true,returnByValue:true}}));
  const state=JSON.parse(await result);
  assert.equal(state.login,true);assert.equal(state.bridge,'function');assert.equal(state.node,'undefined');assert.equal(state.require,'undefined');assert.equal(state.token,undefined);
  console.log('Electron Windows runtime smoke passed:',state);
  socket.send(JSON.stringify({id:2,method:'Runtime.evaluate',params:{expression:'window.close()'}}));
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>{setTimeout(()=>{socket?.close();if(child.exitCode===null)child.kill();},1500);});
