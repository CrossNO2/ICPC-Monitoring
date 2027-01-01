import {allowedNavigation} from './policy';

export interface ContestConfiguration {contestUrl:string;allowedHosts:readonly string[]}
export interface ContestPage {
  getURL():string;
  loadURL(url:string):Promise<unknown>;
  stop():void;
}
export const invalidContestPolicy='Không thể mở trang thi vì cấu hình địa chỉ và danh sách trang được phép không khớp. Hãy yêu cầu giám thị sửa cấu hình phòng thi.';

/** One controller per browser view, independent of monitoring reconnects. */
export class ContestNavigation {
  private target:string|undefined;
  private suspended=false;
  apply(room:ContestConfiguration,page:ContestPage,onFailure:()=>void):{visible:boolean;error?:string;changed:boolean} {
    const hosts=room.allowedHosts.length?room.allowedHosts:['codeforces.com'];
    if(!allowedNavigation(room.contestUrl,hosts)){
      page.stop();this.suspended=true;
      return {visible:false,error:invalidContestPolicy,changed:false};
    }
    const current=page.getURL(),changed=this.target!==undefined&&this.target!==room.contestUrl;
    const navigate=this.target===undefined||changed||this.suspended||
      (!!current&&current!=='about:blank'&&!allowedNavigation(current,hosts));
    this.suspended=false;
    if(navigate){
      this.target=room.contestUrl;
      const target=room.contestUrl;
      void page.loadURL(target).catch(()=>{if(this.target===target){this.target=undefined;onFailure();}});
    }
    return {visible:true,changed};
  }
}
