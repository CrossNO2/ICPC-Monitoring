import {networkInterfaces} from 'node:os';
import {isIPv4} from 'node:net';
import {randomBytes,randomUUID} from 'node:crypto';
import dgram from 'node:dgram';
import {Bonjour} from 'bonjour-service';
import {DeploymentClient,type Locator} from './tls-trust';
import type {PublicDeployment} from '@icpc/shared';
export function localAddress(address:string,loopback=false){if(!isIPv4(address))return false;const [a,b]=address.split('.').map(Number);return (loopback&&a===127)||a===10||(a===172&&b>=16&&b<=31)||(a===192&&b===168)||(a===169&&b===254);}
export function udpLocator(data:Buffer,address:string,nonce:string,until:number,deploymentId:string):Locator|undefined {
  if(data.length>1024||Date.now()>until||!localAddress(address))return;
  try{const value=JSON.parse(data.toString());if(value.v===1&&value.type==='icpc-manager'&&value.nonce===nonce&&value.deploymentId===deploymentId&&Number.isInteger(value.httpsPort)&&value.httpsPort>0&&value.httpsPort<=65535)return {address,port:value.httpsPort};}catch{}
}
export class Discovery {
  candidates=new Map<string,{id:string;name:string;client:DeploymentClient;expires:number}>();
  private running?:Promise<void>;
  constructor(readonly deployment:PublicDeployment,readonly update:()=>void){}
  list(){for(const [id,c] of this.candidates)if(c.expires<Date.now()){c.client.close();this.candidates.delete(id);}return [...this.candidates.values()].map(({id,name})=>({id,name}));}
  get(id?:string){this.list();const candidate=id?this.candidates.get(id):this.candidates.size===1?[...this.candidates.values()][0]:undefined;if(!candidate)throw new Error('Chưa tìm thấy máy chủ tin cậy. Hãy chọn phòng hoặc thử lại.');return new DeploymentClient(this.deployment,{...candidate.client.locator});}
  search(){return this.running??(this.running=this.attempt().finally(()=>{this.running=undefined;this.update();}));}
  private async attempt(){for(const c of this.candidates.values())c.client.close();this.candidates.clear();const nonce=randomBytes(24).toString('hex'),until=Date.now()+6000,seen=new Set<string>(),pending:Locator[]=[];let active=0;const probes:Promise<unknown>[]=[];
    const drain=()=>{while(active<4&&pending.length){const loc=pending.shift()!;active++;const client=new DeploymentClient(this.deployment,loc);const p=client.probe().then(info=>{const existing=[...this.candidates.values()][0];if(existing){existing.expires=Date.now()+30000;existing.client.close();existing.client=client;existing.name=info.name.slice(0,120);}else{const id=randomUUID();this.candidates.set(id,{id,name:info.name.slice(0,120),client,expires:Date.now()+30000});}this.update();}).catch(()=>client.close()).finally(()=>{active--;drain();});probes.push(p);}};
    const add=(address:string,port:number)=>{const key=`${address}:${port}`;if(Date.now()>until||seen.size>=32||seen.has(key)||!localAddress(address)||!Number.isInteger(port)||port<1||port>65535)return;seen.add(key);pending.push({address,port});drain();};
    const bonjour=new Bonjour({},()=>{});const browser=bonjour.find({type:'icpc-monitor',protocol:'tcp'},service=>{if(service.txt?.v!=='1'||service.txt?.deploymentId!==this.deployment.deploymentId||Buffer.byteLength(JSON.stringify(service.txt))>1024)return;for(const address of service.addresses||[])add(address,service.port);});
    const socket=dgram.createSocket('udp4');socket.on('error',()=>{});socket.on('message',(data,remote)=>{const locator=udpLocator(data,remote.address,nonce,until,this.deployment.deploymentId);if(locator)add(locator.address,locator.port);});
    const broadcasts=new Set<string>();for(const group of Object.values(networkInterfaces()))for(const net of group||[])if(net.family==='IPv4'&&!net.internal&&localAddress(net.address)){const ip=net.address.split('.').map(Number),mask=net.netmask.split('.').map(Number);broadcasts.add(ip.map((v,i)=>v|(~mask[i]&255)).join('.'));}
    await new Promise<void>(resolve=>{socket.bind(0,'0.0.0.0',()=>{socket.setBroadcast(true);resolve();});socket.once('error',()=>resolve());});
    const send=()=>{const data=Buffer.from(JSON.stringify({v:1,type:'icpc-discover',nonce}));for(const address of broadcasts)socket.send(data,47832,address,()=>{});};send();const t1=setTimeout(send,2000),t2=setTimeout(send,4000);await new Promise(r=>setTimeout(r,6000));clearTimeout(t1);clearTimeout(t2);browser.stop();bonjour.destroy();try{socket.close();}catch{}while(active||pending.length){await Promise.allSettled(probes.slice());}
  }
}
