import { createHash, randomInt, timingSafeEqual } from 'node:crypto';

const lifetimeMs=5*60*1000;
const maxAttempts=5;
type ExitCode={hash:Buffer;expiresAt:number;attempts:number};

// Codes are deliberately ephemeral: restarting the server revokes outstanding codes.
export class ExitCodes {
  private readonly codes=new Map<string,ExitCode>();
  private hash(studentId:string,code:string) {return createHash('sha256').update(`${studentId}:${code}`).digest();}
  issue(studentId:string) {
    this.sweep();
    let code:string;
    do {code=randomInt(0,1000000).toString().padStart(6,'0');}
    while(this.codes.get(studentId)?.hash.equals(this.hash(studentId,code)));
    const expiresAt=Date.now()+lifetimeMs;
    this.codes.set(studentId,{hash:this.hash(studentId,code),expiresAt,attempts:0});
    return {code,expiresAt:new Date(expiresAt).toISOString()};
  }
  consume(studentId:string,code:string):'accepted'|'invalid'|'locked' {
    const entry=this.codes.get(studentId);
    if(!entry)return 'invalid';
    if(entry.expiresAt<=Date.now()){this.codes.delete(studentId);return 'invalid';}
    if(entry.attempts>=maxAttempts)return 'locked';
    if(!timingSafeEqual(entry.hash,this.hash(studentId,code))){entry.attempts++;return entry.attempts>=maxAttempts?'locked':'invalid';}
    // Consume synchronously before any asynchronous audit write to prevent concurrent reuse.
    this.codes.delete(studentId);
    return 'accepted';
  }
  sweep() {for(const [studentId,entry]of this.codes)if(entry.expiresAt<=Date.now())this.codes.delete(studentId);}
}
