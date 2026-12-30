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
import {DeploymentClient,readDeployment} from './tls-trust';
import {Discovery} from './discovery';
import {Host} from './host';
import {deploymentQueuePath,readDeploymentQueue,acknowledgeQueue} from './offline-queue';
import {managerRequest} from './manager-policy';
import type {PublicDeployment} from '@icpc/shared';
import type {User, Room, MonitoringEvent, ScreenRequest} from '@icpc/shared';


let window: BrowserWindow;
let browser: WebContentsView | undefined;
let studentAuthenticating=false;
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
function notify(extra: Record<string,unknown> = {}) { if (window && !window.isDestroyed()) window.webContents.send('contest:update',{user,room,connected,discovery:discovery?{candidates:discovery.list()}:undefined,queueLength:queue.filter(e=>e.studentId===user?.id).length,request,sharing:!!captureTimer,detected,inventoryStatus,...extra}); }
function event(kind: string, details: Record<string,unknown> = {}) {
  if (!user) return;
  queue.push({id:randomUUID(),studentId:user.id,kind,at:new Date().toISOString(),details});
  if(queue.length>1000) { const dropped=queue.length-998;queue.splice(0,dropped);queue.push({id:randomUUID(),studentId:user.id,kind:'queue.dropped',at:new Date().toISOString(),details:{count:dropped}}); }
  persist();notify();void flush();
}
async function api(path:string, method='GET', body?:unknown):Promise<any> {
  if(!client)throw new Error('No trusted deployment');return client.request(`/api${path}`,method,body,token);
}
async function flush() { if(flushing||!token||!user)return;flushing=true;const owner=user.id;try {const events=queue.filter(e=>e.studentId===owner).slice(0,100).map(({studentId,...e})=>e);if(events.length){const result=await api('/student/events','POST',{events});queue=acknowledgeQueue(queue,owner,result.acceptedIds);persist();notify();}}catch{/* Preserve until acknowledged. */}finally{flushing=false;} }
function capabilities(){return ['app-focus','navigation-policy','offline-event-queue','consented-screen-preview',...(inventoryStatus==='Hoạt động'?['known-process-inventory']:[])];}
async function heartbeat(){if(!token)return;try{await api('/student/heartbeat','POST',{platform:process.platform,appVersion:app.getVersion(),capabilities:capabilities()});await flush();}catch(error){notify({error:`Mất kết nối máy chủ: ${(error as Error).message}`});}}
function connect(){if(!token)return;const authGeneration=generation;socket=client!.socket();const ownedSocket=socket,ownedToken=token;socket.on('open',()=>{if(authGeneration===generation)ownedSocket.send(JSON.stringify({type:'auth',token:ownedToken}));else ownedSocket.close();});socket.on('message',raw=>{if(authGeneration!==generation)return;try{const message=JSON.parse(raw.toString());if(message.type==='ready'){connected=true;retries=0;notify();void heartbeat();void api('/screen/requests').then(items=>{if(authGeneration===generation){request=items.find((r:ScreenRequest)=>r.status==='pending'||r.status==='active');notify();}});}if(message.type==='room.updated'){room=message.data;openContest();notify();}if(message.type==='screen.requested'){request=message.data;notify();}if(message.type==='screen.updated'&&request?.id===message.data.id){request=message.data;if(request?.status!=='active')stopCapture();notify();}}catch{/* Invalid server envelopes do not mutate state. */}});socket.on('error',()=>{});socket.on('close',()=>{if(authGeneration!==generation)return;connected=false;stopCapture();notify();if(token)reconnect=setTimeout(connect,Math.min(30000,1000*2**Math.min(retries++,5))+Math.random()*1000);});}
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
async function logout(){generation++;event('client.logout');await flush();stopCapture();if(token)await api('/auth/logout','POST').catch(()=>{});generation++;if(reconnect)clearTimeout(reconnect);socket?.close();token='';user=undefined;room=undefined;request=undefined;connected=false;detected=[];if(browser){window.contentView.removeChildView(browser);browser.webContents.close();browser=undefined;}await session.fromPartition('persist:codeforces').clearStorageData();notify();}
app.whenReady().then(async()=>{
  await initializeRoles();
  if(deployment)queue=await readDeploymentQueue(app.getPath('userData'),deployment.deploymentId);
  window=new BrowserWindow({width:1280,height:880,minWidth:900,minHeight:650,backgroundColor:'#0c1525',webPreferences:{preload:join(__dirname,'preload.js'),nodeIntegration:false,contextIsolation:true,sandbox:true,webviewTag:false}});
  window.webContents.setWindowOpenHandler(()=>({action:'deny'}));window.webContents.on('will-navigate',e=>e.preventDefault());window.webContents.session.setPermissionRequestHandler((_wc,_permission,cb)=>cb(false));
  handler('state',()=>({user,room,connected,request,sharing:!!captureTimer,detected,inventoryStatus,discovery:discovery?{candidates:discovery.list()}:undefined,error:deploymentError||undefined}));
  handler('discovery',async()=>{if(!discovery)throw new Error(deploymentError);await discovery.search();return {candidates:discovery.list()};});
  handler('login',async value=>{if(studentAuthenticating)throw new Error('Đang đăng nhập');studentAuthenticating=true;try{const loginGeneration=generation;if(token)throw new Error('Logout first');const c=credentials(value);if(Object.keys(value).some(k=>!['username','password','candidateId'].includes(k)))throw new Error('Invalid login');client=discovery.get(value.candidateId);await client.probe();if(loginGeneration!==generation)throw new Error('Phiên đăng nhập đã hủy');const loginClient=client;const auth=await api('/auth/login','POST',c);if(loginGeneration!==generation){await loginClient.request('/api/auth/logout','POST',undefined,auth.token).catch(()=>{});throw new Error('Phiên đăng nhập đã hủy');}token=auth.token;try{if(auth.user.role!=='student')throw new Error('Student account required');const config=await api('/student/config');if(loginGeneration!==generation)throw new Error('Phiên đăng nhập đã hủy');user=config.user;room=config.room;currentTab='contest';if(!browser)createContest();openContest();bounds();connect();event('client.login',{platform:process.platform});void inventory();notify();return {user,room};}catch(error){await api('/auth/logout','POST').catch(()=>{});token='';throw error;}}finally{studentAuthenticating=false;}});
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
function managerState(){return {phase,user:managerUser,error:managerError||undefined};}
function managerEvent(type:string,data:unknown={}){managerWindow?.webContents.send('manager:event',{type,data,at:new Date().toISOString()});}
function setPhase(value:string,error=''){phase=value;managerError=error;managerEvent('state',managerState());}
function credentials(value:any){if(!value||typeof value.username!=='string'||typeof value.password!=='string'||!value.username.trim()||value.username.length>100||value.password.length>256||!value.password)throw new Error('Thông tin đăng nhập không hợp lệ.');return {username:value.username,password:value.password};}
async function startHost(){setPhase('starting');const selected=managerDeployment||deployment;host=new Host(app.isPackaged?join(process.resourcesPath,'host/server.cjs'):join(__dirname,'../../server/dist/host/server.cjs'),join(app.getPath('userData'),'deployments',selected.deploymentId),webRoot(),selected,error=>{setPhase('error',error);managerEvent('disconnected');});try{const ready=await host.start();managerClient=new DeploymentClient(selected,{address:'127.0.0.1',port:ready.httpsPort});await managerClient.probe();setPhase(ready.setupRequired?'setup':'login');}catch(e){setPhase('error',`${(e as Error).message} Máy này cần danh tính riêng khớp gói triển khai. Hãy dùng máy tổ chức; triển khai mới cần tạo và xuất gói công khai mới.`);}}
async function initializeRoles(){
  try{managerDeployment=await readDeployment(join(app.getPath('userData'),'manager-deployment.json'));}catch{}
  try{deployment=await loadPublicDeployment();discovery=new Discovery(deployment,()=>notify());}catch(e){deploymentError='Gói triển khai công khai thiếu hoặc không hợp lệ: '+(e as Error).message;}
  ipcMain.handle('role:choose',async(e,value)=>{trusted(e);if(!['student','host','join','create'].includes(value)||(!deployment&&value!=='create'))throw new Error(deploymentError||'Invalid role');if(value==='student'){void discovery.search();return {ok:true};}if(managerWindow)throw new Error('Manager already open');if(value==='create'){managerDeployment=await Host.create(app.isPackaged?join(process.resourcesPath,'host/server.cjs'):join(__dirname,'../../server/dist/host/server.cjs'),join(app.getPath('userData'),'deployments'));await writeFile(join(app.getPath('userData'),'manager-deployment.json'),JSON.stringify(managerDeployment),{mode:0o600});value='host';}managerRole=value;managerWindow=new BrowserWindow({width:1360,height:900,webPreferences:{preload:join(__dirname,'manager-preload.js'),nodeIntegration:false,contextIsolation:true,sandbox:true}});managerWindow.webContents.setWindowOpenHandler(()=>({action:'deny'}));managerWindow.webContents.on('will-navigate',e=>e.preventDefault());managerWindow.webContents.session.setPermissionRequestHandler((_wc,_p,cb)=>cb(false));managerWindow.on('closed',()=>{managerEpoch++;managerSocket?.close();managerToken='';managerUser=undefined;void host?.stop();managerWindow=undefined;if(!window.isDestroyed())window.show();});window.hide();if(value==='host')void startHost();else{setPhase('starting');void discovery.search().then(()=>setPhase('login'));}await managerWindow.loadFile(join(webRoot(),'index.html'));return {ok:true};});
  for(const method of ['state','setupAdmin','login','logout','request','retry','exportPackage'])ipcMain.handle(`manager:${method}`,async(e,value)=>{
    if(!managerWindow||e.sender!==managerWindow.webContents||e.senderFrame!==managerWindow.webContents.mainFrame||e.senderFrame.url!==managerUrl())throw new Error('Untrusted manager sender');
    if(method==='state')return managerState();
    if(method==='exportPackage'){if(managerRole!=='host'||!app.isPackaged||!process.env.PORTABLE_EXECUTABLE_FILE)throw new Error('Xuất gói từ ứng dụng đã đóng gói trên máy quản lý.');const selected=managerDeployment||deployment;const target=await dialog.showSaveDialog(managerWindow,{title:'Xuất gói thí sinh công khai',defaultPath:'ICPC-Student.zip',filters:[{name:'ZIP',extensions:['zip']}]});if(target.canceled||!target.filePath)return {ok:true,cancelled:true};await new Promise<void>((resolve,reject)=>{const zip=new ZipFile(),out=createWriteStream(target.filePath!);out.on('error',reject);out.on('close',resolve);zip.outputStream.on('error',reject);zip.outputStream.pipe(out);zip.addFile(portableExe(),basename(portableExe()));zip.addBuffer(Buffer.from(JSON.stringify(selected,null,2)),'deployment.json');zip.end();});return {ok:true,cancelled:false};}
    if(method==='retry'){managerEpoch++;managerSocket?.close();managerToken='';managerUser=undefined;if(managerRole==='host'){await host?.stop();await startHost();}else{await discovery.search();setPhase('login');}return {ok:true};}
    if(method==='setupAdmin'){if(managerRole!=='host'||phase!=='setup'||!host)throw new Error('Setup unavailable');const setupEpoch=managerEpoch;const c=credentials(value);await host.provision(c.username,c.password);if(setupEpoch!==managerEpoch)throw new Error('Thiết lập đã hủy');setPhase('login');return {ok:true};}
    if(method==='login'){if(managerAuthenticating)throw new Error('Đang đăng nhập');managerAuthenticating=true;try{const loginEpoch=managerEpoch;if(managerToken)throw new Error('Already logged in');const c=credentials(value);if(managerRole==='join')managerClient=discovery.get();if(!managerClient)throw new Error('Máy chủ chưa sẵn sàng');await managerClient.probe();if(loginEpoch!==managerEpoch)throw new Error('Phiên đăng nhập đã hủy');const loginClient=managerClient;const auth=await loginClient.request('/api/auth/login','POST',c);if(loginEpoch!==managerEpoch){await loginClient.request('/api/auth/logout','POST',undefined,auth.token).catch(()=>{});throw new Error('Phiên đăng nhập đã hủy');}if(auth.user.role!=='admin'){await managerClient.request('/api/auth/logout','POST',undefined,auth.token).catch(()=>{});throw new Error('Cần tài khoản quản lý');}managerToken=auth.token;managerUser=auth.user;setPhase('ready');managerSocket=managerClient.socket();const ownedSocket=managerSocket,ownedToken=managerToken;ownedSocket.on('open',()=>{if(loginEpoch===managerEpoch)ownedSocket.send(JSON.stringify({type:'auth',token:ownedToken}));else ownedSocket.close();});ownedSocket.on('message',raw=>{if(loginEpoch!==managerEpoch)return;try{const event=JSON.parse(raw.toString());managerEvent(event.type,event.data);}catch{}});managerSocket.on('error',()=>{});managerSocket.on('close',()=>{if(loginEpoch===managerEpoch)managerEvent('disconnected');});return {user:managerUser};}finally{managerAuthenticating=false;}}
    if(method==='logout'){managerEpoch++;if(managerToken)await managerClient?.request('/api/auth/logout','POST',undefined,managerToken).catch(()=>{});managerToken='';managerUser=undefined;managerSocket?.close();setPhase('login');return {ok:true};}
    if(!managerToken||!managerClient)throw new Error('Chưa đăng nhập');const r=managerRequest(value);return managerClient.request(r.path,r.method,r.body,managerToken);
  });
}
let quitting=false;app.on('before-quit',e=>{if(host?.child&&!quitting){e.preventDefault();quitting=true;void host.stop().finally(()=>app.quit());}});
app.on('second-instance',()=>{const target=managerWindow||window;if(target&&!target.isDestroyed()){target.restore();target.show();target.focus();}});
