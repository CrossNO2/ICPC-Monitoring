import { afterAll, expect, test } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createServer as createTcpServer } from 'node:net';
import { WebSocket } from 'ws';
import { createApplication } from '../../apps/server/src/app';
import { provisionIdentity } from '../../apps/server/src/identity';
import { DeploymentClient } from '../../apps/desktop/src/tls-trust';

const root = await mkdtemp(join(tmpdir(), 'icpc-live-'));
const identity = await provisionIdentity(join(root, 'identity'), 'Live fixture');
const password = `fixture-${randomUUID()}`;
let app: Awaited<ReturnType<typeof createApplication>> | undefined;
const clients: DeploymentClient[] = [];
const sockets: WebSocket[] = [];
async function start() {
  app = await createApplication({ dataDir: join(root, 'data'), adminPassword: password, ignoreEnvironment: true,
    origins: ['icpc-desktop://trusted'], tls: { key: identity.serverKey, cert: identity.serverCertificate }, publicDeployment: identity.publicDeployment });
  await new Promise<void>(resolve => app!.server.listen(0, '127.0.0.1', resolve));
  const address = app.server.address();
  if (!address || typeof address === 'string') throw new Error('No listener');
  return address.port;
}
function client(port: number) {
  const value = new DeploymentClient(identity.publicDeployment, { address: '127.0.0.1', port });
  clients.push(value); return value;
}
async function until(predicate: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!predicate()) { if (Date.now() > deadline) throw new Error('Timed out waiting for live event'); await new Promise(resolve => setTimeout(resolve, 10)); }
}
async function live(value: DeploymentClient, token: string) {
  const ws = value.socket(); sockets.push(ws);
  const messages: any[] = [];
  ws.on('message', data => messages.push(JSON.parse(data.toString())));
  await new Promise<void>((resolve, reject) => { ws.once('open', () => { ws.send(JSON.stringify({ type: 'auth', token })); resolve(); }); ws.once('error', reject); });
  await until(() => messages.some(message => message.type === 'ready'));
  return messages;
}
afterAll(async () => { for (const ws of sockets) ws.terminate(); for (const value of clients) value.close(); if (app) await app.close(); await rm(root, { recursive: true, force: true }); });

test('production desktop transport authenticates live peers and survives host restart with persisted sessions', async () => {
  const port = await start();
  const manager1 = client(port), manager2 = client(port), student = client(port);
  expect((await student.probe()).deploymentId).toBe(identity.publicDeployment.deploymentId);
  const admin1 = (await manager1.request('/api/auth/login', 'POST', { username: 'admin', password })).token;
  const admin2 = (await manager2.request('/api/auth/login', 'POST', { username: 'admin', password })).token;
  const room = await manager1.request('/api/rooms', 'POST', { name: 'Live', contestUrl: 'https://codeforces.com/contest/123', startAt: '2026-01-01T00:00:00.000Z', endAt: '2026-01-01T05:00:00.000Z', allowedHosts: ['codeforces.com'], allowedApps: [] }, admin1);
  const roster = await manager1.request(`/api/rooms/${room.id}/roster`, 'POST', { students: [{ displayName: 'Student', username: 'student' }] }, admin1);
  const learner = (await student.request('/api/auth/login', 'POST', { username: 'student', password: '123' })).token;
  const first = await live(manager1, admin1), second = await live(manager2, admin2), learnerMessages = await live(student, learner);
  expect(first.find(m => m.type === 'ready').data.role).toBe('admin');
  expect(second.find(m => m.type === 'ready').data.role).toBe('admin');
  expect(learnerMessages.find(m => m.type === 'ready').data.role).toBe('student');
  await student.request('/api/student/heartbeat', 'POST', { platform: 'test', appVersion: '1', capabilities: [] }, learner);
  await until(() => [first, second].every(messages => messages.some(m => m.type === 'student.updated' && m.data.id === roster.students[0].id && m.data.presence.online)));
  const screen = await manager1.request('/api/screen/requests', 'POST', { studentId: roster.students[0].id }, admin1);
  await until(() => learnerMessages.some(m => m.type === 'screen.requested' && m.data.id === screen.id));
  await expect(manager2.request(`/api/screen/${screen.id}/stop`, 'POST', {}, admin2)).rejects.toMatchObject({ status: 403 });
  expect((await manager2.request('/api/auth/me', 'GET', undefined, admin2)).role).toBe('admin');
  const event = { id: randomUUID(), kind: 'navigation_blocked', at: new Date().toISOString(), details: { destination: 'blocked.example' } };
  await student.request('/api/student/events', 'POST', { events: [event] }, learner);
  await until(() => [first, second].every(messages => messages.some(m => m.type === 'alert.updated' && m.data.details.eventId === event.id)));
  const alert = first.find(m => m.type === 'alert.updated' && m.data.details.eventId === event.id).data;
  await manager1.request(`/api/alerts/${alert.id}`, 'PATCH', { status: 'acknowledged' }, admin1);
  await until(() => second.some(m => m.type === 'alert.updated' && m.data.id === alert.id && m.data.status === 'acknowledged'));
  await student.request('/api/student/events', 'POST', { events: [event] }, learner);
  expect((await manager2.request('/api/alerts', 'GET', undefined, admin2)).filter((a: any) => a.details.eventId === event.id)).toHaveLength(1);
  for (const ws of sockets) ws.terminate();
  await app!.close(); app = undefined;
  // Reserve the former port so the restarted host must bind a different port.
  const reservation = createTcpServer();
  await new Promise<void>((resolve, reject) => { reservation.once('error', reject); reservation.listen(port, '127.0.0.1', resolve); });
  let newPort: number;
  try { newPort = await start(); } finally { await new Promise<void>(resolve => reservation.close(() => resolve())); }
  expect(newPort).not.toBe(port);
  const resumedStudent = client(newPort), resumedManager = client(newPort);
  expect((await resumedStudent.probe()).deploymentId).toBe(identity.publicDeployment.deploymentId);
  expect((await resumedStudent.request('/api/student/config', 'GET', undefined, learner)).room.id).toBe(room.id);
  await live(resumedStudent, learner); await live(resumedManager, admin2);
  await resumedStudent.request('/api/student/events', 'POST', { events: [event] }, learner);
  expect((await resumedManager.request('/api/alerts', 'GET', undefined, admin2)).filter((a: any) => a.details.eventId === event.id)).toHaveLength(1);
}, 60000);

test('real server reports revoked manager and expired student sessions as 401 and closes their sockets', async () => {
  const port = (app!.server.address() as { port: number }).port;
  const manager = client(port), student = client(port);
  const adminToken = (await manager.request('/api/auth/login', 'POST', { username: 'admin', password })).token;
  const studentToken = (await student.request('/api/auth/login', 'POST', { username: 'student', password: '123' })).token;
  const adminSocket = manager.socket(), studentSocket = student.socket();
  sockets.push(adminSocket, studentSocket);
  const authenticate = (ws: WebSocket, token: string) => new Promise<void>((resolve, reject) => {
    ws.once('error', reject);
    ws.once('open', () => ws.send(JSON.stringify({ type: 'auth', token })));
    ws.on('message', data => { if (JSON.parse(data.toString()).type === 'ready') resolve(); });
  });
  await Promise.all([authenticate(adminSocket, adminToken), authenticate(studentSocket, studentToken)]);
  const closeCodes = [adminSocket, studentSocket].map(ws => new Promise<number>(resolve => ws.once('close', resolve)));
  const hash = (token: string) => createHash('sha256').update(token).digest('hex');
  await app!.store.mutate(state => {
    state.sessions = state.sessions.filter(session => session.tokenHash !== hash(adminToken));
    const learnerSession = state.sessions.find(session => session.tokenHash === hash(studentToken));
    if (!learnerSession) throw new Error('Missing learner session');
    learnerSession.expiresAt = new Date(Date.now() - 1000).toISOString();
  });
  await app!.sweep();
  expect(await Promise.all(closeCodes)).toEqual([1008, 1008]);
  await expect(manager.request('/api/auth/me', 'GET', undefined, adminToken)).rejects.toMatchObject({ status: 401 });
  await expect(student.request('/api/auth/me', 'GET', undefined, studentToken)).rejects.toMatchObject({ status: 401 });
}, 15000);

test('real server rejects missing and foreign WebSocket Origin', async () => {
  const port = (app!.server.address() as { port: number }).port;
  const value = client(port);
  for (const origin of [undefined, 'https://foreign.example']) {
    const ws = new WebSocket(`wss://127.0.0.1:${port}/ws`, { agent: value.agent, ...(origin ? { origin } : {}) });
    sockets.push(ws);
    const error = await new Promise<Error>((resolve, reject) => { ws.once('error', resolve); ws.once('open', () => reject(new Error('Forbidden Origin was accepted'))); });
    expect(error.message).toMatch(/403/);
  }
}, 15000);
