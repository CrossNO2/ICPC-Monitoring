import { afterAll, expect, test } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import { createApplication } from '../../apps/server/src/app';
import { CfService } from '../../apps/server/src/cf';

const dir = await mkdtemp(join(tmpdir(), 'icpc-integration-'));
const secret = `qa-${randomUUID()}`;
let instance: Awaited<ReturnType<typeof createApplication>>;
let base = '';
const sockets: WebSocket[] = [];
async function start(cf?: CfService) {
  instance = await createApplication({ dataDir: dir, adminPassword: secret, heartbeatTimeoutMs: 30000, cf });
  await new Promise<void>(resolve => instance.server.listen(0, '127.0.0.1', resolve));
  const address = instance.server.address();
  if (!address || typeof address === 'string') throw new Error('No listener');
  base = `http://127.0.0.1:${address.port}`;
}
async function request(path: string, method = 'GET', body?: unknown, token?: string) {
  const response = await fetch(`${base}/api${path}`, { method, headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(token ? { authorization: `Bearer ${token}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: response.status, body: await response.json() as any };
}
async function login(username: string, password: string) {
  const result = await request('/auth/login', 'POST', { username, password });
  expect(result.status).toBe(200);
  return result.body.token as string;
}
async function socket(token: string) {
  const ws = new WebSocket(base.replace('http:', 'ws:') + '/ws', { origin: 'http://localhost:5173' });
  const messages: any[] = [];
  sockets.push(ws);
  ws.on('message', data => messages.push(JSON.parse(data.toString())));
  await new Promise<void>((resolve, reject) => { ws.once('open', () => { ws.send(JSON.stringify({ type: 'auth', token })); resolve(); }); ws.once('error', reject); });
  await waitFor(() => messages.some(m => m.type === 'ready'));
  return messages;
}
async function waitFor(predicate: () => boolean) {
  const until = Date.now() + 3000;
  while (!predicate()) { if (Date.now() > until) throw new Error('Timed out waiting for event'); await new Promise(r => setTimeout(r, 10)); }
}
afterAll(async () => { for (const ws of sockets) ws.terminate(); if (instance) await instance.close(); await rm(dir, { recursive: true, force: true }); });

test('60 students, shared proctors, replay, consent and persistence through real HTTP and WebSocket', async () => {
  await start();
  expect((await request('/rooms')).status).toBe(401);
  const admin1 = await login('admin', secret), admin2 = await login('admin', secret);
  const messages1 = await socket(admin1), messages2 = await socket(admin2);
  const room = await request('/rooms', 'POST', {name:'Integration',contestUrl:'https://codeforces.com/contest/123',startAt:'2026-01-01T00:00:00.000Z',endAt:'2026-01-01T05:00:00.000Z',allowedHosts:['codeforces.com'],allowedApps:['Code.exe']}, admin1);
  expect(room.status).toBe(201);
  const roomId = room.body.id;
  const roster = await request(`/rooms/${roomId}/roster`, 'POST', {students:Array.from({length:60}, (_,i)=>({displayName:i<2?'Đặng Ánh':`Student ${i}`, username:i<2?undefined:`student${i}`}))}, admin1);
  expect(roster.status).toBe(201);
  expect(roster.body.initialPassword).toBe('123');
  expect(roster.body.students.slice(0,2).map((s:any)=>s.username)).toEqual(['dang.anh','dang.anh2']);
  expect(JSON.stringify(roster.body)).not.toMatch(/passwordHash|tokenHash/);
  const invalid = await request(`/rooms/${roomId}/roster`, 'POST', {students:[{displayName:'Would be added',username:'newuser'},{displayName:'Collision',username:'student2'}]}, admin1);
  expect(invalid.status).toBe(409);
  expect((await request(`/students?roomId=${roomId}`, 'GET', undefined, admin1)).body).toHaveLength(60);
  const tokens = await Promise.all(roster.body.students.map((s:any)=>login(s.username,'123')));
  expect((await request('/rooms','GET',undefined,tokens[0])).status).toBe(403);
  expect((await request('/student/config','GET',undefined,admin1)).status).toBe(403);
  const heartbeats = await Promise.all(tokens.map((token:string)=>request('/student/heartbeat','POST',{platform:'test',appVersion:'1',capabilities:[]},token)));
  expect(heartbeats.every(x=>x.status===200)).toBe(true);
  const students = (await request(`/students?roomId=${roomId}`,'GET',undefined,admin2)).body;
  expect(students.filter((s:any)=>s.presence.online)).toHaveLength(60);
  const event = {id:randomUUID(),kind:'navigation_blocked',at:new Date().toISOString(),details:{destination:'blocked.example'}};
  expect((await request('/student/events','POST',{events:[event]},tokens[0])).body.acceptedIds).toEqual([event.id]);
  expect((await request('/student/events','POST',{events:[event]},tokens[0])).body.acceptedIds).toEqual([event.id]);
  const alerts = (await request('/alerts','GET',undefined,admin2)).body.filter((a:any)=>a.details.eventId===event.id);
  expect(alerts).toHaveLength(1);
  await waitFor(()=>messages1.some(m=>m.type==='alert.updated'&&m.data.id===alerts[0].id)&&messages2.some(m=>m.type==='alert.updated'&&m.data.id===alerts[0].id));
  expect((await request(`/alerts/${alerts[0].id}`,'PATCH',{status:'acknowledged'},admin1)).status).toBe(200);
  expect((await request(`/alerts/${alerts[0].id}`,'PATCH',{status:'resolved'},admin2)).status).toBe(200);
  await waitFor(()=>messages1.some(m=>m.type==='alert.updated'&&m.data.id===alerts[0].id&&m.data.status==='resolved'));
  const audit=(await request('/audit','GET',undefined,admin1)).body.filter((x:any)=>x.action==='alert.transition'&&x.targetId===alerts[0].id);
  expect(audit).toHaveLength(2); expect(audit[0].sessionId).not.toBe(audit[1].sessionId);
  const first=await request('/screen/requests','POST',{studentId:students[0].id},admin1);
  expect(first.status).toBe(201);
  const id=first.body.id;
  expect((await request(`/screen/${id}/frame`,'POST',{capturedAt:new Date().toISOString(),jpeg:'AAAA'},tokens[0])).status).toBe(409);
  expect((await request(`/screen/${id}/respond`,'POST',{accepted:true},tokens[1])).status).toBe(403);
  expect((await request(`/screen/${id}/stop`,'POST',{},admin2)).status).toBe(403);
  expect((await request('/screen/requests','POST',{studentId:students[0].id},admin1)).status).toBe(409);
  const second=await request('/screen/requests','POST',{studentId:students[1].id},admin2);
  expect(second.status).toBe(201);
  expect((await request('/screen/requests','POST',{studentId:students[2].id},admin1)).status).toBe(409);
  expect((await request(`/screen/${id}/respond`,'POST',{accepted:true},tokens[0])).status).toBe(200);
  expect((await request(`/screen/${id}/frame`,'POST',{capturedAt:new Date().toISOString(),jpeg:'AAAA'},tokens[0])).status).toBe(400);
  // Minimal structurally valid JPEG SOF segment, 1x1. The server relays bytes, it does not decode pixels.
  const jpeg=Buffer.from([0xff,0xd8,0xff,0xc0,0,8,8,0,1,0,1,1,0xff,0xd9]).toString('base64');
  expect((await request(`/screen/${id}/frame`,'POST',{capturedAt:new Date().toISOString(),jpeg},tokens[0])).status).toBe(200);
  await waitFor(()=>messages1.some(m=>m.type==='screen.frame'&&m.data.requestId===id));
  expect(messages2.some(m=>m.type==='screen.frame'&&m.data.requestId===id)).toBe(false);
  expect((await request(`/screen/${id}/frame`,'POST',{capturedAt:new Date().toISOString(),jpeg},tokens[0])).status).toBe(429);
  expect((await request(`/screen/${id}/stop`,'POST',{},tokens[0])).status).toBe(200);
  const state=await readFile(join(dir,'state.json'),'utf8');
  expect(state).not.toContain('"passwordHash":"123"'); expect(state).not.toContain(admin1);
  for(const ws of sockets) ws.terminate();
  await instance.close(); await start();
  const restarted = await login('admin',secret);
  expect((await request('/rooms','GET',undefined,restarted)).body.some((r:any)=>r.id===roomId)).toBe(true);
  const after=(await request(`/students?roomId=${roomId}`,'GET',undefined,restarted)).body;
  expect(after).toHaveLength(60); expect(after.every((s:any)=>!s.presence.online)).toBe(true);
  expect((await request('/alerts','GET',undefined,restarted)).body.find((a:any)=>a.id===alerts[0].id).status).toBe('resolved');
}, 60000);

test('frozen standings HTTP response excludes hidden results for official and unofficial participants', async () => {
  await instance.close();
  const problem={contestId:123,index:'A',name:'A',type:'PROGRAMMING',points:100};
  const parties=['CONTESTANT','PRACTICE'].map((participantType,i)=>({contestId:123,members:[{handle:`team${i}`}],participantType,ghost:false}));
  const contest={id:123,name:'Fixture',type:'ICPC',phase:'CODING',frozen:true,durationSeconds:18000,freezeDurationSeconds:3600,relativeTimeSeconds:15000};
  const rows=parties.map(party=>({party,rank:1,points:777,penalty:888,successfulHackCount:0,unsuccessfulHackCount:0,problemResults:[{points:777,rejectedAttemptCount:3,type:'FINAL'}]}));
  const submissions=parties.map((author,i)=>({id:9000+i,contestId:123,creationTimeSeconds:0,relativeTimeSeconds:15000,problem,author,programmingLanguage:'C++',verdict:'OK',passedTestCount:99,timeConsumedMillis:0,memoryConsumedBytes:0,points:777}));
  const urls:string[]=[];
  const fakeFetch:typeof fetch=async input=>{const url=String(input);urls.push(url);return new Response(JSON.stringify({status:'OK',result:url.includes('contest.standings')?{contest,problems:[problem],rows}:submissions}),{status:200,headers:{'content-type':'application/json'}})};
  await start(new CfService({fetch:fakeFetch,spacingMs:0,key:'key-fixture',secret:'secret-fixture'}));
  const admin=await login('admin',secret);
  const rooms=(await request('/rooms','GET',undefined,admin)).body;
  const result=await request(`/rooms/${rooms[0].id}/standings/refresh`,'POST',undefined,admin);
  expect(result.status).toBe(200);
  expect(result.body.snapshot.isFrozenView).toBe(true);
  expect(result.body.snapshot.rows).toHaveLength(2);
  for(const row of result.body.snapshot.rows){expect(row.points).toBe(0);expect(row.cells.A.status).toBe('FROZEN');}
  const serialized=JSON.stringify(result.body);
  expect(serialized).not.toMatch(/777|888|9000|9001|secret-fixture|key-fixture|"verdict"|"passedTestCount"/);
  expect(urls.every(u=>u.startsWith('https://codeforces.com/api/'))).toBe(true);
  expect((await request(`/rooms/${rooms[0].id}/resolver`,'GET',undefined,admin)).status).toBe(409);
}, 15000);

test('expired heartbeat marks student offline, alerts admins and rejects screen requests', async () => {
  await instance.close();
  instance=await createApplication({dataDir:dir,adminPassword:secret,heartbeatTimeoutMs:10});
  await new Promise<void>(resolve=>instance.server.listen(0,'127.0.0.1',resolve));
  const address=instance.server.address(); if(!address||typeof address==='string')throw new Error('No listener'); base=`http://127.0.0.1:${address.port}`;
  const admin=await login('admin',secret), learner=await login('dang.anh','123');
  const user=(await request('/auth/me','GET',undefined,learner)).body;
  expect((await request('/student/heartbeat','POST',{platform:'test',appVersion:'1',capabilities:[]},learner)).status).toBe(200);
  await new Promise(resolve=>setTimeout(resolve,30)); await instance.sweep();
  const student=(await request('/students','GET',undefined,admin)).body.find((s:any)=>s.id===user.id);
  expect(student.presence.online).toBe(false);
  expect((await request('/alerts','GET',undefined,admin)).body.some((a:any)=>a.studentId===user.id&&a.kind==='connection_lost')).toBe(true);
  expect((await request('/screen/requests','POST',{studentId:user.id},admin)).status).toBe(409);
}, 15000);

test('screen timeout starts after consent and expired previews release capacity', async () => {
  await instance.close(); await start();
  const admin=await login('admin',secret), learner=await login('dang.anh','123');
  const student=(await request('/auth/me','GET',undefined,learner)).body;
  await request('/student/heartbeat','POST',{platform:'test',appVersion:'1',capabilities:[]},learner);
  const result=await request('/screen/requests','POST',{studentId:student.id},admin); expect(result.status).toBe(201);
  const state=instance.screens.get(result.body.id)!;
  state.createdAt=new Date(Date.now()-20000).toISOString();
  expect((await request(`/screen/${state.id}/respond`,'POST',{accepted:true},learner)).status).toBe(200);
  await instance.sweep(); expect(state.status).toBe('active');
  state.expiresAt=new Date(Date.now()-1).toISOString(); await instance.sweep(); expect(state.status).toBe('expired');
  expect((await request('/screen/requests','POST',{studentId:student.id},admin)).status).toBe(201);
}, 15000);
