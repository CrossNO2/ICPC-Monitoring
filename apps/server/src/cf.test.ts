import { describe, it, expect } from 'vitest';
import { safeSnapshot, contestRef, CfService } from './cf';
import type { CfStandingsResult, CfSubmission, CfParty, Room } from '@icpc/shared';

function fixture(type:'ICPC'|'IOI'='ICPC') {
  const problem={index:'A',name:'Problem',type:'PROGRAMMING' as const,points:100};
  const contest={id:1,name:'Fixture',type,phase:'CODING' as const,frozen:true,durationSeconds:7200,freezeDurationSeconds:3600,relativeTimeSeconds:4000};
  const party=(name:string,participantType:CfParty['participantType']):CfParty=>({members:[{handle:name}],ghost:false,participantType});
  const parties=[party('official','CONTESTANT'),party('unofficial','OUT_OF_COMPETITION'),party('practice','PRACTICE')];
  const standings:CfStandingsResult={contest,problems:[problem],rows:parties.map((party,i)=>({party,rank:99-i,points:77777,penalty:88888,successfulHackCount:0,unsuccessfulHackCount:0,problemResults:[{points:99999,rejectedAttemptCount:777,type:'PRELIMINARY',bestSubmissionTimeSeconds:4000}]}))};
  const submissions:CfSubmission[]=parties.flatMap((author,i)=>[
    {id:i*2+1,creationTimeSeconds:0,relativeTimeSeconds:100,problem,author,programmingLanguage:'fixture',verdict:'WRONG_ANSWER',passedTestCount:0,timeConsumedMillis:0,memoryConsumedBytes:0,points:0},
    {id:i*2+2,creationTimeSeconds:0,relativeTimeSeconds:4000,problem,author,programmingLanguage:'SECRET_LANGUAGE',verdict:'OK',passedTestCount:98765,timeConsumedMillis:87654,memoryConsumedBytes:76543,points:99999},
  ]);
  return {standings,submissions};
}
describe('server serialized freeze boundary',()=>{
  for(const type of ['ICPC','IOI'] as const)it(`reconstructs ${type} for all participant classes without post-freeze totals`,()=>{
    const {standings,submissions}=fixture(type);
    const result=safeSnapshot(standings,submissions,true);
    expect(result.rows).toHaveLength(3);
    for(const row of result.rows) {expect(row.points).toBe(0);expect(row.cells.A.hasFrozenSubmission).toBe(true);expect(row.cells.A.status).toBe('FROZEN');expect(row.cells.A.rejectedAttemptCount).toBe(1);}
    const serialized=JSON.stringify(result);
    for(const hidden of ['77777','88888','99999','SECRET_LANGUAGE','98765','87654','76543'])expect(serialized).not.toContain(hidden);
    expect(serialized).not.toContain('verdict');expect(result.rows[0].rank).toBe(1);
  });
  it('fails closed when frozen history is incomplete',()=>{const f=fixture();expect(()=>safeSnapshot(f.standings,f.submissions,false)).toThrow('Complete submission history');});
  it('freezes unknown contest elapsed time',()=>{const f=fixture();f.standings.contest.frozen=false;delete f.standings.contest.relativeTimeSeconds;expect(safeSnapshot(f.standings,f.submissions,true).isFrozenView).toBe(true);});
  it('allows canonical CF URLs and rejects arbitrary destinations',()=>{
    expect(contestRef('https://codeforces.com/group/AbCd/contest/123')).toEqual({contestId:123,groupCode:'AbCd'});
    for(const url of ['http://codeforces.com/contest/1','https://codeforces.com.evil/contest/1','https://user@codeforces.com/contest/1','https://codeforces.com:8443/contest/1','https://codeforces.com/contest/1?target=x'])expect(()=>contestRef(url)).toThrow();
  });
  it('deduplicates overlapping refreshes and keeps safe stale cache on failure',async()=>{
    const f=fixture();let calls=0,broken=false;
    const service=new CfService({spacingMs:0,fetch:(async(url:string|URL|Request)=>{calls++;if(broken)throw new Error('fixture network failure');return new Response(JSON.stringify({status:'OK',result:String(url).includes('contest.standings')?f.standings:f.submissions}),{status:200});}) as typeof fetch});
    const room={id:'room',contestUrl:'https://codeforces.com/contest/1'} as Room;
    const [a,b]=await Promise.all([service.refresh(room),service.refresh(room)]);expect(a).toEqual(b);expect(calls).toBe(2);
    broken=true;const stale=await service.refresh(room);expect(stale.snapshot).toEqual(a.snapshot);expect(stale.error).toBeTruthy();
    expect(()=>JSON.stringify(stale)).not.toThrow();
  });
});


describe('stable scoring history and resolver final data',()=>{
  const room={id:'room',contestUrl:'https://codeforces.com/contest/1'} as Room;
  const response=(result:unknown)=>new Response(JSON.stringify({status:'OK',result}),{status:200});
  it('counts duplicate submission IDs once at the serialization boundary',()=>{
    const f=fixture();
    const accepted={...f.submissions[0],id:100,relativeTimeSeconds:200,verdict:'OK' as const};
    const snapshot=safeSnapshot(f.standings,[f.submissions[0],f.submissions[0],accepted],true);
    const row=snapshot.rows.find(r=>r.party.members[0].handle==='official')!;
    expect(row.cells.A.rejectedAttemptCount).toBe(1);
    expect(row.points).toBe(1);expect(row.penalty).toBe(23);
  });
  it('anchors moving offset pages and counts an overlapping wrong answer once',async()=>{
    const f=fixture();const wrong={...f.submissions[0],id:2};
    const accepted={...wrong,id:1,relativeTimeSeconds:200,verdict:'OK' as const};
    const fillers=Array.from({length:999},(_,i)=>({...wrong,id:1001-i,author:{...wrong.author,participantType:'MANAGER' as const}}));
    const first=[...fillers,wrong];let scan=0;
    const service=new CfService({spacingMs:0,fetch:(async(url:string|URL|Request)=>{
      const u=new URL(String(url));if(u.pathname.endsWith('contest.standings'))return response(f.standings);
      if(u.searchParams.get('from')==='1'){
        scan++;return response(scan===1?first:[{...fillers[0],id:1002},...first.slice(0,999)]);
      }
      return response(scan===1?[wrong,accepted]:[fillers[998],wrong,accepted]);
    }) as typeof fetch});
    const result=await service.refresh(room);
    expect(result.error).toBeUndefined();expect(scan).toBe(2);
    const row=result.snapshot!.rows.find(r=>r.party.members[0].handle==='official')!;
    expect(row.cells.A.rejectedAttemptCount).toBe(1);expect(row.penalty).toBe(23);
  });
  it('rejects history when two scans disagree within the anchored window',async()=>{
    const f=fixture();let scan=0;
    const first=Array.from({length:1000},(_,i)=>({...f.submissions[0],id:1001-i}));
    const service=new CfService({spacingMs:0,fetch:(async(url:string|URL|Request)=>{
      const u=new URL(String(url));if(u.pathname.endsWith('contest.standings'))return response(f.standings);
      if(u.searchParams.get('from')==='1'){scan++;return response(first);}
      return response(scan===1?[{...f.submissions[0],id:1}]:[]);
    }) as typeof fetch});
    const result=await service.refresh(room);
    expect(result.snapshot).toBeNull();expect(result.error).toContain('changed during pagination');
    await expect(service.resolver(room)).rejects.toThrow('complete unfrozen authoritative final data');
  });
  it.each([true,undefined])('fails closed for finished authoritative rows without explicit unfreezing (%s)',async frozen=>{
    const f=fixture();f.standings.contest.phase='FINISHED';
    Object.assign(f.standings.contest,{frozen});
    for(const row of f.standings.rows){row.points=0;row.penalty=0;row.problemResults=[{points:0,rejectedAttemptCount:1,type:'FINAL'}];}
    const service=new CfService({spacingMs:0,fetch:(async(url:string|URL|Request)=>response(String(url).includes('contest.standings')?f.standings:f.submissions)) as typeof fetch});
    await expect(service.resolver(room)).rejects.toThrow('complete unfrozen authoritative final data');
  });
  it('uses authoritative final rows only after the contest explicitly unfreezes',async()=>{
    const f=fixture();f.standings.contest.phase='FINISHED';f.standings.contest.frozen=false;
    for(const row of f.standings.rows){row.points=1;row.penalty=86;row.problemResults=[{points:1,rejectedAttemptCount:1,type:'FINAL',bestSubmissionTimeSeconds:4000}];}
    const service=new CfService({spacingMs:0,fetch:(async(url:string|URL|Request)=>response(String(url).includes('contest.standings')?f.standings:f.submissions)) as typeof fetch});
    const result=await service.resolver(room);
    expect(result.frozen.rows[0].points).toBe(0);expect(result.frozen.rows[0].cells.A.hasFrozenSubmission).toBe(true);
    expect(result.final.rows[0].points).toBe(1);expect(result.final.rows[0].cells.A.points).toBe(1);expect(result.final.isFrozenView).toBe(false);
  });
});
