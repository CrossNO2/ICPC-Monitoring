import { attachHostPort, type HostPort } from './host';
const parent=(process as NodeJS.Process & {parentPort?:HostPort}).parentPort;
if(!parent)throw new Error('Host must be started by its desktop parent');
const stop=attachHostPort({on:(event,listener)=>parent.on(event,listener),postMessage:message=>{parent.postMessage(message);if((message as {type?:string}).type==='stopped')setImmediate(()=>process.exit(0));}});
for(const signal of ['SIGINT','SIGTERM'] as const)process.on(signal,()=>{void stop().finally(()=>process.exit(0));});
