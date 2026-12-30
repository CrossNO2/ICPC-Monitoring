import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {deploymentQueuePath,readDeploymentQueue,acknowledgeQueue} from '../src/offline-queue';
test('deployments retaining the same migrated student UUID never share offline events; same deployment restart retains and acknowledges only its own events',async()=>{
  const profile=await mkdtemp(join(tmpdir(),'icpc-queue-isolation-')),a=randomUUID(),b=randomUUID(),studentId=randomUUID();
  const event={id:randomUUID(),studentId,kind:'client.offline',at:new Date().toISOString(),details:{private:'deployment A'}};
  try{
    const legacy=JSON.stringify([event]);await writeFile(join(profile,'events-v1.json'),legacy);
    assert.deepEqual(await readDeploymentQueue(profile,a),[]);assert.deepEqual(await readDeploymentQueue(profile,b),[]);
    await writeFile(deploymentQueuePath(profile,a),JSON.stringify([event]));
    assert.deepEqual(await readDeploymentQueue(profile,a),[event]);assert.deepEqual(await readDeploymentQueue(profile,b),[]);
    const other={...event,id:randomUUID(),studentId:randomUUID()};const restored=await readDeploymentQueue(profile,a);
    assert.deepEqual(acknowledgeQueue([...restored,other],studentId,[]),[event,other]);
    const acknowledged=acknowledgeQueue([...restored,other],studentId,[event.id,event.id]);assert.deepEqual(acknowledged,[other]);
    await writeFile(deploymentQueuePath(profile,a),JSON.stringify(acknowledged));assert.deepEqual(await readDeploymentQueue(profile,a),[other]);assert.deepEqual(await readDeploymentQueue(profile,b),[]);
    assert.equal(await readFile(join(profile,'events-v1.json'),'utf8'),legacy);
    assert.throws(()=>deploymentQueuePath(profile,'../other'));
  }finally{await rm(profile,{recursive:true,force:true});}
});
