import {test} from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import {once} from 'node:events';
import {generate} from 'selfsigned';
import {createHash,X509Certificate,randomUUID} from 'node:crypto';
import {WebSocketServer} from 'ws';
import {DeploymentClient,apiDeadline} from '../src/tls-trust';
import {localAddress,udpLocator} from '../src/discovery';
import {managerRequest} from '../src/manager-policy';
import {validatePublicDeployment} from '@icpc/shared';
const id=randomUUID(),name=`icpc-${id}.local`;
async function fixture(){const ca=await generate([{name:'commonName',value:'test CA'}],{keySize:2048,algorithm:'sha256',extensions:[{name:'basicConstraints',cA:true},{name:'keyUsage',keyCertSign:true}]});const manifest=validatePublicDeployment({version:1,deploymentId:id,displayName:'Test',serverName:name,caCertificatePem:ca.cert,caFingerprint256:createHash('sha256').update(new X509Certificate(ca.cert).raw).digest('hex')});return {ca,manifest};}
test('local locators reject public, multicast, unspecified and loopback by default',()=>{for(const bad of ['0.0.0.0','8.8.8.8','224.0.0.1','127.0.0.1','localhost','::1','10.0.0.999'])assert.equal(localAddress(bad),false);for(const good of ['192.168.1.9','10.0.0.8','172.16.1.2'])assert.equal(localAddress(good),true);});
test('manager bridge rejects arbitrary routes, headers, methods and oversized input',()=>{assert.equal(managerRequest({method:'GET',path:'/api/auth/me'}).path,'/api/auth/me');assert.equal(managerRequest({method:'GET',path:'/api/rooms'}).path,'/api/rooms');for(const input of [{method:'DELETE',path:'/api/rooms'},{method:'GET',path:'https://evil/api/rooms'},{method:'GET',path:'/api/auth/login'},{method:'GET',path:'/api/rooms',headers:{}},{method:'POST',path:'/api/rooms',body:'x'.repeat(300000)}])assert.throws(()=>managerRequest(input));});
test('strict manifest rejects key injection and integrity mismatch',async()=>{const {manifest}=await fixture();assert.throws(()=>validatePublicDeployment({...manifest,serverKey:'secret'}));assert.throws(()=>validatePublicDeployment({...manifest,caFingerprint256:'0'.repeat(64)}));});
test('pinned CA and stable SAN authenticate HTTPS and WSS over IP; adversarial TLS sends no credentials',async()=>{const {ca,manifest}=await fixture();const wrong=await fixture();for(const mode of ['valid','wrong-ca','wrong-san','expired','redirect','wrong-id']){const leaf=await generate([{name:'commonName',value:name}],{keySize:2048,algorithm:'sha256',ca:{key:mode==='wrong-ca'?wrong.ca.private:ca.private,cert:mode==='wrong-ca'?wrong.ca.cert:ca.cert},...(mode==='expired'?{notBeforeDate:new Date('2020-01-01'),notAfterDate:new Date('2021-01-01')}:{}) ,extensions:[{name:'basicConstraints',cA:false},{name:'extKeyUsage',serverAuth:true},{name:'subjectAltName',altNames:[{type:2,value:mode==='wrong-san'?'wrong.local':name}]}]});let credentials=0;const server=https.createServer({key:leaf.private,cert:leaf.cert},(req,res)=>{if(req.url==='/api/auth/login')credentials++;if(mode==='redirect'){res.writeHead(302,{location:'http://127.0.0.1:1/'});res.end();return;}res.setHeader('Content-Type','application/json');res.end(JSON.stringify({version:1,deploymentId:mode==='wrong-id'?randomUUID():id,name:'Test',setupRequired:false}));});const wss=new WebSocketServer({server});await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const client=new DeploymentClient(manifest,{address:'127.0.0.1',port:(server.address() as any).port});try{if(mode==='valid'){await client.probe();const ws=client.socket();await once(ws,'open');ws.close();await once(ws,'close');}else {await assert.rejects(()=>client.probe());if(!['redirect','wrong-id'].includes(mode)){const ws=client.socket();await once(ws,'error');ws.terminate();}}assert.equal(credentials,0);}finally{client.close();wss.close();await new Promise<void>(r=>server.close(()=>r()));}}});

test('UDP locator ignores stale/replayed/wrong deployment/public source packets',()=>{const packet={v:1,type:'icpc-manager',nonce:'active',deploymentId:id,httpsPort:443};const parse=(v:unknown,address='192.168.1.5',nonce='active',until=Date.now()+1000)=>udpLocator(Buffer.from(JSON.stringify(v)),address,nonce,until,id);assert.deepEqual(parse(packet),{address:'192.168.1.5',port:443});assert.equal(parse(packet,'8.8.8.8'),undefined);assert.equal(parse(packet,'192.168.1.5','other'),undefined);assert.equal(parse(packet,'192.168.1.5','active',Date.now()-1),undefined);assert.equal(parse({...packet,deploymentId:randomUUID()}),undefined);assert.equal(parse({...packet,httpsPort:0}),undefined);assert.equal(parse({...packet,padding:'x'.repeat(1024)}),undefined);});

test('only refresh and resolver receive the bounded long deadline',()=>{
  assert.equal(apiDeadline('/api/rooms/room-a/standings/refresh','POST'),120000);
  assert.equal(apiDeadline('/api/rooms/room-b/resolver','GET'),120000);
  for(const [path,method] of [['/api/deployment','GET'],['/api/auth/login','POST'],['/api/rooms/room-a/standings','GET'],['/api/rooms/room-a/resolver','POST'],['/api/rooms/room-a/standings/refresh','GET'],['/api/rooms/room-a/resolver?x=1','GET']])assert.equal(apiDeadline(path,method),3000);
});

test('delayed serialized multi-room CF results reach refresh and resolver; probe and login still time out',async()=>{
  const {ca,manifest}=await fixture();
  const leaf=await generate([{name:'commonName',value:name}],{keySize:2048,algorithm:'sha256',ca:{key:ca.private,cert:ca.cert},extensions:[{name:'basicConstraints',cA:false},{name:'extKeyUsage',serverAuth:true},{name:'subjectAltName',altNames:[{type:2,value:name}]}]});
  const server=https.createServer({key:leaf.private,cert:leaf.cert},(req,res)=>{
    // Model multiple standings pages plus status, serialized across two rooms.
    const delay=req.url?.includes('room-b')?6500:4300;
    const timer=setTimeout(()=>res.end(JSON.stringify({pages:2,status:true})),delay);
    res.once('close',()=>clearTimeout(timer));
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const client=new DeploymentClient(manifest,{address:'127.0.0.1',port:(server.address() as any).port});
  try{
    const [refresh,resolver]=await Promise.all([
      client.request('/api/rooms/room-a/standings/refresh','POST'),
      client.request('/api/rooms/room-b/resolver'),
      assert.rejects(client.probe(),/TLS\/API timeout/),
      assert.rejects(client.request('/api/auth/login','POST',{username:'fixture',password:'fixture'}),/TLS\/API timeout/)
    ]);
    assert.deepEqual(refresh,{pages:2,status:true});assert.deepEqual(resolver,refresh);
  }finally{client.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
