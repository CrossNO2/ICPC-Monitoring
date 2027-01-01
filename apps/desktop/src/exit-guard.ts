export class ExitGuard {
  action:'quit'|'logout'|undefined;
  busy=false;
  unreachable=false;
  private epoch=0;
  begin(action:'quit'|'logout'){if(!this.action)this.action=action;}
  cancel(){this.epoch++;this.action=undefined;this.busy=false;this.unreachable=false;}
  async submit(code:unknown,verify:(code:string)=>Promise<void>,networkFailure:(error:unknown)=>boolean):Promise<'quit'|'logout'|undefined>{
    if(!this.action||this.busy)throw new Error('Không có yêu cầu thoát đang chờ.');
    if(typeof code!=='string'||!/^\d{6}$/.test(code))throw new Error('Nhập mã 6 chữ số do giám thị cấp.');
    const epoch=this.epoch,action=this.action;this.busy=true;
    try{await verify(code);if(epoch!==this.epoch)return;this.cancel();return action;}
    catch(error){if(epoch!==this.epoch)return;this.unreachable=networkFailure(error);throw new Error(this.unreachable?'Không thể liên hệ máy chủ. Bạn có thể thử lại hoặc dùng thoát khẩn cấp.':'Mã không hợp lệ, hết hạn hoặc tạm khóa. Hãy hỏi giám thị và thử lại.');}
    finally{if(epoch===this.epoch)this.busy=false;}
  }
}
