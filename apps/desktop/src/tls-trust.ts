import https from 'node:https';
import tls from 'node:tls';
import {readFile,stat} from 'node:fs/promises';
import WebSocket from 'ws';
import {validatePublicDeployment, type PublicDeployment} from '@icpc/shared';
export async function readDeployment(path:string):Promise<PublicDeployment>{if((await stat(path)).size>65536)throw new Error('Deployment manifest exceeds 64 KiB');return validatePublicDeployment(JSON.parse(await readFile(path,'utf8')));}
export class HttpError extends Error {constructor(readonly status:number,message:string){super(message);}}
export function apiDeadline(path:string,method:string):number {
  return (method==='POST'&&/^\/api\/rooms\/[\w-]+\/standings\/refresh$/.test(path))||
    (method==='GET'&&/^\/api\/rooms\/[\w-]+\/resolver$/.test(path))?120000:3000;
}
export interface Locator {address:string;port:number}
export class DeploymentClient {
  readonly agent:https.Agent;
  constructor(readonly deployment:PublicDeployment,readonly locator:Locator){this.agent=new https.Agent({ca:deployment.caCertificatePem,rejectUnauthorized:true,servername:deployment.serverName,checkServerIdentity:(_host,cert)=>tls.checkServerIdentity(deployment.serverName,cert)});}
  request(path:string,method='GET',body?:unknown,token=''):Promise<any>{
    if(!path.startsWith('/api/')||path.includes('://')||/[\r\n#]/.test(path))return Promise.reject(new Error('Invalid API path'));
    const data=body===undefined?undefined:JSON.stringify(body);
    return new Promise((resolve,reject)=>{const req=https.request({hostname:this.locator.address,port:this.locator.port,path,method,agent:this.agent,servername:this.deployment.serverName,headers:{'Content-Type':'application/json',...(data?{'Content-Length':Buffer.byteLength(data)}:{}),...(token?{Authorization:`Bearer ${token}`}:{})}},res=>{let bytes=0;const chunks:Buffer[]=[];res.on('data',(chunk:Buffer)=>{bytes+=chunk.length;if(bytes>4*1024*1024)res.destroy(new Error('Response too large'));else chunks.push(chunk);});res.on('error',reject);res.on('end',()=>{try{if((res.statusCode||0)>=300&&(res.statusCode||0)<400)throw new Error('Redirect rejected');const result=JSON.parse(Buffer.concat(chunks).toString());if((res.statusCode||0)>=400)throw new HttpError(res.statusCode!,result.error?.message||`HTTP ${res.statusCode}`);resolve(result);}catch(e){reject(e);}});});const timeout=apiDeadline(path,method);
      const deadline=setTimeout(()=>req.destroy(new Error('TLS/API timeout')),timeout);
      const connectionDeadline=setTimeout(()=>req.destroy(new Error('TLS/API timeout')),3000);
      req.once('close',()=>{clearTimeout(deadline);clearTimeout(connectionDeadline);});
      // Discovery, login and TLS establishment retain their short failure deadline.
      req.setTimeout(3000,()=>req.destroy(new Error('TLS/API timeout')));
      req.once('socket',socket=>{const secure=socket as tls.TLSSocket;const ready=()=>{clearTimeout(connectionDeadline);req.setTimeout(timeout);};if(secure.authorized)ready();else secure.once('secureConnect',ready);});
      req.on('error',reject);if(data)req.write(data);req.end();});
  }
  async probe(){const value=await this.request('/api/deployment');if(value.version!==1||value.deploymentId!==this.deployment.deploymentId)throw new Error('Wrong deployment');return value as {version:1;deploymentId:string;name:string;setupRequired:boolean};}
  socket(){return new WebSocket(`wss://${this.locator.address}:${this.locator.port}/ws`,{origin:'icpc-desktop://trusted',agent:this.agent,ca:this.deployment.caCertificatePem,servername:this.deployment.serverName,rejectUnauthorized:true} as WebSocket.ClientOptions & tls.ConnectionOptions);}
  close(){this.agent.destroy();}
}
