import { it, expect } from 'vitest';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store, hashPassword, checkPassword, publicUser } from './store';

it('uses salted scrypt and never returns stored password fields',async()=>{
  const first=await hashPassword('123'),second=await hashPassword('123');expect(first).not.toBe(second);expect(await checkPassword('123',first)).toBe(true);expect(await checkPassword('wrong',first)).toBe(false);
  expect(publicUser({id:'1',username:'student',displayName:'Student',role:'student',passwordHash:first})).not.toHaveProperty('passwordHash');
});
it('serializes durable transactions and rolls back failed mutations',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'icpc-store-'));
  try {
    const store=new Store(directory);await store.init('admin','test-only-secret');
    await Promise.all(Array.from({length:10},(_,i)=>store.mutate(state=>state.audit.push({id:String(i),at:new Date().toISOString(),actorId:'fixture',action:'test',details:{}}))));
    await expect(store.mutate(state=>{state.audit=[];throw new Error('rollback');})).rejects.toThrow('rollback');expect(store.state.audit).toHaveLength(10);
    const disk=JSON.parse(await readFile(join(directory,'state.json'),'utf8'));expect(disk.audit).toHaveLength(10);
    const restarted=new Store(directory);await restarted.init('admin','test-only-secret');expect(restarted.state.audit).toHaveLength(10);
  } finally {await rm(directory,{recursive:true,force:true});}
});
