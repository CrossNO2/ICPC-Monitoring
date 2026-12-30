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
