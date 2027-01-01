import { describe,it,expect,afterEach } from 'vitest';
import { mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { request } from 'node:https';
import { provisionIdentity } from './identity';
import { startHost, attachHostPort } from './host';
import { validatePublicDeployment } from '@icpc/shared';
const roots:string[]=[];
const hostBundle=fileURLToPath(new URL('../dist/host/server.cjs',import.meta.url));
afterEach(async()=>{for(const root of roots.splice(0))await rm(root,{recursive:true,force:true});});
async function fixture(){const root=await mkdtemp(join(tmpdir(),'icpc-host-'));roots.push(root);const identity=await provisionIdentity(join(root,'identity'),'Test contest');return {root,identity,config:{identityDir:join(root,'identity'),dataDir:join(root,'data'),webDist:join(root,'web'),publicDeployment:identity.publicDeployment,port:0 as const,discovery:false}};}
function api(port:number,manifest:Awaited<ReturnType<typeof fixture>>['identity']['publicDeployment'],path:string,method='GET',body?:unknown){return new Promise<{status:number;body:any}>((resolve,reject)=>{const req=request({hostname:'127.0.0.1',port,path,method,servername:manifest.serverName,ca:manifest.caCertificatePem,rejectUnauthorized:true,headers:{'Content-Type':'application/json',Connection:'close'}},res=>{let data='';res.on('data',x=>data+=x);res.on('end',()=>resolve({status:res.statusCode!,body:JSON.parse(data)}));});req.on('error',reject);req.end(body?JSON.stringify(body):undefined);});}
describe('embedded host',()=>{
 it('keeps first account setup available after invalid credentials and accepts a twelve-character password',async()=>{
  const {identity,config}=await fixture();const host=await startHost(config);
  try{
   await expect(host.provisionAdmin('bduc','a'.repeat(8))).rejects.toThrow('12-512');
   await expect(host.provisionAdmin('Quản lý','a'.repeat(12))).rejects.toThrow('valid username');
   expect(host.setupRequired).toBe(true);
   expect((await api(host.httpsPort,identity.publicDeployment,'/api/deployment')).body.setupRequired).toBe(true);
   expect(host.instance.store.state.users).toHaveLength(0);
   await host.provisionAdmin('bduc','a'.repeat(12));
   expect(host.setupRequired).toBe(false);
   expect((await api(host.httpsPort,identity.publicDeployment,'/api/auth/login','POST',{username:'bduc',password:'a'.repeat(12)})).status).toBe(200);
  }finally{await host.close();}
 },30000);
 it('pins HTTPS, provisions only locally, persists admin and guards one writer',async()=>{
  const {identity,config}=await fixture();const host=await startHost(config);
  try{
   expect((await api(host.httpsPort,identity.publicDeployment,'/api/deployment')).body.setupRequired).toBe(true);
   expect((await api(host.httpsPort,identity.publicDeployment,'/api/provision-admin','POST',{username:'admin',password:'a safe test password'})).status).toBe(401);
   expect((await api(host.httpsPort,identity.publicDeployment,'/api/auth/login','POST',{username:'missing',password:'test'})).status).toBe(401);
   await expect(startHost(config)).rejects.toMatchObject({code:'EEXIST'});
   const alias=join(config.dataDir,'..','data-alias');await symlink(config.dataDir,alias,process.platform==='win32'?'junction':'dir');await expect(startHost({...config,dataDir:alias})).rejects.toMatchObject({code:'EEXIST'});
   await host.provisionAdmin('organizer','a safe test password');
   await expect(host.provisionAdmin('second','another safe password')).rejects.toThrow('already configured');
   expect((await api(host.httpsPort,identity.publicDeployment,'/api/auth/login','POST',{username:'organizer',password:'a safe test password'})).status).toBe(200);
  }finally{await host.close();}
  const restarted=await startHost(config);try{expect(restarted.setupRequired).toBe(false);expect((await api(restarted.httpsPort,identity.publicDeployment,'/api/auth/login','POST',{username:'organizer',password:'a safe test password'})).status).toBe(200);}finally{await restarted.close();}
 },30000);
 it('retains private identity and strictly rejects modified public manifest',async()=>{const {identity,config}=await fixture();const again=await provisionIdentity(config.identityDir,'Ignored');expect(again.caKey).toBe(identity.caKey);expect(()=>validatePublicDeployment({...identity.publicDeployment,caFingerprint256:'0'.repeat(64)})).toThrow();expect(()=>validatePublicDeployment({...identity.publicDeployment,key:identity.caKey})).toThrow();},30000);
 it('serializes parent start/provision/stop without exposing passwords',async()=>{const {config}=await fixture();let listener:(event:{data:unknown})=>void=()=>{};const results:any[]=[];const close=attachHostPort({postMessage:x=>results.push(x),on:(_event,fn)=>{listener=fn;}});listener({data:{type:'start',config}});listener({data:{type:'provision-admin',requestId:'one',username:'admin',password:'a safe test password'}});listener({data:{type:'stop'}});await close();expect(results.map(r=>r.type)).toEqual(['ready','provisioned','stopped']);expect(JSON.stringify(results)).not.toContain('a safe test password');},30000);
 it('runs the bundled CJS with an IPC parent and no external runtime modules',async()=>{
  const {config}=await fixture();
  const bootstrap="process.parentPort={postMessage:m=>process.send(m),on:(_,fn)=>process.on('message',data=>fn({data}))};require(process.argv[1]);";
  const child=spawn(process.execPath,['-e',bootstrap,hostBundle],{cwd:config.webDist.replace(/[^\\/]+$/,''),stdio:['ignore','pipe','pipe','ipc']});
  let stderr='';child.stderr!.on('data',data=>stderr+=data);
  function next(){return new Promise<any>((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Bundled host timed out '+stderr)),15000);child.once('message',message=>{clearTimeout(timer);resolve(message);});child.once('error',reject);});}
  try{const ready=next();child.send({type:'start',config});expect((await ready).type).toBe('ready');const stopped=next();child.send({type:'stop'});expect((await stopped).type).toBe('stopped');expect(stderr).toBe('');
  }finally{if(child.exitCode===null){const exited=new Promise<void>(resolve=>child.once('exit',()=>resolve()));child.kill();await exited;}}
 },30000);

 it('creates a public deployment via parent IPC without returning private key material',async()=>{
  const root=await mkdtemp(join(tmpdir(),'icpc-new-host-'));roots.push(root);let listener:(event:{data:unknown})=>void=()=>{};const results:any[]=[];
  const close=attachHostPort({postMessage:x=>results.push(x),on:(_event,fn)=>{listener=fn;}});
  listener({data:{type:'create-deployment',config:{deploymentRoot:join(root,'deployments'),displayName:'New contest'}}});listener({data:{type:'stop'}});await close();
  expect(results.map(r=>r.type)).toEqual(['deployment-created','stopped']);expect(validatePublicDeployment(results[0].publicDeployment).displayName).toBe('New contest');expect(JSON.stringify(results)).not.toContain('PRIVATE KEY');
 },30000);
 it('releases the OS writer lock after an owned child crashes',async()=>{
  const {config}=await fixture();const bootstrap="process.parentPort={postMessage:m=>process.send(m),on:(_,fn)=>process.on('message',data=>fn({data}))};require(process.argv[1]);";
  const child=spawn(process.execPath,['-e',bootstrap,hostBundle],{stdio:['ignore','ignore','pipe','ipc']});
  const ready=new Promise<any>((resolve,reject)=>{const timer=setTimeout(()=>reject(new Error('Child did not start')),15000);child.once('message',x=>{clearTimeout(timer);resolve(x);});child.once('error',reject);});
  child.send({type:'start',config});expect((await ready).type).toBe('ready');
  const exited=new Promise<void>(resolve=>child.once('exit',()=>resolve()));child.kill('SIGKILL');await exited;
  const restarted=await startHost(config);await restarted.close();
 },30000);

});
