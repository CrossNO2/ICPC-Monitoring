import { Bonjour } from 'bonjour-service';
import { createSocket } from 'node:dgram';
import { isIP } from 'node:net';
import type { PublicDeployment } from '@icpc/shared';
function localAddress(address:string){if(isIP(address)!==4)return false;const [a,b]=address.split('.').map(Number);return a===10||a===127||(a===172&&b>=16&&b<=31)||(a===192&&b===168)||(a===169&&b===254);}
export async function publishHost(deployment:PublicDeployment,httpsPort:number) {
  const bonjour=new Bonjour(undefined,()=>{});
  const service=bonjour.publish({name:`${deployment.displayName} ${deployment.deploymentId.slice(0,8)}`,type:'icpc-monitor',protocol:'tcp',port:httpsPort,txt:{v:'1',deploymentId:deployment.deploymentId,name:deployment.displayName}});
  service.on('error',()=>{});
  const socket=createSocket({type:'udp4',reuseAddr:true});
  const budgets=new Map<string,{at:number;count:number}>();let globalAt=Date.now(),globalCount=0;
  socket.on('error',()=>{});
  socket.on('message',(data,remote)=>{
    if(data.length>1024||!localAddress(remote.address))return;
    const at=Date.now();if(at-globalAt>1000){globalAt=at;globalCount=0;}if(++globalCount>100)return;
    for(const [key,v] of budgets)if(at-v.at>6000)budgets.delete(key);
    if(budgets.size>512)return;
    const budget=budgets.get(remote.address)??{at,count:0};if(++budget.count>6)return;budgets.set(remote.address,budget);
    try{const request=JSON.parse(data.toString());if(request.v!==1||request.type!=='icpc-discover'||typeof request.nonce!=='string'||!/^[a-zA-Z0-9_-]{16,128}$/.test(request.nonce))return;
      const reply=Buffer.from(JSON.stringify({v:1,type:'icpc-manager',nonce:request.nonce,deploymentId:deployment.deploymentId,name:deployment.displayName,httpsPort}));if(reply.length<=1024)socket.send(reply,remote.port,remote.address,()=>{});
    }catch{/* Ignore malformed unauthenticated locator messages. */}
  });
  await new Promise<void>(resolve=>{socket.once('listening',resolve);socket.once('error',()=>resolve());socket.bind(47832,'0.0.0.0');});
  return async()=>{await new Promise<void>(resolve=>service.stop(()=>resolve()));bonjour.destroy();try{socket.close();}catch{/* Socket may have failed to bind. */}};
}
