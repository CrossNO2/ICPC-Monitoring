import {app, BrowserWindow, WebContentsView, ipcMain, session, desktopCapturer, systemPreferences} from 'electron';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {readFile, writeFile, rename} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import WebSocket from 'ws';
import {allowedNavigation, apiBase, redactNavigationTarget} from './policy';
import {parseInventory, knownUnpermitted} from './process-policy';
import {initializeSystemTrust} from './tls-trust';
import type {User, Room, MonitoringEvent, ScreenRequest} from '@icpc/shared';

initializeSystemTrust();
let window: BrowserWindow;
let browser: WebContentsView | undefined;
let token = '', base = '', user: User | undefined, room: Room | undefined;
let socket: WebSocket | undefined, connected = false, reconnect: NodeJS.Timeout | undefined;
let retries = 0, generation = 0, queue: Array<MonitoringEvent & {studentId:string}> = [];
let persistence = Promise.resolve(), flushing = false, currentTab = 'contest';
let request: ScreenRequest | undefined, captureTimer: NodeJS.Timeout | undefined, captureBusy = false;
let selectedSource = '', sourceIds = new Set<string>(), sourceRequestId = '', captureDeadline = 0;
let captureExpiry: NodeJS.Timeout | undefined;
let lastCaptureAck=0;
let detected: string[] = [], inventoryStatus = 'Chưa kiểm tra', inventoryBusy = false;
const trustedUrl = pathToFileURL(join(__dirname,'ui/index.html')).href;
const queuePath = () => join(app.getPath('userData'),'events-v1.json');
function persist() { const data = JSON.stringify(queue); persistence = persistence.then(async()=>{await writeFile(queuePath()+'.tmp',data); await rename(queuePath()+'.tmp',queuePath());}).catch(()=>notify({error:'Không thể lưu hàng đợi ngoại tuyến.'})); }
function notify(extra: Record<string,unknown> = {}) { if (window && !window.isDestroyed()) window.webContents.send('contest:update',{user,room,connected,queueLength:queue.filter(e=>e.studentId===user?.id).length,request,sharing:!!captureTimer,detected,inventoryStatus,...extra}); }
function event(kind: string, details: Record<string,unknown> = {}) {
  if (!user) return;
  queue.push({id:randomUUID(),studentId:user.id,kind,at:new Date().toISOString(),details});
  if(queue.length>1000) { const dropped=queue.length-998;queue.splice(0,dropped);queue.push({id:randomUUID(),studentId:user.id,kind:'queue.dropped',at:new Date().toISOString(),details:{count:dropped}}); }
  persist();notify();void flush();
}
async function api(path:string, method='GET', body?:unknown):Promise<any> {
  const response=await fetch(`${base}/api${path}`,{method,redirect:'error',headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(10000)});
  const result=await response.json() as any;
  if(!response.ok) throw new Error(result.error?.message || `HTTP ${response.status}`);
  return result;
}
async function flush() { if(flushing||!token||!user)return;flushing=true;const owner=user.id;try {const events=queue.filter(e=>e.studentId===owner).slice(0,100).map(({studentId,...e})=>e);if(events.length){const result=await api('/student/events','POST',{events});const ids=new Set(result.acceptedIds);queue=queue.filter(e=>e.studentId!==owner||!ids.has(e.id));persist();notify();}}catch{/* Preserve until acknowledged. */}finally{flushing=false;} }
function capabilities(){return ['app-focus','navigation-policy','offline-event-queue','consented-screen-preview',...(inventoryStatus==='Hoạt động'?['known-process-inventory']:[])];}
async function heartbeat(){if(!token)return;try{await api('/student/heartbeat','POST',{platform:process.platform,appVersion:app.getVersion(),capabilities:capabilities()});await flush();}catch(error){notify({error:`Mất kết nối máy chủ: ${(error as Error).message}`});}}
function connect(){if(!token)return;const authGeneration=generation;socket=new WebSocket(base.replace(/^http/,'ws')+'/ws',{origin:base});socket.on('open',()=>socket?.send(JSON.stringify({type:'auth',token})));socket.on('message',raw=>{if(authGeneration!==generation)return;try{const message=JSON.parse(raw.toString());if(message.type==='ready'){connected=true;retries=0;notify();void heartbeat();void api('/screen/requests').then(items=>{if(authGeneration===generation){request=items.find((r:ScreenRequest)=>r.status==='pending'||r.status==='active');notify();}});}if(message.type==='room.updated'){room=message.data;openContest();notify();}if(message.type==='screen.requested'){request=message.data;notify();}if(message.type==='screen.updated'&&request?.id===message.data.id){request=message.data;if(request?.status!=='active')stopCapture();notify();}}catch{/* Invalid server envelopes do not mutate state. */}});socket.on('error',()=>{});socket.on('close',()=>{if(authGeneration!==generation)return;connected=false;stopCapture();notify();if(token)reconnect=setTimeout(connect,Math.min(30000,1000*2**Math.min(retries++,5))+Math.random()*1000);});}
function stopCapture(){if(captureTimer)clearInterval(captureTimer);if(captureExpiry)clearTimeout(captureExpiry);captureExpiry=undefined;captureTimer=undefined;selectedSource='';sourceIds.clear();sourceRequestId='';notify();}
async function captureFrame(){if(captureBusy||!request||!captureTimer||Date.now()-lastCaptureAck<1000)return;if(Date.now()>=captureDeadline){stopCapture();return;}captureBusy=true;const id=request.id;try{const sources=await desktopCapturer.getSources({types:['screen'],thumbnailSize:{width:1280,height:720}});const source=sources.find(s=>s.id===selectedSource);if(!source||source.thumbnail.isEmpty())throw new Error('Không thể đọc màn hình đã chọn.');let thumb=source.thumbnail;const size=thumb.getSize();if(size.width>1280||size.height>720)thumb=thumb.resize({width:Math.floor(size.width*Math.min(1280/size.width,720/size.height)),height:Math.floor(size.height*Math.min(1280/size.width,720/size.height))});let jpeg=thumb.toJPEG(65);for(const quality of [45,25,10]){if(jpeg.length<=200*1024)break;jpeg=thumb.toJPEG(quality);}if(jpeg.length>200*1024)throw new Error('Ảnh vượt giới hạn kích thước.');if(!captureTimer||request?.id!==id)return;await api(`/screen/${id}/frame`,'POST',{capturedAt:new Date().toISOString(),jpeg:jpeg.toString('base64')});lastCaptureAck=Date.now();}catch(error){stopCapture();notify({error:(error as Error).message});void api(`/screen/${id}/stop`,'POST',{reason:`failed: ${(error as Error).message}`}).catch(()=>{});}finally{captureBusy=false;}}
function bounds(){if(!browser)return;const [width,height]=window.getContentSize();browser.setBounds({x:0,y:242,width,height:Math.max(0,height-242)});browser.setVisible(currentTab==='contest');}
function openContest(){if(!room||!browser)return;const hosts=room.allowedHosts.length?room.allowedHosts:['codeforces.com'];if(allowedNavigation(room.contestUrl,hosts))void browser.webContents.loadURL(room.contestUrl).catch(()=>notify({error:'Không thể tải Codeforces. Kiểm tra kết nối mạng.'}));}
function block(url:string){event('navigation.blocked',{destination:redactNavigationTarget(url)});notify({error:'Đã chặn địa chỉ ngoài danh sách cho phép. Quay lại trang thi.'});if(browser&&room&&browser.webContents.getURL()!==room.contestUrl)openContest();}
function createContest(){
  const partition=session.fromPartition('persist:codeforces');
  partition.setPermissionRequestHandler((_wc,_permission,callback)=>callback(false));partition.setPermissionCheckHandler(()=>false);partition.on('will-download',event=>event.preventDefault());
  partition.webRequest.onBeforeRequest((details,callback)=>{const navigation=details.resourceType==='mainFrame'||details.resourceType==='subFrame';const denied=navigation&&!allowedNavigation(details.url,room?.allowedHosts.length?room.allowedHosts:['codeforces.com']);callback({cancel:denied});if(denied)block(details.url);});
  browser=new WebContentsView({webPreferences:{session:partition,nodeIntegration:false,contextIsolation:true,sandbox:true,webviewTag:false,devTools:false}});
  window.contentView.addChildView(browser);
  browser.webContents.on('will-navigate',(e,url)=>{if(!allowedNavigation(url,room?.allowedHosts)){e.preventDefault();block(url);}});
  browser.webContents.on('will-frame-navigate',(e)=>{if(!allowedNavigation(e.url,room?.allowedHosts)){e.preventDefault();block(e.url);}});
  browser.webContents.on('will-redirect',(e,url)=>{if(!allowedNavigation(url,room?.allowedHosts)){e.preventDefault();block(url);}});
  browser.webContents.setWindowOpenHandler(({url})=>{if(allowedNavigation(url,room?.allowedHosts))void browser?.webContents.loadURL(url);else block(url);return {action:'deny'};});bounds();
}
const run=promisify(execFile);
async function inventory(){if(!user||inventoryBusy)return;inventoryBusy=true;try{let names:string[];if(process.platform==='win32'){const {stdout}=await run(join(process.env.SystemRoot||'C:\\Windows','System32','tasklist.exe'),['/FO','CSV','/NH'],{windowsHide:true,timeout:5000,maxBuffer:2*1024*1024});names=parseInventory('win32',stdout);}else if(process.platform==='darwin'){const {stdout}=await run('/bin/ps',['-axo','comm='],{timeout:5000,maxBuffer:2*1024*1024});names=parseInventory('darwin',stdout);}else{inventoryStatus='Không hỗ trợ hệ điều hành này';notify();return;}const next=knownUnpermitted(names,room?.allowedApps||[]);for(const name of next)if(!detected.includes(name))event('process.detected',{name,method:'read-only executable basename inventory'});for(const name of detected)if(!next.includes(name))event('process.cleared',{name});detected=next;inventoryStatus='Hoạt động';notify();}catch{inventoryStatus='Không thể đọc danh sách tiến trình; giám sát này không khả dụng';notify();}finally{inventoryBusy=false;}}
function trusted(event:Electron.IpcMainInvokeEvent){if(event.sender!==window.webContents||event.senderFrame!==window.webContents.mainFrame||event.senderFrame.url!==trustedUrl)throw new Error('Untrusted IPC sender');}
function handler(name:string,fn:(value:any)=>unknown){ipcMain.handle(`contest:${name}`,async(e,value)=>{trusted(e);return fn(value);});}
async function logout(){event('client.logout');await flush();stopCapture();if(token)await api('/auth/logout','POST').catch(()=>{});generation++;if(reconnect)clearTimeout(reconnect);socket?.close();token='';user=undefined;room=undefined;request=undefined;connected=false;detected=[];if(browser){window.contentView.removeChildView(browser);browser.webContents.close();browser=undefined;}await session.fromPartition('persist:codeforces').clearStorageData();notify();}
app.whenReady().then(async()=>{
  try{const stored=JSON.parse(await readFile(queuePath(),'utf8'));if(Array.isArray(stored))queue=stored.filter(e=>typeof e.id==='string'&&typeof e.studentId==='string'&&typeof e.kind==='string'&&typeof e.at==='string').slice(-1000);}catch{/* First run has no queue. */}
  window=new BrowserWindow({width:1280,height:880,minWidth:900,minHeight:650,backgroundColor:'#0c1525',webPreferences:{preload:join(__dirname,'preload.js'),nodeIntegration:false,contextIsolation:true,sandbox:true,webviewTag:false}});
  window.webContents.setWindowOpenHandler(()=>({action:'deny'}));window.webContents.on('will-navigate',e=>e.preventDefault());window.webContents.session.setPermissionRequestHandler((_wc,_permission,cb)=>cb(false));
  handler('state',()=>({user,room,connected,request,sharing:!!captureTimer,detected,inventoryStatus}));
  handler('login',async value=>{if(token)throw new Error('Hãy đăng xuất trước.');if(!value||typeof value.server!=='string'||typeof value.username!=='string'||typeof value.password!=='string')throw new Error('Thông tin đăng nhập không hợp lệ.');base=apiBase(value.server);const auth=await api('/auth/login','POST',{username:value.username,password:value.password});token=auth.token;try{if(auth.user.role!=='student')throw new Error('Ứng dụng này dành cho thí sinh.');const config=await api('/student/config');user=config.user;room=config.room;currentTab='contest';if(!browser)createContest();openContest();bounds();connect();event('client.login',{platform:process.platform});void inventory();notify();return {user,room};}catch(error){await api('/auth/logout','POST').catch(()=>{});token='';throw error;}});
  handler('logout',logout);
  handler('profile',async value=>{if(!user||!value||typeof value.handle!=='string'||typeof value.seat!=='string'||value.handle.length>100||value.seat.length>100)throw new Error('Thông tin không hợp lệ.');user=await api('/student/profile','PATCH',{handle:value.handle,seat:value.seat});notify();return user;});
  handler('view',value=>{if(!user||!['contest','standings','help'].includes(value))return;currentTab=value;bounds();});
  handler('standings',()=>{if(!user||!room)throw new Error('Chưa đăng nhập.');return api(`/rooms/${encodeURIComponent(room.id)}/standings`);});
  handler('screenSources',async()=>{
    if(!request||request.status!=='pending'||!connected)throw new Error('Không có yêu cầu chia sẻ đang chờ.');
    const id=request.id, authGeneration=generation;
    try {
      if(process.platform==='darwin'&&systemPreferences.getMediaAccessStatus('screen')==='denied')throw new Error('macOS từ chối ghi màn hình. Mở Cài đặt hệ thống → Quyền riêng tư → Ghi màn hình, cấp quyền rồi khởi động lại ứng dụng.');
      const sources=await desktopCapturer.getSources({types:['screen'],thumbnailSize:{width:320,height:180}});
      if(authGeneration!==generation||request?.id!==id||!connected)throw new Error('Phiên chia sẻ đã kết thúc.');
      if(!sources.length||sources.every(source=>source.thumbnail.isEmpty()))throw new Error('Không có màn hình hoặc chưa cấp quyền.');
      sourceIds=new Set(sources.map(source=>source.id));sourceRequestId=id;
      return sources.map(source=>({id:source.id,name:source.name,preview:source.thumbnail.toDataURL()}));
    } catch(error) {
      if(authGeneration===generation&&request?.id===id){stopCapture();request=await api(`/screen/${id}/stop`,'POST',{reason:`failed: ${(error as Error).message}`}).catch(()=>request);notify();}
      throw error;
    }
  });
  handler('screenRespond',async value=>{if(!request||request.status!=='pending'||Date.now()>=Date.parse(request.expiresAt)||!connected)throw new Error('Yêu cầu đã hết hạn hoặc mất kết nối.');const accepted=value?.accepted===true;if(accepted&&(sourceRequestId!==request.id||!sourceIds.has(value.sourceId)))throw new Error('Vui lòng chọn màn hình.');const id=request.id;const authGeneration=generation;const source=value?.sourceId;const response=await api(`/screen/${id}/respond`,'POST',{accepted,reason:accepted?undefined:'Student declined'});if(authGeneration!==generation||!user||!connected)return;request=response;if(accepted&&request?.status==='active'){selectedSource=source;lastCaptureAck=0;captureDeadline=Math.min(Date.parse(request.expiresAt),Date.now()+90000);captureTimer=setInterval(()=>void captureFrame(),1000);captureExpiry=setTimeout(()=>{stopCapture();void api(`/screen/${id}/stop`,'POST',{reason:'Client sharing deadline reached'}).catch(()=>{});},Math.max(0,captureDeadline-Date.now()));void captureFrame();}else stopCapture();notify();});
  handler('screenStop',async()=>{const id=request?.id;stopCapture();if(id)request=await api(`/screen/${id}/stop`,'POST',{reason:'Student stopped sharing'});notify();});
  window.on('resize',bounds);window.on('focus',()=>event('app.focus'));window.on('blur',()=>event('app.blur'));window.on('closed',()=>{generation++;if(reconnect)clearTimeout(reconnect);socket?.close();stopCapture();});
  await window.loadFile(join(__dirname,'ui/index.html'));setInterval(()=>void heartbeat(),10000).unref();setInterval(()=>void inventory(),15000).unref();
});
app.on('window-all-closed',()=>app.quit());
