// Controlled process-only CA fixtures; never changes Windows/macOS certificate stores.
const tls=require('node:tls'),https=require('node:https'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{execFileSync}=require('node:child_process'),assert=require('node:assert/strict');
const WebSocket=require('ws');
const {initializeSystemTrust}=require('../dist/tls-trust.js');
async function websocket(url,origin){return new Promise((resolve,reject)=>{const ws=new WebSocket(url,{...(origin?{origin}:{})});ws.once('open',()=>{ws.close();resolve(true);});ws.once('error',reject);});}
async function main(){
 const defaults=tls.getCACertificates('default'),system=tls.getCACertificates('system');
 assert.equal(typeof tls.setDefaultCACertificates,'function');
 initializeSystemTrust();const fingerprint=ca=>new(require('node:crypto').X509Certificate)(ca).fingerprint256;const installed=new Set(tls.getCACertificates('default').map(fingerprint));for(const ca of defaults)assert.ok(installed.has(fingerprint(ca)));
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'icpc-tls-fixture-'));
 execFileSync('C:/Program Files/Git/usr/bin/openssl.exe',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=localhost','-addext','subjectAltName=DNS:localhost','-keyout',path.join(dir,'key.pem'),'-out',path.join(dir,'cert.pem')],{windowsHide:true,stdio:'ignore'});
 const cert=fs.readFileSync(path.join(dir,'cert.pem'),'utf8');
 const server=https.createServer({key:fs.readFileSync(path.join(dir,'key.pem')),cert},(_req,res)=>res.end('fixture'));
 const wss=new WebSocket.Server({server});wss.on('connection',ws=>ws.close());
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const port=server.address().port;
 try {
  await assert.rejects(fetch(`https://localhost:${port}`));await assert.rejects(websocket(`wss://localhost:${port}`));
  initializeSystemTrust({getCACertificates(type){return type==='default'?defaults:[...system,cert];},setDefaultCACertificates:tls.setDefaultCACertificates});
  assert.equal(await(await fetch(`https://localhost:${port}`)).text(),'fixture');await websocket(`wss://localhost:${port}`);
  await assert.rejects(fetch(`https://127.0.0.1:${port}`));await assert.rejects(websocket(`wss://127.0.0.1:${port}`));
  console.log('Fixture: untrusted REST/WSS rejected, simulated OS-trusted REST/WSS accepted, wrong SAN REST/WSS rejected.');
  if(process.argv[2]){
   const origin='https://192.168.2.102:8443';const root=fs.readFileSync(process.argv[2],'utf8');
   const fingerprint=new(require('node:crypto').X509Certificate)(root).fingerprint256.replaceAll(':','');
   assert.equal(fingerprint,'39F55784EFF18DCD6C465CE74B18E0FB42C70B3EAA18213BECA970279E2F209E');
   tls.setDefaultCACertificates([...new Set([...defaults,...system])]);
   await assert.rejects(fetch(origin+'/api/health'));await assert.rejects(websocket(origin.replace('https:','wss:')+'/ws',origin));
   initializeSystemTrust({getCACertificates(type){return type==='default'?defaults:[...system,root];},setDefaultCACertificates:tls.setDefaultCACertificates});
   const response=await fetch(origin+'/api/health');assert.equal(response.status,200);assert.equal((await response.json()).ok,true);
   await websocket(origin.replace('https:','wss:')+'/ws',origin);
   console.log('Actual LAN Caddy: fingerprint checked; untrusted REST/WSS rejected; controlled process-only trusted CA REST health200 and WSS handshake passed.');
  }
  console.log(JSON.stringify({electron:process.versions.electron,node:process.versions.node,defaultRoots:defaults.length,systemRoots:system.length,globalTrustModified:false}));
 }finally{tls.setDefaultCACertificates(defaults);for(const ws of wss.clients)ws.terminate();await new Promise(r=>wss.close(()=>server.close(r)));fs.rmSync(dir,{recursive:true,force:true});}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
