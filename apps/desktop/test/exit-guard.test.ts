import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ExitGuard} from '../src/exit-guard';
import {managerRequest} from '../src/manager-policy';

test('normal close/logout waits for a six-digit one-time approval and invalid code can retry',async()=>{
  for(const action of ['quit','logout'] as const){
    const guard=new ExitGuard();guard.begin(action);let attempts=0;
    await assert.rejects(guard.submit('123',async()=>{attempts++;},()=>false),/6/);
    await assert.rejects(guard.submit('123456',async()=>{attempts++;throw new Error('invalid');},()=>false),/không hợp lệ/);
    assert.equal(guard.action,action);assert.equal(guard.busy,false);assert.equal(guard.unreachable,false);
    assert.equal(await guard.submit('654321',async()=>{attempts++;},()=>false),action);
    assert.equal(guard.action,undefined);assert.equal(attempts,2);
  }
});
test('unreachable verification keeps the app open, enables emergency option, and allows retry or cancellation',async()=>{
  const guard=new ExitGuard();guard.begin('quit');
  await assert.rejects(guard.submit('123456',async()=>{throw new Error('network');},()=>true),/khẩn cấp/);
  assert.equal(guard.action,'quit');assert.equal(guard.unreachable,true);
  guard.cancel();assert.equal(guard.action,undefined);assert.equal(guard.unreachable,false);
});
test('cancel/session expiry invalidates in-flight approval and duplicate submit cannot approve twice',async()=>{
  const guard=new ExitGuard();guard.begin('quit');let finish=()=>{};
  const pending=guard.submit('123456',()=>new Promise<void>(resolve=>{finish=resolve;}),()=>false);
  await assert.rejects(guard.submit('123456',async()=>{},()=>false));
  guard.cancel();guard.begin('logout');finish();
  assert.equal(await pending,undefined);assert.equal(guard.action,'logout');
});
test('manager bridge permits only the exact admin exit-code POST route',()=>{
  assert.equal(managerRequest({method:'POST',path:'/api/admin/students/123-abc/exit-code'}).path,'/api/admin/students/123-abc/exit-code');
  for(const input of [{method:'GET',path:'/api/admin/students/123-abc/exit-code'},{method:'POST',path:'/api/admin/students/123-abc/exit-code/other'},{method:'POST',path:'/api/student/exit'}])assert.throws(()=>managerRequest(input));
});
