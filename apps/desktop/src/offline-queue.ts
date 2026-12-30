import {join} from 'node:path';
import {readFile} from 'node:fs/promises';
import type {MonitoringEvent} from '@icpc/shared';
export type QueuedEvent=MonitoringEvent & {studentId:string};
export function deploymentQueuePath(profile:string,deploymentId:string){
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(deploymentId))throw new Error('Invalid deployment queue identity');
  return join(profile,`events-v2-${deploymentId.toLowerCase()}.json`);
}
export async function readDeploymentQueue(profile:string,deploymentId:string):Promise<QueuedEvent[]>{
  // Legacy events-v1.json has no deployment identity and must never be replayed.
  try{const stored:unknown=JSON.parse(await readFile(deploymentQueuePath(profile,deploymentId),'utf8'));return Array.isArray(stored)?stored.filter(e=>e&&typeof e.id==='string'&&typeof e.studentId==='string'&&typeof e.kind==='string'&&typeof e.at==='string').slice(-1000):[];}catch{return [];}
}
export function acknowledgeQueue(queue:QueuedEvent[],studentId:string,acceptedIds:string[]){const accepted=new Set(acceptedIds);return queue.filter(e=>e.studentId!==studentId||!accepted.has(e.id));}
