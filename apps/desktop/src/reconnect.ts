export class ReconnectSupervisor {
  private timer?:NodeJS.Timeout;private stopped=true;private attemptNumber=0;private epoch=0;
  constructor(readonly attempt:(epoch:()=>boolean)=>Promise<void>,readonly status:(nextRetryAt:number)=>void){}
  start(){this.stop();this.stopped=false;this.attemptNumber=0;const epoch=this.epoch;void this.run(epoch);}
  stop(){this.stopped=true;this.epoch++;if(this.timer)clearTimeout(this.timer);this.timer=undefined;}
  private async run(epoch:number){let alive=true;const current=()=>alive&&!this.stopped&&epoch===this.epoch;try{await this.attempt(current);}catch{}if(!current())return;alive=false;const delay=Math.min(30000,1000*2**Math.min(this.attemptNumber++,5))*(0.75+Math.random()*0.5);this.status(Date.now()+delay);this.timer=setTimeout(()=>void this.run(epoch),delay);}
}
