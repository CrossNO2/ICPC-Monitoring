import { createHash, randomBytes } from 'node:crypto';
import type { CfStandingsResult, CfSubmission, ScoreboardSnapshot, BoardRow, StandingsResponse, Room } from '@icpc/shared';
import { computeCellFromSubmissions, rankAndDecorateBoard, recalculateRowTotals, buildLiveScoreboard } from '@icpc/shared/cf/engine/scoringEngine';
import { getFreezeInfo, shouldEnforceFrozenLiveView, extractSanitizedLiveSignals, makeCellKey } from '@icpc/shared/cf/engine/zeroLeakGuard';
import { getPartyKey } from '@icpc/shared/cf/utils/format';

export function contestRef(value:string) {
  const url=new URL(value);
  if(url.protocol!=='https:' || url.hostname!=='codeforces.com' || url.port || url.username || url.password || url.search || url.hash) throw new Error('Use a canonical HTTPS Codeforces contest URL');
  const match=url.pathname.match(/^\/(?:contest|gym)\/(\d+)\/?$/) ?? url.pathname.match(/^\/group\/([a-zA-Z0-9]+)\/contest\/(\d+)\/?$/);
  if(!match) throw new Error('Unsupported contest URL');
  const contestId=Number(match[2]??match[1]);
  if(!Number.isSafeInteger(contestId)||contestId<=0) throw new Error('Invalid contest ID');
  return {contestId,...(match[2]?{groupCode:match[1]}:{})};
}

/** Each submission contributes at most once, including callers outside paginated refresh. */
function uniqueSubmissions(submissions:CfSubmission[]):CfSubmission[] {
  const unique=new Map<number,CfSubmission>();
  for(const submission of submissions) {
    if(!Number.isSafeInteger(submission.id)||submission.id<=0)throw new Error('Invalid contest submission ID');
    unique.set(submission.id,submission);
  }
  return [...unique.values()];
}

/** The only live serialization boundary: totals and ranks are rebuilt from history for every participant class. */
export function safeSnapshot(standings:CfStandingsResult, submissions:CfSubmission[], complete:boolean, forceFrozen=false):ScoreboardSnapshot {
  submissions=uniqueSubmissions(submissions);
  const {contest,problems}=standings;
  if(contest.type!=='ICPC' && contest.type!=='IOI') throw new Error('Only ICPC and IOI contests are supported');
  const info=getFreezeInfo(contest);
  const frozen=forceFrozen || shouldEnforceFrozenLiveView(contest);
  if(frozen && (!complete || info.freezeStartSeconds===null)) throw new Error('Complete submission history is required for frozen standings');
  // Explicit whitelist prevents unexpected upstream metadata from carrying hidden information.
  const safeContest={id:contest.id,name:contest.name,type:contest.type,phase:contest.phase,frozen,
    durationSeconds:contest.durationSeconds,freezeDurationSeconds:contest.freezeDurationSeconds,
    startTimeSeconds:contest.startTimeSeconds,relativeTimeSeconds:contest.relativeTimeSeconds};
  if(!frozen) {
    const board=buildLiveScoreboard({...standings,contest:safeContest},contest.type,extractSanitizedLiveSignals(contest,submissions),true);
    return JSON.parse(JSON.stringify(board));
  }
  const parties=new Map(standings.rows.filter(r=>r.party.participantType!=='MANAGER').map(r=>[getPartyKey(r.party),r.party]));
  const byCell=new Map<string,CfSubmission[]>();
  const pending=new Set<string>();
  for(const submission of submissions) {
    if(submission.author.participantType==='MANAGER') continue;
    if(submission.relativeTimeSeconds<0 || submission.relativeTimeSeconds>contest.durationSeconds) continue;
    const key=getPartyKey(submission.author);
    parties.set(key,submission.author);
    const cellKey=makeCellKey(key,submission.problem.index);
    if(submission.relativeTimeSeconds >= info.freezeStartSeconds!) {pending.add(cellKey);continue;}
    const list=byCell.get(cellKey)??[];list.push(submission);byCell.set(cellKey,list);
  }
  const rows:BoardRow[]=[];
  for(const [partyKey,party] of parties) {
    const row:BoardRow={partyKey,party:{contestId:party.contestId,members:party.members.map(m=>({handle:m.handle,name:m.name})),participantType:party.participantType,teamId:party.teamId,teamName:party.teamName,ghost:party.ghost},rank:null,isOfficial:party.participantType==='CONTESTANT',points:0,penalty:0,cells:{}};
    for(const problem of problems) {
      const key=makeCellKey(partyKey,problem.index);
      const cell=computeCellFromSubmissions((byCell.get(key)??[]).sort((a,b)=>a.relativeTimeSeconds-b.relativeTimeSeconds||a.id-b.id),problem,contest.type);
      if(pending.has(key) && !cell.isFullScore) {cell.status='FROZEN';cell.hasFrozenSubmission=true;}
      row.cells[problem.index]=cell;
    }
    recalculateRowTotals(row,problems,contest.type);rows.push(row);
  }
  const decorated=rankAndDecorateBoard(rows,problems,contest.type);
  return {contest:safeContest,contestType:contest.type,problems:problems.map(p=>({contestId:p.contestId,index:p.index,name:p.name,type:p.type,points:p.points})),...decorated,isFrozenView:true,...info};
}

export class CfService {
  private queue:Promise<unknown>=Promise.resolve();
  private queued=0;
  private nextRequest=0;
  private cache=new Map<string,StandingsResponse>();
  private raw=new Map<string,{standings:CfStandingsResult;submissions:CfSubmission[];complete:boolean}>();
  private inflight=new Map<string,Promise<StandingsResponse>>();
  private generations=new Map<string,number>();
  constructor(private options:{key?:string;secret?:string;fetch?:typeof fetch;spacingMs?:number}={}){}
  get(roomId:string):StandingsResponse {return this.cache.get(roomId)??{snapshot:null,updatedAt:null};}
  invalidate(roomId:string) {this.cache.delete(roomId);this.raw.delete(roomId);this.inflight.delete(roomId);this.generations.set(roomId,(this.generations.get(roomId)??0)+1);}
  private request<T>(method:'contest.standings'|'contest.status',params:Record<string,string|number|boolean>):Promise<T> {
    if(this.queued>=100) return Promise.reject(new Error('Contest API queue is full'));
    this.queued++;
    const task=this.queue.then(async()=>{
      let lastError:unknown;
      for(let attempt=0;attempt<3;attempt++) {
        await new Promise(resolve=>setTimeout(resolve,Math.max(0,this.nextRequest-Date.now())));
        this.nextRequest=Date.now()+(this.options.spacingMs??2100)*(attempt+1);
        const pairs:Record<string,string>={};
        for(const [key,value] of Object.entries(params)) pairs[key]=String(value);
        if(this.options.key && this.options.secret) {
          pairs.apiKey=this.options.key;pairs.time=String(Math.floor(Date.now()/1000));
          const sorted=Object.entries(pairs).sort(([a],[b])=>a<b?-1:a>b?1:0);
          const rand=randomBytes(3).toString('hex');
          pairs.apiSig=rand+createHash('sha512').update(`${rand}/${method}?${sorted.map(([k,v])=>`${k}=${v}`).join('&')}#${this.options.secret}`).digest('hex');
        }
        try {
          const response=await (this.options.fetch??fetch)(`https://codeforces.com/api/${method}?${new URLSearchParams(pairs)}`,{signal:AbortSignal.timeout(10000),redirect:'error'});
          if(!response.ok) throw new Error('Codeforces API unavailable');
          const body=await response.json() as {status:string;result:T};
          if(body.status!=='OK') throw new Error('Codeforces API rejected the request; check contest access and server credentials');
          return body.result;
        } catch(error) {lastError=error;}
      }
      throw lastError;
    });
    this.queue=task.catch(()=>undefined).finally(()=>{this.queued--;});
    return task;
  }
  refresh(room:Room):Promise<StandingsResponse> {
    const existing=this.inflight.get(room.id);if(existing)return existing;
    const generation=this.generations.get(room.id)??0;
    const task=this.load(room,generation).finally(()=>{if(this.inflight.get(room.id)===task)this.inflight.delete(room.id);});this.inflight.set(room.id,task);return task;
  }
  private async load(room:Room,generation:number):Promise<StandingsResponse> {
    try {
      const ref=contestRef(room.contestUrl);
      let standings:CfStandingsResult|undefined;
      let standingsComplete=false;
      for(let page=0;page<10;page++) {
        const chunk=await this.request<CfStandingsResult>('contest.standings',{...ref,from:page*500+1,count:500,showUnofficial:true});
        if(!chunk || !Array.isArray(chunk.rows) || !Array.isArray(chunk.problems) || !chunk.contest) throw new Error('Invalid contest standings');
        if(!standings) standings={...chunk,rows:[]};
        standings.rows.push(...chunk.rows);
        if(chunk.rows.length<500){standingsComplete=true;break;}
      }
      if(!standings || !standingsComplete) throw new Error('Standings exceed bounded pagination; data incomplete');
      const scan=async(anchor?:number)=>{
        const collected:CfSubmission[]=[];let complete=false;let pages=0;
        for(;pages<20;pages++) {
          const chunk=await this.request<CfSubmission[]>('contest.status',{...ref,from:pages*1000+1,count:1000});
          if(!Array.isArray(chunk))throw new Error('Invalid contest submission data');
          collected.push(...uniqueSubmissions(chunk));
          if(chunk.length<1000){complete=true;pages++;break;}
        }
        return {submissions:uniqueSubmissions(collected).filter(s=>anchor===undefined||s.id<=anchor),complete,pages};
      };
      let history=await scan();
      // Offset pages can shift while new submissions arrive. Compare two complete scans
      // below the first scan's fixed newest ID before trusting multi-page history.
      if(history.pages>1) {
        const anchor=Math.max(...history.submissions.map(s=>s.id));
        const verified=await scan(anchor);
        const ids=new Set(history.submissions.map(s=>s.id));
        if(!history.complete||!verified.complete||ids.size!==verified.submissions.length||verified.submissions.some(s=>!ids.has(s.id))) {
          throw new Error('Submission history changed during pagination; retry refresh');
        }
        history=verified;
      }
      const {submissions,complete}=history;
      // Catch a freeze transition during the bounded API sequence using current server time.
      if(standings.contest.startTimeSeconds) standings.contest.relativeTimeSeconds=Math.max(standings.contest.relativeTimeSeconds??0,Math.floor(Date.now()/1000)-standings.contest.startTimeSeconds);
      const snapshot=safeSnapshot(standings,submissions,complete);
      if((this.generations.get(room.id)??0)!==generation)return this.get(room.id);
      this.raw.set(room.id,{standings,submissions,complete});
      const result={snapshot,updatedAt:new Date().toISOString(),...(!complete?{error:'Submission history incomplete; resolver unavailable'}:{})};
      this.cache.set(room.id,result);return result;
    } catch(error) {
      if((this.generations.get(room.id)??0)!==generation)return this.get(room.id);
      const result={...this.get(room.id),error:error instanceof Error?error.message:'Contest refresh failed'};
      this.cache.set(room.id,result);return result;
    }
  }
  async resolver(room:Room) {
    await this.refresh(room);
    const raw=this.raw.get(room.id);
    if(this.get(room.id).error || !raw || !raw.complete || raw.standings.contest.phase!=='FINISHED' || raw.standings.contest.frozen!==false || !getFreezeInfo(raw.standings.contest).hasFreezeConfig) throw new Error('Resolver requires a finished contest with complete unfrozen authoritative final data and freeze configuration');
    return {frozen:safeSnapshot(raw.standings,raw.submissions,true,true),final:safeSnapshot(raw.standings,raw.submissions,true)};
  }
}
