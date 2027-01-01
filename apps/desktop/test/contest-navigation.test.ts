import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ContestNavigation,invalidContestPolicy} from '../src/contest-navigation';

function fixture(){
  const navigation=new ContestNavigation(),loads:string[]=[];
  let current='',stops=0;
  const page={getURL:()=>current,loadURL:async(url:string)=>{loads.push(url);current=url;},stop:()=>{stops++;}};
  const room={contestUrl:'https://codeforces.com/contest/123',allowedHosts:['codeforces.com']};
  return {navigation,page,room,loads,navigate:(url:string)=>{current=url;},stops:()=>stops};
}
test('login ready, reconnect and room metadata preserve the active problem or submission',()=>{
  const f=fixture(),apply=(room=f.room)=>f.navigation.apply(room,f.page,()=>assert.fail('load failed'));
  apply();apply();
  f.navigate('https://codeforces.com/contest/123/submit');
  apply();apply({...f.room,name:'Renamed',allowedApps:['code.exe']} as typeof f.room);
  assert.deepEqual(f.loads,[f.room.contestUrl]);
  assert.equal(f.page.getURL(),'https://codeforces.com/contest/123/submit');
});
test('a real contest change loads once and signals a visible transition',()=>{
  const f=fixture();f.navigation.apply(f.room,f.page,()=>{});
  const next={...f.room,contestUrl:'https://codeforces.com/contest/456'};
  assert.equal(f.navigation.apply(next,f.page,()=>{}).changed,true);
  assert.equal(f.navigation.apply(next,f.page,()=>{}).changed,false);
  assert.deepEqual(f.loads,[f.room.contestUrl,next.contestUrl]);
});
test('a failed initial page can retry on the next configuration snapshot',async()=>{
  const f=fixture();let attempts=0,failures=0;
  const page={...f.page,loadURL:async(url:string)=>{if(++attempts===1)throw new Error('offline');await f.page.loadURL(url);}};
  f.navigation.apply(f.room,page,()=>{failures++;});
  await Promise.resolve();
  f.navigation.apply(f.room,page,()=>{failures++;});
  assert.equal(attempts,2);assert.equal(failures,1);assert.equal(f.page.getURL(),f.room.contestUrl);
});
test('tightened policy evicts a now forbidden page while retaining an allowed page',()=>{
  const f=fixture();f.navigation.apply({...f.room,allowedHosts:['codeforces.com','example.org']},f.page,()=>{});
  f.navigate('https://example.org/work');
  f.navigation.apply(f.room,f.page,()=>{});
  assert.equal(f.page.getURL(),f.room.contestUrl);assert.equal(f.loads.length,2);
  f.navigate('https://codeforces.com/contest/123/problem/A');
  f.navigation.apply(f.room,f.page,()=>{});assert.equal(f.loads.length,2);
});
test('inconsistent policy stops and hides initial or stale content, reports recovery, then opens repaired room',()=>{
  for(const initial of [true,false]){
    const f=fixture();if(!initial)f.navigation.apply(f.room,f.page,()=>{});
    const before=f.loads.length;
    const invalid={...f.room,contestUrl:'https://codeforces.com/contest/456',allowedHosts:['example.org']};
    assert.deepEqual(f.navigation.apply(invalid,f.page,()=>{}),{visible:false,error:invalidContestPolicy,changed:false});
    assert.equal(f.loads.length,before);assert.equal(f.stops(),1);
    const repaired={...invalid,allowedHosts:['codeforces.com']};
    assert.equal(f.navigation.apply(repaired,f.page,()=>{}).visible,true);
    assert.equal(f.page.getURL(),repaired.contestUrl);assert.equal(f.loads.length,before+1);
  }
});
