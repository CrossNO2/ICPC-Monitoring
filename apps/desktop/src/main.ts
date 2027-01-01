import {app, BrowserWindow, WebContentsView, ipcMain, session, desktopCapturer, systemPreferences, dialog} from 'electron';
import {join,dirname,basename} from 'node:path';
import {createWriteStream} from 'node:fs';
import {ZipFile} from 'yazl';
import {pathToFileURL} from 'node:url';
import {readFile, writeFile, rename} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import WebSocket from 'ws';
import {allowedNavigation, redactNavigationTarget} from './policy';
import {parseInventory, knownUnpermitted} from './process-policy';
import {DeploymentClient,readDeployment,HttpError} from './tls-trust';
import {Discovery} from './discovery';
import {ReconnectSupervisor} from './reconnect';
import {Host} from './host';
import {credentials} from './credentials';
import {ExitGuard} from './exit-guard';
import {ContestNavigation} from './contest-navigation';
import {deploymentQueuePath,readDeploymentQueue,acknowledgeQueue} from './offline-queue';
import {managerRequest} from './manager-policy';
import type {PublicDeployment} from '@icpc/shared';
import type {User, Room, MonitoringEvent, ScreenRequest} from '@icpc/shared';


let window: BrowserWindow;
let browser: WebContentsView | undefined;
const exitGuard=new ExitGuard();
let exitApproved=false;
let contestNavigation=new ContestNavigation(),contestVisible=true;
let studentAuthenticating=false,studentCleanup:Promise<void>=Promise.resolve();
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
const queuePath = () => deploymentQueuePath(app.getPath('userData'),deployment.deploymentId);
function persist() { const data = JSON.stringify(queue),path=queuePath(); persistence = persistence.then(async()=>{await writeFile(path+'.tmp',data); await rename(path+'.tmp',path);}).catch(()=>notify({error:'Không thể lưu hàng đợi ngoại tuyến.'})); }
function notify(extra: Record<string,unknown> = {}) { if (window && !window.isDestroyed()) window.webContents.send('contest:update',{user,room,connected,discovery:discovery?{candidates:discovery.list()}:undefined,connection:studentConnection,exitRequest:exitState(),queueLength:queue.filter(e=>e.studentId===user?.id).length,request,sharing:!!captureTimer,inventoryStatus,...extra}); }
function event(kind: string, details: Record<string,unknown> = {}) {
  if (!user) return;
  queue.push({id:randomUUID(),studentId:user.id,kind,at:new Date().toISOString(),details});
  if(queue.length>1000) { const dropped=queue.length-998;queue.splice(0,dropped);queue.push({id:randomUUID(),studentId:user.id,kind:'queue.dropped',at:new Date().toISOString(),details:{count:dropped}}); }
  persist();notify();void flush();
}
async function api(path:string, method='GET', body?:unknown):Promise<any> {
  if(!client)throw new Error('No trusted deployment');const requestToken=token,epoch=generation;try{return await client.request(`/api${path}`,method,body,requestToken);}catch(e){if(invalidSession(e)&&requestToken&&requestToken===token&&epoch===generation)expireStudent();throw e;}
}
async function flush() { if(flushing||!token||!user)return;flushing=true;const owner=user.id;try {const events=queue.filter(e=>e.studentId===owner).slice(0,100).map(({studentId,...e})=>e);if(events.length){const result=await api('/student/events','POST',{events});queue=acknowledgeQueue(queue,owner,result.acceptedIds);persist();notify();}}catch{/* Preserve until acknowledged. */}finally{flushing=false;} }
function capabilities(){return ['app-focus','navigation-policy','offline-event-queue','consented-screen-preview',...(inventoryStatus==='Hoạt động'?['known-process-inventory']:[])];}
async function heartbeat(){if(!token)return;try{await api('/student/heartbeat','POST',{platform:process.platform,appVersion:app.getVersion(),capabilities:capabilities()});await flush();}catch(error){notify({error:`Mất kết nối máy chủ: ${(error as Error).message}`});}}
type Connection={state:'connected'|'reconnecting'|'not-found'|'session-expired';nextRetryAt?:number;lastError?:string};
let studentConnection:Connection={state:'not-found'},managerConnection:Connection={state:'not-found'};
function invalidSession(e:unknown){return e instanceof HttpError&&e.status===401;}
function expireStudent(){exitGuard.cancel();studentSupervisor.stop();generation++;socket?.close();token='';user=undefined;room=undefined;request=undefined;connected=false;stopCapture();if(browser){window.contentView.removeChildView(browser);browser.webContents.close();browser=undefined;}detected=[];studentCleanup=studentCleanup.then(()=>session.fromPartition('persist:codeforces').clearStorageData());void studentCleanup.catch(()=>notify({error:'Không thể xóa phiên Codeforces. Hãy khởi động lại trước khi đăng nhập.'}));studentConnection={state:'session-expired',lastError:'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.'};notify();}
function expireManager(){managerSupervisor.stop();managerEpoch++;managerToken='';managerUser=undefined;managerSocket?.close();managerConnection={state:'session-expired',lastError:'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.'};setPhase('login');managerEvent('connection.update',managerConnection);}
async function channel(c:DeploymentClient,t:string,valid:()=>boolean,ready:(live:()=>boolean)=>Promise<void>,message:(m:any)=>void,assign:(ws:WebSocket)=>void,expired:()=>void){await new Promise<void>(resolve=>{if(!valid())return resolve();const ws=c.socket();assign(ws);let alive=true;const live=()=>alive&&valid();const timer=setTimeout(()=>ws.close(),10000);ws.on('open',()=>{if(valid())ws.send(JSON.stringify({type:'auth',token:t}));else ws.close();});ws.on('message',raw=>{if(!valid())return;try{const m=JSON.parse(raw.toString());if(m.type==='ready'){clearTimeout(timer);void ready(live).catch(e=>{if(invalidSession(e)&&live())expired();ws.close();});}else message(m);}catch{}});ws.on('error',()=>{});ws.on('close',code=>{alive=false;clearTimeout(timer);if(code===1008&&valid())expired();resolve();});});}
const studentSupervisor=new ReconnectSupervisor(async current=>{
 const epoch=generation,t=token,owner=user;if(!t||!owner)return;const valid=()=>current()&&epoch===generation&&token===t;
 let selected=client!;try{await selected.probe();}catch{await discovery.search();if(!valid())return;selected=discovery.get();}
 if(!valid())return;try{const me=await selected.request('/api/auth/me','GET',undefined,t);if(!valid())return;if(me.id!==owner.id||me.role!=='student'){expireStudent();return;}}catch(e){if(invalidSession(e)&&valid()){expireStudent();return;}throw e;}
 if(!valid())return;client=selected;
 await channel(selected,t,valid,async live=>{const config=await selected.request('/api/student/config','GET',undefined,t);if(!live())return;user=config.user;room=config.room;connected=true;studentConnection={state:'connected'};openContest();notify();void heartbeat();void api('/screen/requests').then(items=>{if(live()){request=items.find((r:ScreenRequest)=>r.status==='pending'||r.status==='active');notify();}}).catch(()=>{});},m=>{if(m.type==='room.updated'){room=m.data;openContest();}if(m.type==='screen.requested')request=m.data;if(m.type==='screen.updated'&&request?.id===m.data.id){request=m.data;if(request?.status!=='active')stopCapture();}notify();},ws=>socket=ws,expireStudent);
 if(valid()){connected=false;stopCapture();notify();}
},nextRetryAt=>{studentConnection={state:'reconnecting',nextRetryAt};connected=false;stopCapture();notify();});
function connect(){studentSupervisor.start();}
const managerSupervisor=new ReconnectSupervisor(async current=>{
 const epoch=managerEpoch,t=managerToken,owner=managerUser;if(!t||!owner)return;const valid=()=>current()&&epoch===managerEpoch&&managerToken===t;
 if(managerRole==='host'&&!host?.child){await startHost();if(!valid())return;}let selected=managerClient!;try{await selected.probe();}catch{if(managerRole!=='join')throw new Error('Máy chủ đang ngoại tuyến');await discovery.search();if(!valid())return;selected=discovery.get();}
 if(!valid())return;try{const me=await selected.request('/api/auth/me','GET',undefined,t);if(!valid())return;if(me.id!==owner.id||me.role!=='admin'){expireManager();return;}}catch(e){if(invalidSession(e)&&valid()){expireManager();return;}throw e;}
 if(!valid())return;managerClient=selected;
 await channel(selected,t,valid,async()=>{if(!valid())return;managerConnection={state:'connected'};managerEvent('connection.update',managerConnection);managerEvent('ready');},m=>managerEvent(m.type,m.data),ws=>managerSocket=ws,expireManager);
},nextRetryAt=>{managerConnection={state:'reconnecting',nextRetryAt};managerEvent('connection.update',managerConnection);managerEvent('disconnected');});

function stopCapture(){if(captureTimer)clearInterval(captureTimer);if(captureExpiry)clearTimeout(captureExpiry);captureExpiry=undefined;captureTimer=undefined;selectedSource='';sourceIds.clear();sourceRequestId='';notify();}
async function captureFrame(){if(captureBusy||!request||!captureTimer||Date.now()-lastCaptureAck<1000)return;if(Date.now()>=captureDeadline){stopCapture();return;}captureBusy=true;const id=request.id;try{const sources=await desktopCapturer.getSources({types:['screen'],thumbnailSize:{width:1280,height:720}});const source=sources.find(s=>s.id===selectedSource);if(!source||source.thumbnail.isEmpty())throw new Error('Không thể đọc màn hình đã chọn.');let thumb=source.thumbnail;const size=thumb.getSize();if(size.width>1280||size.height>720)thumb=thumb.resize({width:Math.floor(size.width*Math.min(1280/size.width,720/size.height)),height:Math.floor(size.height*Math.min(1280/size.width,720/size.height))});let jpeg=thumb.toJPEG(65);for(const quality of [45,25,10]){if(jpeg.length<=200*1024)break;jpeg=thumb.toJPEG(quality);}if(jpeg.length>200*1024)throw new Error('Ảnh vượt giới hạn kích thước.');if(!captureTimer||request?.id!==id)return;await api(`/screen/${id}/frame`,'POST',{capturedAt:new Date().toISOString(),jpeg:jpeg.toString('base64')});lastCaptureAck=Date.now();}catch(error){stopCapture();notify({error:(error as Error).message});void api(`/screen/${id}/stop`,'POST',{reason:`failed: ${(error as Error).message}`}).catch(()=>{});}finally{captureBusy=false;}}
function exitState(){return exitGuard.action?{action:exitGuard.action,busy:exitGuard.busy,emergencyAvailable:!connected||exitGuard.unreachable}:null;}
function beginExit(action:'quit'|'logout'){exitGuard.begin(action);bounds();notify();}
async function completeExit(action:'quit'|'logout'){if(action==='logout'){await logout();bounds();}else{exitApproved=true;await logout();app.quit();}}
function bounds(){if(!browser)return;const [width,height]=window.getContentSize();browser.setBounds({x:0,y:242,width,height:Math.max(0,height-242)});browser.setVisible(currentTab==='contest'&&contestVisible&&!exitGuard.action);}
function openContest(){
  if(!room||!browser)return;
  const result=contestNavigation.apply(room,browser.webContents,()=>notify({error:'Không thể tải Codeforces. Kiểm tra kết nối mạng.'}));
  contestVisible=result.visible;bounds();
  if(result.error)notify({error:result.error});
  else if(result.changed)notify({error:'Giám thị đã đổi cuộc thi. Trang thi mới đang được mở.'});
}
function block(url:string){event('navigation.blocked',{destination:redactNavigationTarget(url)});notify({error:'Đã chặn địa chỉ ngoài danh sách cho phép. Quay lại trang thi.'});if(browser&&room&&!allowedNavigation(browser.webContents.getURL(),room.allowedHosts.length?room.allowedHosts:['codeforces.com']))openContest();}
function createContest(){
  contestNavigation=new ContestNavigation();contestVisible=true;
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
async function logout(){exitGuard.cancel();studentSupervisor.stop();generation++;event('client.logout');await flush();stopCapture();if(token)await api('/auth/logout','POST').catch(()=>{});generation++;if(reconnect)clearTimeout(reconnect);socket?.close();token='';user=undefined;room=undefined;request=undefined;connected=false;detected=[];if(browser){window.contentView.removeChildView(browser);browser.webContents.close();browser=undefined;}await session.fromPartition('persist:codeforces').clearStorageData();notify();}
app.whenReady().then(async()=>{
  await initializeRoles();
  if(deployment)queue=await readDeploymentQueue(app.getPath('userData'),deployment.deploymentId);
  window=new BrowserWindow({width:1280,height:880,minWidth:900,minHeight:650,backgroundColor:'#0c1525',webPreferences:{preload:join(__dirname,'preload.js'),nodeIntegration:false,contextIsolation:true,sandbox:true,webviewTag:false}});
  window.webContents.setWindowOpenHandler(()=>({action:'deny'}));window.webContents.on('will-navigate',e=>e.preventDefault());window.webContents.session.setPermissionRequestHandler((_wc,_permission,cb)=>cb(false));
  handler('state',()=>({exitRequest:exitState(),user,room,connected,request,sharing:!!captureTimer,inventoryStatus,discovery:discovery?{candidates:discovery.list()}:undefined,error:deploymentError||undefined,connection:studentConnection}));
  handler('discovery',async()=>{if(token){socket?.close();studentSupervisor.start();return {candidates:discovery.list()};}if(!discovery)throw new Error(deploymentError);await discovery.search();return {candidates:discovery.list()};});
  handler('login',async value=>{if(studentAuthenticating)throw new Error('Đang đăng nhập');studentAuthenticating=true;try{if(token)throw new Error('Hãy đăng xuất trước.');const loginGeneration=generation;await studentCleanup;await session.fromPartition('persist:codeforces').clearStorageData();if(loginGeneration!==generation)throw new Error('Phiên đăng nhập đã hủy');if(token)throw new Error('Logout first');const c=credentials(value);if(Object.keys(value).some(k=>!['username','password','candidateId'].includes(k)))throw new Error('Invalid login');client=discovery.get(value.candidateId);await client.probe();if(loginGeneration!==generation)throw new Error('Phiên đăng nhập đã hủy');const loginClient=client;const auth=await api('/auth/login','POST',c);if(loginGeneration!==generation){await loginClient.request('/api/auth/logout','POST',undefined,auth.token).catch(()=>{});throw new Error('Phiên đăng nhập đã hủy');}token=auth.token;exitApproved=false;try{if(auth.user.role!=='student')throw new Error('Student account required');const config=await api('/student/config');if(loginGeneration!==generation)throw new Error('Phiên đăng nhập đã hủy');user=config.user;room=config.room;currentTab='contest';if(!browser)createContest();openContest();bounds();connect();event('client.login',{platform:process.platform});void inventory();notify();return {user,room};}catch(error){await api('/auth/logout','POST').catch(()=>{});token='';throw error;}}finally{studentAuthenticating=false;}});
  handler('logout',()=>{if(user?.role==='student')beginExit('logout');else return logout();});
  handler('exitCancel',()=>{exitGuard.cancel();bounds();notify();});
  handler('exitSubmit',async value=>{
    try{const action=await exitGuard.submit(value?.code,async code=>{const result=await api('/student/exit','POST',{code});if(result?.ok!==true)throw new HttpError(400,'Invalid exit approval');},error=>!(error instanceof HttpError)||error.status>=500);if(action)await completeExit(action);}finally{bounds();notify();}
  });
  handler('exitEmergency',async()=>{
    if(!exitGuard.action||exitGuard.busy||(connected&&!exitGuard.unreachable))throw new Error('Chỉ dùng thoát khẩn cấp khi mất kết nối máy chủ.');
    const action=exitGuard.action,epoch=generation;
    if(!exitGuard.unreachable){
      try{await api('/auth/me');throw new HttpError(409,'Máy chủ đang hoạt động. Hãy dùng mã từ giám thị.');}
      catch(error){if(error instanceof HttpError&&error.status<500)throw new Error('Máy chủ đang hoạt động. Hãy dùng mã từ giám thị.');}
      if(epoch!==generation||exitGuard.action!==action)return;
    }
    const result=await dialog.showMessageBox(window,{type:'warning',title:'Thoát khẩn cấp',message:'Không thể xác minh mã khi mất kết nối. Thoát khẩn cấp sẽ được ghi nhận cho giám thị. Bạn có chắc muốn thoát?',buttons:['Tiếp tục làm bài','Thoát khẩn cấp'],defaultId:0,cancelId:0});
    if(result.response===1&&epoch===generation&&exitGuard.action===action){event('client.emergency_exit',{reason:'Server unavailable'});exitGuard.cancel();await completeExit(action);}
  });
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
  window.on('close',e=>{if(user?.role==='student'&&!exitApproved&&!managerWindow){e.preventDefault();beginExit('quit');}});
  window.on('resize',bounds);window.on('focus',()=>event('app.focus'));window.on('blur',()=>event('app.blur'));window.on('closed',()=>{studentSupervisor.stop();generation++;if(reconnect)clearTimeout(reconnect);socket?.close();stopCapture();});
  await window.loadFile(join(__dirname,'ui/index.html'));setInterval(()=>void heartbeat(),10000).unref();setInterval(()=>void inventory(),15000).unref();
});
app.on('window-all-closed',()=>app.quit());

app.setName('ICPC Monitoring');
app.setPath('userData',process.env.ICPC_PROFILE_DIR||join(app.getPath('appData'),'ICPC Monitoring'));
if(!app.requestSingleInstanceLock())app.quit();
let deployment:PublicDeployment,discovery:Discovery,client:DeploymentClient|undefined,host:Host|undefined;
let managerDeployment:PublicDeployment|undefined,managerEpoch=0,managerAuthenticating=false;
let deploymentError='',phase='login',managerError='',managerToken='',managerUser:User|undefined,managerWindow:BrowserWindow|undefined,managerClient:DeploymentClient|undefined,managerSocket:WebSocket|undefined,managerRole='host';
const webRoot=()=>app.isPackaged?join(process.resourcesPath,'web'):join(__dirname,'../../web/dist');
const portableExe=()=>process.env.PORTABLE_EXECUTABLE_FILE||app.getPath('exe');
async function loadPublicDeployment(){if(app.isPackaged){const adjacent=join(dirname(portableExe()),'deployment.json');try{return await readDeployment(adjacent);}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}return readDeployment(join(process.resourcesPath,'deployment.json'));}return readDeployment(join(__dirname,'../../../work/public-deployment.json'));}
const managerUrl=()=>pathToFileURL(join(webRoot(),'index.html')).href;
function managerState(){return {phase,user:managerUser,error:managerError||undefined,connection:managerConnection};}
function managerEvent(type:string,data:unknown={}){managerWindow?.webContents.send('manager:event',{type,data,at:new Date().toISOString()});}
function setPhase(value:string,error=''){phase=value;managerError=error;managerEvent('state',managerState());}
async function startHost(){setPhase('starting');const selected=managerDeployment||deployment;host=new Host(app.isPackaged?join(process.resourcesPath,'host/server.cjs'):join(__dirname,'../../server/dist/host/server.cjs'),join(app.getPath('userData'),'deployments',selected.deploymentId),webRoot(),selected,error=>{setPhase('error',error);managerEvent('disconnected');});try{const ready=await host.start();managerClient=new DeploymentClient(selected,{address:'127.0.0.1',port:ready.httpsPort});await managerClient.probe();managerConnection={state:'reconnecting'};managerEvent('connection.update',managerConnection);setPhase(ready.setupRequired?'setup':managerToken?'ready':'login');}catch(e){setPhase('error',`${(e as Error).message} Máy này cần danh tính riêng khớp gói triển khai. Hãy dùng máy tổ chức; triển khai mới cần tạo và xuất gói công khai mới.`);}}
async function initializeRoles(){
  try{managerDeployment=await readDeployment(join(app.getPath('userData'),'manager-deployment.json'));}catch{}
  try{deployment=await loadPublicDeployment();discovery=new Discovery(deployment,()=>notify());}catch(e){deploymentError='Gói triển khai công khai thiếu hoặc không hợp lệ: '+(e as Error).message;}
  ipcMain.handle('role:choose',async(e,value)=>{trusted(e);if(!['student','host','join','create'].includes(value)||(!deployment&&value!=='create'))throw new Error(deploymentError||'Invalid role');if(value==='student'){void discovery.search();return {ok:true};}if(managerWindow)throw new Error('Manager already open');if(value==='create'){managerDeployment=await Host.create(app.isPackaged?join(process.resourcesPath,'host/server.cjs'):join(__dirname,'../../server/dist/host/server.cjs'),join(app.getPath('userData'),'deployments'));await writeFile(join(app.getPath('userData'),'manager-deployment.json'),JSON.stringify(managerDeployment),{mode:0o600});value='host';}managerRole=value;managerWindow=new BrowserWindow({width:1360,height:900,webPreferences:{preload:join(__dirname,'manager-preload.js'),nodeIntegration:false,contextIsolation:true,sandbox:true}});managerWindow.webContents.setWindowOpenHandler(()=>({action:'deny'}));managerWindow.webContents.on('will-navigate',e=>e.preventDefault());managerWindow.webContents.session.setPermissionRequestHandler((_wc,_p,cb)=>cb(false));managerWindow.on('close',e=>{if(managerRole==='host'&&!quitting){const choice=dialog.showMessageBoxSync(managerWindow!,{type:'warning',buttons:['Hủy','Dừng máy chủ'],defaultId:0,cancelId:0,title:'Dừng máy chủ cuộc thi?',message:'Đóng cửa sổ này sẽ ngắt kết nối các thí sinh và giám thị.'});if(choice!==1)e.preventDefault();}});managerWindow.on('closed',()=>{managerSupervisor.stop();managerEpoch++;managerSocket?.close();managerToken='';managerUser=undefined;void host?.stop();managerWindow=undefined;if(!window.isDestroyed())window.show();});window.hide();if(value==='host')void startHost();else{setPhase('starting');void discovery.search().then(()=>{managerConnection={state:discovery.list().length?'reconnecting':'not-found'};managerEvent('connection.update',managerConnection);setPhase('login');});}await managerWindow.loadFile(join(webRoot(),'index.html'));return {ok:true};});
  for(const method of ['state','setupAdmin','login','logout','request','retry','exportPackage'])ipcMain.handle(`manager:${method}`,async(e,value)=>{
    if(!managerWindow||e.sender!==managerWindow.webContents||e.senderFrame!==managerWindow.webContents.mainFrame||e.senderFrame.url!==managerUrl())throw new Error('Untrusted manager sender');
    if(method==='state')return managerState();
    if(method==='exportPackage'){if(managerRole!=='host'||!app.isPackaged||!process.env.PORTABLE_EXECUTABLE_FILE)throw new Error('Xuất gói từ ứng dụng đã đóng gói trên máy quản lý.');const selected=managerDeployment||deployment;const target=await dialog.showSaveDialog(managerWindow,{title:'Xuất gói thí sinh công khai',defaultPath:'ICPC-Student.zip',filters:[{name:'ZIP',extensions:['zip']}]});if(target.canceled||!target.filePath)return {ok:true,cancelled:true};await new Promise<void>((resolve,reject)=>{const zip=new ZipFile(),out=createWriteStream(target.filePath!);out.on('error',reject);out.on('close',resolve);zip.outputStream.on('error',reject);zip.outputStream.pipe(out);zip.addFile(portableExe(),basename(portableExe()));zip.addBuffer(Buffer.from(JSON.stringify(selected,null,2)),'deployment.json');zip.end();});return {ok:true,cancelled:false};}
    if(method==='retry'){if(managerToken){managerSocket?.close();managerSupervisor.start();return {ok:true};}if(managerRole==='host'){if(!host?.child)await startHost();else{await managerClient?.probe();managerConnection={state:'reconnecting'};managerEvent('connection.update',managerConnection);setPhase('login');}}else{await discovery.search();managerConnection={state:discovery.list().length?'reconnecting':'not-found'};managerEvent('connection.update',managerConnection);setPhase('login');}return {ok:true};}
    if(method==='setupAdmin'){if(managerRole!=='host'||phase!=='setup'||!host)throw new Error('Setup unavailable');const setupEpoch=managerEpoch;const c=credentials(value,true);await host.provision(c.username,c.password);if(setupEpoch!==managerEpoch)throw new Error('Thiết lập đã hủy');setPhase('login');return {ok:true};}
    if(method==='login'){if(managerAuthenticating)throw new Error('Đang đăng nhập');managerAuthenticating=true;try{const loginEpoch=managerEpoch;if(managerToken)throw new Error('Already logged in');const c=credentials(value);if(managerRole==='join')managerClient=discovery.get();if(!managerClient)throw new Error('Máy chủ chưa sẵn sàng');await managerClient.probe();if(loginEpoch!==managerEpoch)throw new Error('Phiên đăng nhập đã hủy');const loginClient=managerClient;const auth=await loginClient.request('/api/auth/login','POST',c);if(loginEpoch!==managerEpoch){await loginClient.request('/api/auth/logout','POST',undefined,auth.token).catch(()=>{});throw new Error('Phiên đăng nhập đã hủy');}if(auth.user.role!=='admin'){await managerClient.request('/api/auth/logout','POST',undefined,auth.token).catch(()=>{});throw new Error('Cần tài khoản quản lý');}managerToken=auth.token;managerUser=auth.user;setPhase('ready');managerSupervisor.start();return {user:managerUser};}finally{managerAuthenticating=false;}}
    if(method==='logout'){managerSupervisor.stop();managerEpoch++;if(managerToken)await managerClient?.request('/api/auth/logout','POST',undefined,managerToken).catch(()=>{});managerToken='';managerUser=undefined;managerSocket?.close();setPhase('login');return {ok:true};}
    if(!managerToken||!managerClient)throw new Error('Chưa đăng nhập');const r=managerRequest(value),requestToken=managerToken,epoch=managerEpoch;try{return await managerClient.request(r.path,r.method,r.body,requestToken);}catch(error){if(invalidSession(error)&&epoch===managerEpoch&&requestToken===managerToken)expireManager();throw error;}
  });
}
let quitting=false;app.on('before-quit',e=>{if(user?.role==='student'&&!exitApproved&&!managerWindow){e.preventDefault();beginExit('quit');return;}if(host?.child&&!quitting){e.preventDefault();quitting=true;void host.stop().finally(()=>app.quit());}});
app.on('second-instance',()=>{const target=managerWindow||window;if(target&&!target.isDestroyed()){target.restore();target.show();target.focus();}});
