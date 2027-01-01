import express, { type Request, type Response, type NextFunction } from 'express';
import { createServer } from 'node:http';
import { createServer as createHttpsServer, type ServerOptions as TlsOptions } from 'node:https';
import type { PublicDeployment } from '@icpc/shared';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import { z, ZodError } from 'zod';
import type { User, Room, Student, Presence, ScreenRequest, MonitoringEvent } from '@icpc/shared';
import { Store, publicUser, hashPassword, checkPassword, audit, digest, now, id, type Session, type StoredUser, type State } from './store';
import { CfService, contestRef } from './cf';
import { ExitCodes } from './exit-codes';

class HttpError extends Error {constructor(readonly status:number,readonly code:string,message:string){super(message);}}
function fail(status:number,code:string,message:string):never {throw new HttpError(status,code,message);}
const text=z.string().trim().min(1).max(160);
const handle=z.string().trim().max(64).regex(/^[a-zA-Z0-9_.-]*$/);
const date=z.string().datetime();
const roomFields={name:text,contestUrl:z.string().max(300).refine(value=>{try{contestRef(value);return true;}catch{return false;}},'Use a canonical HTTPS Codeforces contest URL'),startAt:date,endAt:date,allowedHosts:z.array(z.string().max(253).regex(/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/)).max(50).refine(hosts=>hosts.includes('codeforces.com'),'Allowed hosts must include codeforces.com'),allowedApps:z.array(text).max(100)};
const roomSchema=z.object(roomFields).strict();
const eventSchema=z.object({id:z.string().uuid(),kind:z.string().min(1).max(64),at:date,details:z.record(z.string(),z.unknown()).refine(x=>JSON.stringify(x).length<=8192,'Event details too large')}).strict();
type Auth={user:StoredUser;session:Session};
type Peer={ws:WebSocket;auth?:Auth;alive:boolean};
export interface ServerOptions {dataDir?:string;adminUsername?:string;adminPassword?:string;origins?:string[];heartbeatTimeoutMs?:number;sessionTtlMs?:number;cf?:CfService;webDist?:string;screenTtlMs?:number;tls?:TlsOptions;publicDeployment?:PublicDeployment;allowSetup?:boolean;ignoreEnvironment?:boolean}
export async function createApplication(options:ServerOptions={}) {
  const password=options.adminPassword??(options.ignoreEnvironment?undefined:process.env.ADMIN_PASSWORD);
  const store=new Store(options.dataDir??process.env.DATA_DIR??resolve('data'));
  await store.init((options.adminUsername??process.env.ADMIN_USERNAME??'admin').trim().toLowerCase(),password);
  if(!store.state.users.some(u=>u.role==='admin')&&!options.allowSetup)throw new Error('ADMIN_PASSWORD must be set before server startup');
  const unknownPasswordHash=await hashPassword(randomBytes(32).toString('hex'));
  const app=express();app.disable('x-powered-by');
  const server=options.tls?createHttpsServer(options.tls,app):createServer(app);
  const origins=options.origins??(process.env.ALLOWED_ORIGINS??'http://localhost:5173,http://127.0.0.1:5173,http://localhost:4000,http://127.0.0.1:4000,icpc-desktop://trusted').split(',');
  const cf=options.cf??new CfService({key:process.env.CF_API_KEY,secret:process.env.CF_API_SECRET});
  const presence=new Map<string,Presence>();
  const screens=new Map<string,ScreenRequest>();
  const screenOwners=new Map<string,string>();
  const lastFrames=new Map<string,number>();
  const activatedAt=new Map<string,number>();
  const peers=new Set<Peer>();
  const loginAttempts=new Map<string,{count:number;until:number}>();
  const exitCodes=new ExitCodes();
  const heartbeatTimeout=options.heartbeatTimeoutMs??30000;
  let sweepRunning=false;
  function authenticate(token:string):Auth {
    if(!token || token.length>256) return fail(401,'UNAUTHENTICATED','Authentication required');
    const session=store.state.sessions.find(s=>s.tokenHash===digest(token)&&Date.parse(s.expiresAt)>Date.now());
    const user=session&&store.state.users.find(u=>u.id===session.userId);
    if(!session || !user)return fail(401,'UNAUTHENTICATED','Invalid or expired session');
    return {session,user};
  }
  const auth=(res:Response)=>res.locals.auth as Auth;
  function send(peer:Peer,type:string,data:unknown) {
    if(peer.ws.readyState===WebSocket.OPEN && peer.ws.bufferedAmount<1024*1024)peer.ws.send(JSON.stringify({type,data,at:now()}));
  }
  function broadcast(type:string,data:unknown,studentId?:string) {
    for(const peer of peers) if(peer.auth && (peer.auth.user.role==='admin'||peer.auth.user.id===studentId))send(peer,type,data);
  }
  function student(user:StoredUser):Student {return {...publicUser(user),presence:presence.get(user.id)??{studentId:user.id,online:false,lastSeenAt:null}};}
  function stopScreens(predicate:(screen:ScreenRequest)=>boolean,reason:string,status:ScreenRequest['status']='stopped') {
    for(const screen of screens.values())if(['pending','active'].includes(screen.status)&&predicate(screen)) {screen.status=status;screen.reason=reason;broadcast('screen.updated',screen,screen.studentId);}
  }
  async function markOffline(userId:string,reason:string) {
    const value=presence.get(userId);if(!value?.online)return;
    const user=store.state.users.find(u=>u.id===userId);if(!user?.roomId)return;
    value.online=false;
    try {
      const alert=await store.mutate(state=>{const at=now();const alert={id:id(),studentId:userId,roomId:user.roomId!,kind:'connection_lost',details:{reason},status:'open' as const,createdAt:at,updatedAt:at};state.alerts.push(alert);return alert;});
      stopScreens(s=>s.studentId===userId,reason,'failed');broadcast('student.updated',student(user));broadcast('alert.updated',alert);
    } catch(error) {if(presence.get(userId)===value)value.online=true;throw error;}
  }
  app.use((req,res,next)=>{
    res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('Cache-Control','no-store');
    const origin=req.headers.origin;
    if(origin && !origins.includes(origin))return res.status(403).json({error:{code:'ORIGIN_FORBIDDEN',message:'Origin not permitted'}});
    if(origin){res.setHeader('Access-Control-Allow-Origin',origin);res.setHeader('Vary','Origin');res.setHeader('Access-Control-Allow-Headers','Authorization, Content-Type');res.setHeader('Access-Control-Allow-Methods','GET, POST, PATCH, OPTIONS');}
    if(req.method==='OPTIONS')return res.sendStatus(204);
    next();
  });
  app.use('/api/screen/:id/frame',express.json({limit:'300kb'}));
  app.use(express.json({limit:'1mb'}));
  const route=(handler:(req:Request,res:Response)=>unknown)=>(req:Request,res:Response,next:NextFunction)=>{Promise.resolve().then(()=>handler(req,res)).catch(next);};
  app.get('/api/health',(_req,res)=>res.json({ok:true}));
  if(options.publicDeployment)app.get('/api/deployment',(_req,res)=>res.json({version:1,deploymentId:options.publicDeployment!.deploymentId,name:options.publicDeployment!.displayName,setupRequired:!store.state.users.some(u=>u.role==='admin')}));
  app.post('/api/auth/login',route(async(req,res)=>{
    const input=z.object({username:text,password:z.string().min(1).max(512)}).parse(req.body);
    const key=`${req.ip}:${input.username.toLowerCase()}`;
    const ipKey=`ip:${req.ip}`;
    for(const [k,v]of loginAttempts)if(v.until<Date.now())loginAttempts.delete(k);
    if(loginAttempts.size>10000)fail(429,'THROTTLED','Login capacity exceeded');
    for(const [k,max]of [[key,15],[`account:${input.username.toLowerCase()}`,15],[ipKey,240],['global',600]] as const) {
      const attempt=loginAttempts.get(k)??{count:0,until:Date.now()+60000};attempt.count++;loginAttempts.set(k,attempt);
      if(attempt.count>max)fail(429,'THROTTLED','Too many login attempts; retry in one minute');
    }
    const user=store.state.users.find(u=>u.username===input.username.toLowerCase());
    // Scrypt also runs for unknown users to reduce account enumeration timing.
    const valid=await checkPassword(input.password,user?.passwordHash??unknownPasswordHash);
    if(!user||!valid)fail(401,'BAD_CREDENTIALS','Invalid username or password');
    const token=randomBytes(32).toString('base64url');
    const session:Session={id:id(),userId:user.id,tokenHash:digest(token),createdAt:now(),expiresAt:new Date(Date.now()+(options.sessionTtlMs??12*60*60*1000)).toISOString()};
    await store.mutate(state=>{state.sessions=state.sessions.filter(s=>Date.parse(s.expiresAt)>Date.now());if(state.sessions.length>=2000)fail(409,'SESSION_CAPACITY','Session capacity reached');state.sessions.push(session);if(user.role==='admin')audit(state,user.id,session.id,'admin.login');});
    res.json({token,user:publicUser(user)});
  }));
  app.use('/api',(req,res,next)=>{try{res.locals.auth=authenticate(req.headers.authorization?.replace(/^Bearer /,'')??'');next();}catch(error){next(error);}});
  const admin=(req:Request,res:Response,next:NextFunction)=>{if(auth(res).user.role!=='admin')return next(new HttpError(403,'FORBIDDEN','Administrator access required'));next();};
  const learner=(req:Request,res:Response,next:NextFunction)=>{if(auth(res).user.role!=='student')return next(new HttpError(403,'FORBIDDEN','Student access required'));next();};
  app.get('/api/auth/me',(_req,res)=>res.json(publicUser(auth(res).user)));
  app.post('/api/auth/logout',route(async(_req,res)=>{
    const {user,session}=auth(res);await store.mutate(state=>{state.sessions=state.sessions.filter(s=>s.id!==session.id);if(user.role==='admin')audit(state,user.id,session.id,'admin.logout');});
    stopScreens(s=>screenOwners.get(s.id)===session.id||s.studentId===user.id,'Session logged out');
    for(const peer of peers)if(peer.auth?.session.id===session.id)peer.ws.close(1000,'Logged out');
    if(user.role==='student')await markOffline(user.id,'Student logged out');res.json({ok:true});
  }));
  app.get('/api/rooms',admin,(_req,res)=>res.json(store.state.rooms));
  app.post('/api/rooms',admin,route(async(req,res)=>{
    const input=roomSchema.parse(req.body);if(Date.parse(input.endAt)<=Date.parse(input.startAt))fail(400,'VALIDATION','Room end must be after start');
    const room:Room={...input,id:id(),createdAt:now()};const {user,session}=auth(res);
    await store.mutate(state=>{if(state.rooms.length>=100)fail(409,'CAPACITY','Room capacity reached');state.rooms.push(room);audit(state,user.id,session.id,'room.create',room.id);});broadcast('room.updated',room);res.status(201).json(room);
  }));
  app.patch('/api/rooms/:id',admin,route(async(req,res)=>{
    const patch=roomSchema.partial().parse(req.body);const {user,session}=auth(res);
    const room=await store.mutate(state=>{const room=state.rooms.find(r=>r.id===req.params.id);if(!room)return fail(404,'NOT_FOUND','Room not found');Object.assign(room,patch);if(Date.parse(room.endAt)<=Date.parse(room.startAt))fail(400,'VALIDATION','Room end must be after start');audit(state,user.id,session.id,'room.update',room.id);return room;});
    cf.invalidate(room.id);broadcast('room.updated',room);
    for(const peer of peers)if(peer.auth?.user.roomId===room.id)send(peer,'room.updated',room);res.json(room);
  }));
  app.post('/api/rooms/:id/roster',admin,route(async(req,res)=>{
    const input=z.object({students:z.array(z.object({displayName:text,username:z.string().trim().min(1).max(64).regex(/^[a-zA-Z0-9_.-]+$/).optional(),handle:handle.optional(),seat:z.string().trim().max(64).optional()}).strict()).min(1).max(500)}).strict().parse(req.body);
    const passwordHash=await hashPassword('123');const {user,session}=auth(res);
    const users=await store.mutate(state=>{
      if(!state.rooms.some(r=>r.id===req.params.id))fail(404,'NOT_FOUND','Room not found');
      if(state.users.length+input.students.length>5000)fail(409,'CAPACITY','Student capacity reached');
      const used=new Set(state.users.map(u=>u.username));
      const explicit=input.students.filter(s=>s.username).map(s=>s.username!.toLowerCase());
      if(new Set(explicit).size!==explicit.length || explicit.some(s=>used.has(s)))fail(409,'DUPLICATE_USERNAME','Explicit username already exists');
      for(const name of explicit)used.add(name);
      const imported=input.students.map(row=>{
        let username=row.username?.toLowerCase();
        if(!username){const base=row.displayName.normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[đĐ]/g,'d').toLowerCase().replace(/[^a-z0-9]+/g,'.').replace(/^\.+|\.+$/g,'').slice(0,50)||'student';username=base;let suffix=2;while(used.has(username))username=`${base}${suffix++}`;used.add(username);}
        const created:StoredUser={id:id(),role:'student',username,displayName:row.displayName,roomId:req.params.id as string,handle:row.handle,seat:row.seat,passwordHash};state.users.push(created);return publicUser(created);
      });audit(state,user.id,session.id,'roster.import',req.params.id as string,{count:imported.length});return imported;
    });res.status(201).json({students:users,initialPassword:'123'});
  }));
  app.get('/api/students',admin,(req,res)=>res.json(store.state.users.filter(u=>u.role==='student'&&(!req.query.roomId||u.roomId===req.query.roomId)).map(student)));
  app.post('/api/admin/students/:id/exit-code',admin,route(async(req,res)=>{
    const studentId=z.string().uuid().parse(req.params.id);
    if(!store.state.users.some(user=>user.id===studentId&&user.role==='student'))fail(404,'NOT_FOUND','Student not found');
    const {user,session}=auth(res);
    await store.mutate(state=>audit(state,user.id,session.id,'student.exit_code.issue',studentId));
    res.json(exitCodes.issue(studentId));
  }));
  app.get('/api/alerts',admin,(req,res)=>res.json(store.state.alerts.filter(a=>!req.query.roomId||a.roomId===req.query.roomId)));
  app.patch('/api/alerts/:id',admin,route(async(req,res)=>{
    const {status}=z.object({status:z.enum(['open','acknowledged','in_progress','resolved'])}).strict().parse(req.body);const {user,session}=auth(res);
    const alert=await store.mutate(state=>{const alert=state.alerts.find(a=>a.id===req.params.id);if(!alert)return fail(404,'NOT_FOUND','Alert not found');const previous=alert.status;alert.status=status;alert.updatedAt=now();alert.updatedBy=user.id;audit(state,user.id,session.id,'alert.transition',alert.id,{previous,status});return alert;});broadcast('alert.updated',alert);res.json(alert);
  }));
  app.get('/api/audit',admin,(_req,res)=>res.json(store.state.audit));
  app.get('/api/student/config',learner,(_req,res)=>{const user=auth(res).user;const room=store.state.rooms.find(r=>r.id===user.roomId);if(!room)return res.status(404).json({error:{code:'NOT_FOUND',message:'Assigned room not found'}});res.json({user:publicUser(user),room});});
  app.post('/api/student/exit',learner,route(async(req,res)=>{
    const {code}=z.object({code:z.string().regex(/^\d{6}$/)}).strict().parse(req.body);
    const {user,session}=auth(res);const result=exitCodes.consume(user.id,code);
    if(result==='locked')fail(429,'EXIT_CODE_LOCKED','Too many incorrect attempts; ask an administrator for a new exit code');
    if(result!=='accepted')fail(400,'INVALID_EXIT_CODE','Exit code is invalid or expired');
    await store.mutate(state=>audit(state,user.id,session.id,'student.exit',user.id));
    res.json({ok:true});
  }));
  app.patch('/api/student/profile',learner,route(async(req,res)=>{
    const patch=z.object({handle:handle.optional(),seat:z.string().trim().max(64).optional()}).strict().parse(req.body);
    const user=await store.mutate(state=>{const user=state.users.find(u=>u.id===auth(res).user.id)!;Object.assign(user,patch);return user;});broadcast('student.updated',student(user));res.json(publicUser(user));
  }));
  app.post('/api/student/heartbeat',learner,route((req,res)=>{
    const input=z.object({platform:z.string().max(64),appVersion:z.string().max(64),capabilities:z.array(z.string().max(64)).max(30)}).strict().parse(req.body);const user=auth(res).user;
    presence.set(user.id,{studentId:user.id,online:true,lastSeenAt:now(),...input});broadcast('student.updated',student(user));res.json({ok:true,serverTime:now()});
  }));
  app.post('/api/student/events',learner,route(async(req,res)=>{
    const {events}=z.object({events:z.array(eventSchema).max(100)}).strict().parse(req.body);const {user}=auth(res);
    const result=await store.mutate(state=>{
      const seen=new Set(state.events.filter(e=>e.studentId===user.id).map(e=>e.event.id));const alerts=[];
      for(const event of events){if(seen.has(event.id))continue;seen.add(event.id);state.events.push({studentId:user.id,event});const at=now();const alert={id:id(),studentId:user.id,roomId:user.roomId!,kind:event.kind,details:{...event.details,eventId:event.id,eventAt:event.at},status:'open' as const,createdAt:at,updatedAt:at};state.alerts.push(alert);alerts.push(alert);}
      return {acceptedIds:events.map(e=>e.id),alerts};
    });for(const alert of result.alerts)broadcast('alert.updated',alert);res.json({acceptedIds:result.acceptedIds});
  }));
  function findScreen(req:Request,res:Response,ownerOnly=false) {
    const screen=screens.get(req.params.id as string);if(!screen)return fail(404,'NOT_FOUND','Screen request not found');
    const {user,session}=auth(res);
    if(user.role==='student'?screen.studentId!==user.id:ownerOnly&&screenOwners.get(screen.id)!==session.id)fail(403,'FORBIDDEN','Screen request belongs to another session');
    return screen;
  }
  app.post('/api/screen/requests',admin,route((req,res)=>{
    const {studentId}=z.object({studentId:z.string().uuid()}).strict().parse(req.body);const user=store.state.users.find(u=>u.id===studentId&&u.role==='student');
    if(!user)fail(404,'NOT_FOUND','Student not found');
    if(!presence.get(studentId)?.online)fail(409,'OFFLINE','Student is offline');
    const active=[...screens.values()].filter(s=>['pending','active'].includes(s.status));
    if(active.length>=2||active.some(s=>s.studentId===studentId))fail(409,'SCREEN_CAPACITY','At most two screen previews and one per student are permitted');
    const request:ScreenRequest={id:id(),studentId,requestedBy:auth(res).user.id,status:'pending',createdAt:now(),expiresAt:new Date(Date.now()+(options.screenTtlMs??90000)).toISOString()};screens.set(request.id,request);screenOwners.set(request.id,auth(res).session.id);broadcast('screen.requested',request,studentId);broadcast('screen.updated',request,studentId);res.status(201).json(request);
  }));
  app.get('/api/screen/requests',(_req,res)=>{const {user}=auth(res);res.json([...screens.values()].filter(s=>user.role==='admin'||s.studentId===user.id));});
  app.post('/api/screen/:id/respond',learner,route((req,res)=>{
    const input=z.object({accepted:z.boolean(),reason:z.string().max(300).optional()}).strict().parse(req.body);const request=findScreen(req,res);
    if(request.status!=='pending'||Date.parse(request.expiresAt)<=Date.now())fail(409,'SCREEN_STATE','Request is no longer pending');
    request.status=input.accepted?'active':(input.reason?.startsWith('failed:')?'failed':'declined');
    if(input.accepted)activatedAt.set(request.id,Date.now());
    request.reason=input.reason;broadcast('screen.updated',request,request.studentId);res.json(request);
  }));
  app.post('/api/screen/:id/frame',learner,route((req,res)=>{
    const input=z.object({capturedAt:date,jpeg:z.string().max(280000)}).strict().parse(req.body);const request=findScreen(req,res);
    if(request.status!=='active'||Date.parse(request.expiresAt)<=Date.now())fail(409,'SCREEN_STATE','Fresh consent and an active screen request are required');
    if(Date.now()-(lastFrames.get(request.id)??0)<1000)fail(429,'FRAME_RATE','At most one frame per second');
    const encoded=input.jpeg.replace(/^data:image\/jpeg;base64,/,'');
    if(!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)||encoded.length%4!==0)fail(400,'INVALID_FRAME','Invalid JPEG encoding');
    const bytes=Buffer.from(encoded,'base64');
    if(bytes.length>200*1024||bytes.length<4||bytes[0]!==0xff||bytes[1]!==0xd8||bytes.at(-2)!==0xff||bytes.at(-1)!==0xd9)fail(400,'INVALID_FRAME','JPEG must be at most 200 KiB');
    const dimensions=jpegDimensions(bytes);if(!dimensions||dimensions.width>1280||dimensions.height>720)fail(400,'INVALID_FRAME','JPEG dimensions must be at most 1280 by 720');
    lastFrames.set(request.id,Date.now());
    for(const peer of peers)if(peer.auth?.session.id===screenOwners.get(request.id)&&peer.ws.bufferedAmount<256*1024)send(peer,'screen.frame',{requestId:request.id,studentId:request.studentId,capturedAt:input.capturedAt,jpeg:encoded});
    res.json({ok:true});
  }));
  app.post('/api/screen/:id/stop',route((req,res)=>{const input=z.object({reason:z.string().max(300).optional()}).strict().parse(req.body??{});const screen=findScreen(req,res,true);stopScreens(s=>s.id===screen.id,input.reason??'Stopped by participant',input.reason?.startsWith('failed:')?'failed':'stopped');res.json(screen);}));
  function findRoom(req:Request,res:Response) {const room=store.state.rooms.find(r=>r.id===req.params.id);if(!room)return fail(404,'NOT_FOUND','Room not found');if(auth(res).user.role==='student'&&auth(res).user.roomId!==room.id)fail(403,'FORBIDDEN','Only your assigned room standings are available');return room;}
  app.get('/api/rooms/:id/standings',route((req,res)=>{const room=findRoom(req,res);res.json(cf.get(room.id));}));
  app.post('/api/rooms/:id/standings/refresh',admin,route(async(req,res)=>{const room=findRoom(req,res);const result=await cf.refresh(room);broadcast('standings.updated',{roomId:room.id,updatedAt:result.updatedAt});res.json(result);}));
  app.get('/api/rooms/:id/resolver',admin,route(async(req,res)=>{try{res.json(await cf.resolver(findRoom(req,res)));}catch(error){if(error instanceof HttpError)throw error;fail(409,'RESOLVER_UNAVAILABLE',error instanceof Error?error.message:'Resolver unavailable');}}));
  app.use('/api',(_req,res)=>res.status(404).json({error:{code:'NOT_FOUND',message:'Endpoint not found'}}));
  const webDist=options.webDist??resolve('apps/web/dist');
  if(existsSync(webDist)){app.use(express.static(webDist,{index:false}));app.get('*',(_req,res)=>res.sendFile(resolve(webDist,'index.html')));}
  app.use((error:unknown,_req:Request,res:Response,_next:NextFunction)=>{
    if(res.headersSent)return;
    if(error instanceof ZodError)return res.status(400).json({error:{code:'VALIDATION',message:error.issues.map(i=>`${i.path.join('.')}: ${i.message}`).join('; ')}});
    if(error instanceof HttpError)return res.status(error.status).json({error:{code:error.code,message:error.message}});
    if((error as {type?:string})?.type==='entity.too.large')return res.status(413).json({error:{code:'BODY_TOO_LARGE',message:'Request body too large'}});
    if(error instanceof SyntaxError)return res.status(400).json({error:{code:'INVALID_JSON',message:'Invalid JSON body'}});
    console.error('Request failed:',error instanceof Error?error.name:'UnknownError');res.status(500).json({error:{code:'INTERNAL',message:'Internal server error'}});
  });
  const wss=new WebSocketServer({noServer:true,maxPayload:16*1024});
  server.on('upgrade',(req,socket,head)=>{
    if(req.url!=='/ws'||!req.headers.origin||!origins.includes(req.headers.origin)){socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');socket.destroy();return;}
    wss.handleUpgrade(req,socket,head,ws=>wss.emit('connection',ws,req));
  });
  wss.on('connection',ws=>{
    const peer:Peer={ws,alive:true};peers.add(peer);
    const timeout=setTimeout(()=>{if(!peer.auth)ws.close(1008,'Authentication required');},5000);timeout.unref();
    ws.on('pong',()=>{peer.alive=true;});
    ws.on('message',buffer=>{
      try {if(peer.auth)throw new Error('REST is authoritative');const input=z.object({type:z.literal('auth'),token:z.string().max(256)}).strict().parse(JSON.parse(buffer.toString()));peer.auth=authenticate(input.token);clearTimeout(timeout);send(peer,'ready',{userId:peer.auth.user.id,role:peer.auth.user.role});}
      catch{ws.close(1008,'Invalid authentication or message');}
    });
    ws.on('error',()=>ws.terminate());
    ws.on('close',()=>{clearTimeout(timeout);peers.delete(peer);if(peer.auth){const {user,session}=peer.auth;stopScreens(s=>screenOwners.get(s.id)===session.id||s.studentId===user.id,'Connection closed','failed');}});
  });
  async function sweep() {
    if(sweepRunning)return;sweepRunning=true;
    try {
      exitCodes.sweep();
      for(const [studentId,value]of presence)if(value.online&&Date.now()-Date.parse(value.lastSeenAt!)>heartbeatTimeout)await markOffline(studentId,'Heartbeat timeout');
      stopScreens(s=>Date.parse(s.expiresAt)<=Date.now(),'Screen preview expired','expired');
      stopScreens(s=>s.status==='active'&&Date.now()-(lastFrames.get(s.id)??activatedAt.get(s.id)??Date.now())>15000,'No screen frames received','failed');
      for(const [key,screen]of screens)if(Date.now()-Date.parse(screen.expiresAt)>5*60*1000){screens.delete(key);screenOwners.delete(key);lastFrames.delete(key);activatedAt.delete(key);}
      for(const peer of peers)if(peer.auth && !store.state.sessions.some(s=>s.id===peer.auth!.session.id&&Date.parse(s.expiresAt)>Date.now()))peer.ws.close(1008,'Session expired');
    } finally{sweepRunning=false;}
  }
  const sweepTimer=setInterval(()=>{void sweep().catch(()=>console.error('Presence sweep failed'));},1000);sweepTimer.unref();
  const pingTimer=setInterval(()=>{for(const peer of peers){if(!peer.alive){peer.ws.terminate();continue;}peer.alive=false;peer.ws.ping();}},15000);pingTimer.unref();
  let polling=false;
  const pollTimer=setInterval(()=>{if(polling||![...peers].some(p=>p.auth))return;polling=true;void Promise.all(store.state.rooms.map(async room=>{const result=await cf.refresh(room);broadcast('standings.updated',{roomId:room.id,updatedAt:result.updatedAt});})).finally(()=>{polling=false;});},15000);pollTimer.unref();
  async function close(){clearInterval(sweepTimer);clearInterval(pingTimer);clearInterval(pollTimer);for(const peer of peers)peer.ws.terminate();await new Promise<void>(done=>wss.close(()=>done()));if(server.listening){server.closeIdleConnections();await new Promise<void>((done,reject)=>server.close(error=>error?reject(error):done()));}await store.flush();}
  return {app,server,wss,store,cf,presence,screens,sweep,close};
}
// Minimal structural parser: reject truncated JPEG segments and inspect actual SOF dimensions.
export function jpegDimensions(bytes:Buffer):{width:number;height:number}|null {
  let offset=2;
  while(offset+4<bytes.length) {
    if(bytes[offset]!==0xff)return null;
    while(bytes[offset]===0xff)offset++;
    const marker=bytes[offset++];
    if(marker===0xd9||marker===0xda)return null;
    if(marker===0x01 || (marker>=0xd0&&marker<=0xd7))continue;
    if(offset+2>bytes.length)return null;const length=bytes.readUInt16BE(offset);
    if(length<2||offset+length>bytes.length)return null;
    if([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)) {
      if(length<8)return null;
      const height=bytes.readUInt16BE(offset+3),width=bytes.readUInt16BE(offset+5);
      return width>0&&height>0?{width,height}:null;
    }
    offset+=length;
  }
  return null;
}
export const createApp=createApplication;
