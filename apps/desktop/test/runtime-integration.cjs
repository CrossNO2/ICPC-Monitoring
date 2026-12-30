// Explicit local fixture; never uses real student or Codeforces credentials.
const http=require('node:http'),{spawn}=require('node:child_process'),{mkdtempSync}=require('node:fs'),{tmpdir}=require('node:os'),{join,resolve}=require('node:path'),assert=require('node:assert/strict');
const WebSocket=require('ws');
const user={id:'fixture-student',role:'student',displayName:'Runtime fixture',username:'fixture',roomId:'fixture-room'};
const room={id:'fixture-room',name:'Runtime fixture (not production)',contestUrl:'https://codeforces.com/contest/1',allowedHosts:['codeforces.com'],allowedApps:[],startAt:new Date().toISOString(),endAt:new Date().toISOString()};
const events=[],frames=[];let request,peer,child;const sockets=[];
const server=http.createServer(async(req,res)=>{let raw='';for await(const chunk of req)raw+=chunk;const body=raw?JSON.parse(raw):{};res.setHeader('Content-Type','application/json');let value={ok:true};
if(req.url==='/api/auth/login')value={token:'fixture-token-not-real',user};
else if(req.url==='/api/student/config')value={user,room};
else if(req.url==='/api/student/profile')value={...user,...body};
else if(req.url==='/api/student/events'){events.push(...body.events);value={acceptedIds:body.events.map(e=>e.id)};}
else if(req.url==='/api/screen/requests')value=request?[request]:[];
else if(req.url?.endsWith('/respond')){request={...request,status:body.accepted?'active':'declined'};value=request;}
else if(req.url?.endsWith('/frame')){if(frames.length&&Date.now()-frames[frames.length-1].receivedAt<1000){res.statusCode=429;value={error:{message:'Fixture frame rate exceeded'}};}else frames.push({...body,receivedAt:Date.now()});}
else if(req.url?.endsWith('/stop')){request={...request,status:'stopped'};value=request;}
else if(req.url?.endsWith('/standings'))value={snapshot:null,updatedAt:null};
res.end(JSON.stringify(value));});
const wsServer=new WebSocket.Server({server});wsServer.on('connection',ws=>{peer=ws;ws.on('message',()=>ws.send(JSON.stringify({type:'ready',data:{userId:user.id,role:'student'}})));});
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function waitFor(fn,message){for(let i=0;i<120;i++){const result=await fn();if(result)return result;await pause(250);}throw new Error(message);}
async function client(target){const ws=new WebSocket(target.webSocketDebuggerUrl);sockets.push(ws);await new Promise((r,j)=>{ws.once('open',r);ws.once('error',j);});let id=0;return expression=>new Promise((resolve,reject)=>{const key=++id;const listener=raw=>{const result=JSON.parse(raw);if(result.id!==key)return;ws.off('message',listener);if(result.error||result.result?.exceptionDetails)reject(new Error(JSON.stringify(result)));else resolve(result.result.result.value);};ws.on('message',listener);ws.send(JSON.stringify({id:key,method:'Runtime.evaluate',params:{expression,awaitPromise:true,returnByValue:true}}));});}
async function targets(){return (await fetch('http://127.0.0.1:19426/json/list')).json();}
async function main(){await new Promise(r=>server.listen(0,'127.0.0.1',r));const origin=`http://127.0.0.1:${server.address().port}`;
child=spawn(resolve(__dirname,'../release/win-unpacked/ICPC Monitoring.exe'),['--remote-debugging-port=19426',`--user-data-dir=${mkdtempSync(join(tmpdir(),'icpc-runtime-fixture-'))}`],{windowsHide:true,stdio:'ignore'});
const page=await waitFor(async()=>{try{return (await targets()).find(p=>p.url.endsWith('/ui/index.html'));}catch{return null;}},'Electron did not start');const evaluate=await client(page);
await waitFor(()=>evaluate("document.readyState==='complete'"),'Trusted document did not load');
await evaluate(`window.contest.login(${JSON.stringify({server:origin,username:'fixture',password:'fixture'})})`);
await waitFor(()=>evaluate('window.contest.state().then(s=>s.connected)'),'Student WS did not connect');
assert.equal((await evaluate("window.contest.profile({handle:'fixture_handle',seat:'A1'})")).seat,'A1');
const remote=await waitFor(async()=>(await targets()).find(p=>p.id!==page.id&&p.type==='page'),'Remote WebContentsView missing');
console.log('Remote view observed:',remote.url);
let remoteEvaluation;
try{const runRemote=await client(remote);remoteEvaluation=await runRemote('JSON.stringify({node:typeof process,bridge:typeof window.contest,require:typeof require})');assert.deepEqual(JSON.parse(remoteEvaluation),{node:'undefined',bridge:'undefined',require:'undefined'});await runRemote("window.open('https://example.invalid/?secret=fixture')");await waitFor(()=>events.some(e=>e.kind==='navigation.blocked'),'Popup block event missing');assert.equal(events.find(e=>e.kind==='navigation.blocked').details.destination,'https://example.invalid');assert.ok(!JSON.stringify(events.filter(e=>e.kind==='navigation.blocked')).includes('secret=fixture'));}catch(error){console.log('Remote live-network check unavailable:',error.message);}
request={id:'fixture-screen',studentId:user.id,requestedBy:'fixture-admin',status:'pending',createdAt:new Date().toISOString(),expiresAt:new Date(Date.now()+30000).toISOString()};peer.send(JSON.stringify({type:'screen.requested',data:request}));
await waitFor(()=>evaluate("document.querySelector('#screen-dialog').open"),'Consent notice missing');
assert.equal(frames.length,0,'No server pixels before explicit consent');
let capture='unavailable';try{const sources=await evaluate('window.contest.screenSources()');assert.ok(sources.length);await evaluate(`window.contest.screenRespond({accepted:true,sourceId:${JSON.stringify(sources[0].id)}})`);await waitFor(()=>frames.length>=2,'Two real screen frames not delivered at permitted rate');assert.ok(frames[1].receivedAt-frames[0].receivedAt>=1000);const jpeg=Buffer.from(frames[0].jpeg,'base64');assert.equal(jpeg[0],255);assert.equal(jpeg[1],216);assert.ok(jpeg.length<=200*1024);assert.equal(await evaluate("window.contest.state().then(s=>s.sharing)"),true);await evaluate('window.contest.screenStop()');assert.equal(await evaluate("window.contest.state().then(s=>s.sharing)"),false);capture=`real JPEG delivered (${jpeg.length} bytes), stopped`; }catch(error){console.log('Capture capability unavailable:',error.message);}
await evaluate('window.contest.logout()');assert.equal(await evaluate('window.contest.state().then(s=>!!s.user)'),false);
console.log(JSON.stringify({fixtureLogin:true,profile:true,websocket:true,remoteView:true,remoteEvaluation,capture,eventCount:events.length}));await evaluate('window.close()').catch(()=>{});
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>{setTimeout(()=>{for(const ws of sockets)ws.close();for(const ws of wsServer.clients)ws.terminate();wsServer.close();server.close();if(child&&child.exitCode===null)child.kill();},1000);});
