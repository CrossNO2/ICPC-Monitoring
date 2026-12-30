import { realpath } from 'node:fs/promises';
import { createServer as createLockServer } from 'node:net';
import { createHash } from 'node:crypto';
import { join, isAbsolute, resolve } from 'node:path';
import { validatePublicDeployment, type PublicDeployment } from '@icpc/shared';
import { createApplication } from './app';
import { loadIdentity, provisionIdentity, secureDirectory } from './identity';
import { publishHost } from './discovery';
export interface HostConfig {dataDir:string;identityDir:string;publicDeployment:PublicDeployment;webDist:string;port:0;discovery?:boolean}
export async function startHost(config:HostConfig) {
  if(!config||![config.dataDir,config.identityDir,config.webDist].every(p=>typeof p==='string'&&isAbsolute(p))||config.port!==0)throw new Error('Invalid host configuration');
  const publicDeployment=validatePublicDeployment(config.publicDeployment);
  await secureDirectory(config.dataDir);
  // An OS-owned loopback listener is the lock: crashes release it automatically.
  // The canonical private data directory determines the port; unrelated processes are never stopped.
  const actualDataDir=await realpath(config.dataDir);
  const canonical=process.platform==='win32'?actualDataDir.toLowerCase():actualDataDir;
  const lockPort=20000+createHash('sha256').update(canonical).digest().readUInt32BE(0)%40000;
  const lock=createLockServer(socket=>socket.destroy());
  try{await new Promise<void>((resolve,reject)=>{lock.once('error',reject);lock.listen({host:'127.0.0.1',port:lockPort,exclusive:true},()=>{lock.removeAllListeners('error');resolve();});});}
  catch(error){if((error as NodeJS.ErrnoException).code==='EADDRINUSE')throw Object.assign(new Error('Host data directory is already in use'),{code:'EEXIST'});throw error;}
  const release=()=>new Promise<void>((resolve,reject)=>lock.close(error=>error?reject(error):resolve()));
  let instance:Awaited<ReturnType<typeof createApplication>>|undefined;
  let unpublish:(()=>Promise<void>)|undefined;
  try {
    const identity=await loadIdentity(config.identityDir,publicDeployment);
    instance=await createApplication({dataDir:config.dataDir,webDist:config.webDist,tls:{key:identity.serverKey,cert:identity.serverCertificate,minVersion:'TLSv1.2'},publicDeployment,allowSetup:true,ignoreEnvironment:true,origins:['icpc-desktop://trusted']});
    const active=instance;
    await new Promise<void>((resolve,reject)=>{active.server.once('error',reject);active.server.listen(0,'0.0.0.0',()=>{active.server.off('error',reject);resolve();});});
    const address=active.server.address();if(!address||typeof address==='string')throw new Error('HTTPS listener unavailable');
    if(config.discovery!==false)unpublish=await publishHost(publicDeployment,address.port);
    let closed=false;
    return {instance:active,httpsPort:address.port,deploymentId:publicDeployment.deploymentId,get setupRequired(){return !active.store.state.users.some(u=>u.role==='admin');},async provisionAdmin(username:string,password:string){await active.store.provisionAdmin(username,password);},async close(){if(closed)return;closed=true;try{await unpublish?.();await active.close();}finally{await release();}}};
  }catch(error){try{await unpublish?.();await instance?.close();}finally{await release();}throw error;}
}
export interface HostPort {postMessage(message:unknown):void;on(event:'message',listener:(event:{data:unknown})=>void):unknown}
export function attachHostPort(port:HostPort) {
  let host:Awaited<ReturnType<typeof startHost>>|undefined;
  let chain=Promise.resolve();let stopped=false;
  const send=(message:unknown)=>port.postMessage(message);
  port.on('message',event=>{chain=chain.then(async()=>{
    const msg=event.data as Record<string,unknown>;
    if(!msg||typeof msg!=='object')return;
    try {
      if(msg.type==='create-deployment'){
        if(host||stopped)throw new Error('Host already active');
        const config=msg.config as {deploymentRoot:string;displayName:string};
        if(!config||!isAbsolute(config.deploymentRoot)||typeof config.displayName!=='string')throw new Error('Invalid new deployment configuration');
        const {randomUUID}=await import('node:crypto');const deploymentId=randomUUID();
        const identity=await provisionIdentity(join(config.deploymentRoot,deploymentId,'identity'),config.displayName,deploymentId);
        send({type:'deployment-created',requestId:msg.requestId,publicDeployment:identity.publicDeployment});
      }else if(msg.type==='start'){
        if(host||stopped)throw new Error('Host is already started');
        host=await startHost(msg.config as HostConfig);
        send({type:'ready',httpsPort:host.httpsPort,deploymentId:host.deploymentId,setupRequired:host.setupRequired});
      }else if(msg.type==='provision-admin'){
        if(typeof msg.requestId!=='string'||msg.requestId.length>128)return;
        if(!host||typeof msg.username!=='string'||typeof msg.password!=='string')throw new Error('Invalid administrator setup');
        await host.provisionAdmin(msg.username,msg.password);send({type:'provisioned',requestId:msg.requestId});
      }else if(msg.type==='stop'){stopped=true;await host?.close();host=undefined;send({type:'stopped'});}
    }catch(error){
      if(msg.type==='provision-admin')send({type:'error',requestId:msg.requestId,code:'SETUP_FAILED',message:'Administrator setup failed. Use a unique username and a password of at least 12 characters.'});
      else send({type:'fatal',code:(error as NodeJS.ErrnoException).code==='EEXIST'?'HOST_IN_USE':'HOST_START_FAILED',message:(error as NodeJS.ErrnoException).code==='EEXIST'?'This deployment is already running or its private data needs recovery.':'The local host could not start. Check private identity, profile permissions and network access.'});
    }
  }).catch(()=>{send({type:'fatal',code:'HOST_FAILED',message:'The local host stopped unexpectedly.'});});});
  return async()=>{await chain;await host?.close();};
}
