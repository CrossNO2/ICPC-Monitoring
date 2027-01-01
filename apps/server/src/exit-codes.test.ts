import { expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ExitCodes } from './exit-codes';
import { createApplication } from './app';

it('expires exit codes after five minutes and limits incorrect attempts until replacement',()=>{
  const clock=vi.spyOn(Date,'now').mockReturnValue(1800000000000);
  try {
    const codes=new ExitCodes();const first=codes.issue('student');
    expect(first.code).toMatch(/^\d{6}$/);
    expect(Date.parse(first.expiresAt)).toBe(Date.now()+300000);
    clock.mockReturnValue(Date.now()+300000);
    expect(codes.consume('student',first.code)).toBe('invalid');
    const current=codes.issue('student');const wrong=current.code==='000000'?'000001':'000000';
    for(let attempt=0;attempt<4;attempt++)expect(codes.consume('student',wrong)).toBe('invalid');
    expect(codes.consume('student',wrong)).toBe('locked');
    expect(codes.consume('student',current.code)).toBe('locked');
    const replacement=codes.issue('student');expect(replacement.code).not.toBe(current.code);
    expect(codes.consume('student',replacement.code)).toBe('accepted');
    expect(codes.consume('student',replacement.code)).toBe('invalid');
  } finally {clock.mockRestore();}
});

it('authorizes per-student one-use exit codes, audits without storing the PIN, and preserves sessions',async()=>{
  const dataDir=await mkdtemp(join(tmpdir(),'icpc-exit-'));
  const instance=await createApplication({dataDir,adminPassword:'test-only-secret'});
  try {
    await new Promise<void>(done=>instance.server.listen(0,'127.0.0.1',done));
    const base=`http://127.0.0.1:${(instance.server.address() as {port:number}).port}/api`;
    async function post(path:string,body:unknown,token?:string) {return fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:JSON.stringify(body)});}
    const admin=await (await post('/auth/login',{username:'admin',password:'test-only-secret'})).json() as {token:string};
    const room=await (await post('/rooms',{name:'Exit Fixture',contestUrl:'https://codeforces.com/contest/1',startAt:'2026-01-01T00:00:00.000Z',endAt:'2026-01-02T00:00:00.000Z',allowedHosts:['codeforces.com'],allowedApps:[]},admin.token)).json() as {id:string};
    const roster=await (await post(`/rooms/${room.id}/roster`,{students:[{displayName:'First'},{displayName:'Second'}]},admin.token)).json() as {students:{id:string;username:string}[]};
    const students=await Promise.all(roster.students.map(async student=>({...student,...await (await post('/auth/login',{username:student.username,password:'123'})).json() as {token:string}})));
    const issuePath=`/admin/students/${students[0].id}/exit-code`;
    expect((await post(issuePath,{})).status).toBe(401);
    expect((await post(issuePath,{},students[0].token)).status).toBe(403);
    expect((await post(`/admin/students/${randomUUID()}/exit-code`,{},admin.token)).status).toBe(404);
    expect((await post('/admin/students/invalid/exit-code',{},admin.token)).status).toBe(400);
    const original=await (await post(issuePath,{},admin.token)).json() as {code:string;expiresAt:string};
    expect(original.code).toMatch(/^\d{6}$/);expect(Date.parse(original.expiresAt)-Date.now()).toBeGreaterThan(290000);
    const current=await (await post(issuePath,{},admin.token)).json() as {code:string;expiresAt:string};
    expect(current.code).not.toBe(original.code);
    expect((await post('/student/exit',{code:original.code},students[0].token)).status).toBe(400);
    expect((await post('/student/exit',{code:current.code},students[1].token)).status).toBe(400);
    expect((await post('/student/exit',{code:current.code},admin.token)).status).toBe(403);
    for(const code of [123456,'12345','1234567','abcdef'])expect((await post('/student/exit',{code},students[0].token)).status).toBe(400);
    const attempts=await Promise.all([post('/student/exit',{code:current.code},students[0].token),post('/student/exit',{code:current.code},students[0].token)]);
    expect(attempts.map(response=>response.status).sort()).toEqual([200,400]);
    const success=attempts.find(response=>response.status===200)!;expect(await success.json()).toEqual({ok:true});
    const me=await fetch(base+'/auth/me',{headers:{Authorization:`Bearer ${students[0].token}`}});
    expect(me.status).toBe(200);
    expect(instance.store.state.audit.filter(entry=>entry.action==='student.exit')).toEqual([expect.objectContaining({actorId:students[0].id,targetId:students[0].id,details:{}})]);
    const serialized=await readFile(join(dataDir,'state.json'),'utf8');
    expect(serialized).not.toContain(`"code":"${current.code}"`);
    expect(serialized).not.toContain('exitCodes');
    expect((await post('/auth/logout',{},students[0].token)).status).toBe(200);
    expect((await fetch(base+'/auth/me',{headers:{Authorization:`Bearer ${students[0].token}`}})).status).toBe(401);
  } finally {await instance.close();await rm(dataDir,{recursive:true,force:true});}
});
