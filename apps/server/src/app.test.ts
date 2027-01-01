import { it, expect } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from './app';

it('starts the first-frame timeout at consent even after a long pending request',async()=>{
  const dataDir=await mkdtemp(join(tmpdir(),'icpc-consent-'));
  const instance=await createApplication({dataDir,adminPassword:'test-only-secret'});
  try {
    await new Promise<void>(done=>instance.server.listen(0,'127.0.0.1',done));
    const address=instance.server.address() as {port:number};const base=`http://127.0.0.1:${address.port}/api`;
    async function api(path:string,body:unknown,token?:string){return fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:JSON.stringify(body)});}
    const admin=await (await api('/auth/login',{username:'admin',password:'test-only-secret'})).json() as {token:string};
    const room=await (await api('/rooms',{name:'Fixture',contestUrl:'https://codeforces.com/contest/1',startAt:'2026-01-01T00:00:00.000Z',endAt:'2026-01-02T00:00:00.000Z',allowedHosts:['codeforces.com'],allowedApps:[]},admin.token)).json() as {id:string};
    const roster=await (await api(`/rooms/${room.id}/roster`,{students:[{displayName:'Fixture Student'}]},admin.token)).json() as {students:{id:string;username:string}[]};
    const learner=await (await api('/auth/login',{username:roster.students[0].username,password:'123'})).json() as {token:string};
    await api('/student/heartbeat',{platform:'fixture',appVersion:'test',capabilities:[]},learner.token);
    const request=await (await api('/screen/requests',{studentId:roster.students[0].id},admin.token)).json() as {id:string};
    instance.screens.get(request.id)!.createdAt=new Date(Date.now()-20000).toISOString();
    expect((await api(`/screen/${request.id}/respond`,{accepted:true},learner.token)).status).toBe(200);
    await instance.sweep();expect(instance.screens.get(request.id)?.status).toBe('active');
    const jpeg=Buffer.from([0xff,0xd8,0xff,0xc0,0,8,8,0,1,0,1,1,0xff,0xd9]).toString('base64');
    expect((await api(`/screen/${request.id}/frame`,{capturedAt:new Date().toISOString(),jpeg},learner.token)).status).toBe(200);
  } finally {await instance.close();await rm(dataDir,{recursive:true,force:true});}
});


it('requires the canonical contest host on room create and update',async()=>{
  const dataDir=await mkdtemp(join(tmpdir(),'icpc-room-host-'));
  const instance=await createApplication({dataDir,adminPassword:'test-only-secret'});
  try {
    await new Promise<void>(done=>instance.server.listen(0,'127.0.0.1',done));
    const base=`http://127.0.0.1:${(instance.server.address() as {port:number}).port}/api`;
    const login=await fetch(base+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'test-only-secret'})});
    const {token}=await login.json() as {token:string};
    const headers={'Content-Type':'application/json',Authorization:`Bearer ${token}`};
    const input={name:'Fixture',contestUrl:'https://codeforces.com/contest/1',startAt:'2026-01-01T00:00:00.000Z',endAt:'2026-01-02T00:00:00.000Z',allowedHosts:['codeforces.com'],allowedApps:[]};
    for(const allowedHosts of [[],['example.com'],['www.codeforces.com']]) {
      const rejected=await fetch(base+'/rooms',{method:'POST',headers,body:JSON.stringify({...input,allowedHosts})});
      expect(rejected.status).toBe(400);expect((await rejected.json()).error.code).toBe('VALIDATION');
    }
    const created=await fetch(base+'/rooms',{method:'POST',headers,body:JSON.stringify(input)});
    expect(created.status).toBe(201);const room=await created.json() as {id:string};
    expect((await fetch(base+'/rooms/'+room.id,{method:'PATCH',headers,body:JSON.stringify({allowedHosts:['example.com']})})).status).toBe(400);
    expect(instance.store.state.rooms[0].allowedHosts).toEqual(['codeforces.com']);
    expect((await fetch(base+'/rooms/'+room.id,{method:'PATCH',headers,body:JSON.stringify({name:'Updated'})})).status).toBe(200);
  } finally {await instance.close();await rm(dataDir,{recursive:true,force:true});}
});
