import { expect, test } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { WebSocket } from 'ws';
import { createApplication } from '../../apps/server/src/app';
import { provisionIdentity } from '../../apps/server/src/identity';
import { DeploymentClient } from '../../apps/desktop/src/tls-trust';

test('60 students and two managers sustain authenticated live delivery and replay deduplication', async () => {
  const started = Date.now();
  const root = await mkdtemp(join(tmpdir(), 'icpc-capacity-'));
  let app: Awaited<ReturnType<typeof createApplication>> | undefined;
  const clients: DeploymentClient[] = [];
  const sockets: WebSocket[] = [];
  const messages: any[][] = [];
  const waitFor = async (predicate: () => boolean, label: string) => {
    const deadline = Date.now() + 15000;
    while (!predicate()) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };
  const batches = async <T, R>(values: T[], fn: (item: T, index: number) => Promise<R>) => {
    const results: R[] = [];
    for (let start = 0; start < values.length; start += 10) {
      results.push(...await Promise.all(values.slice(start, start + 10).map((item, i) => fn(item, start + i))));
    }
    return results;
  };
  try {
    const identity = await provisionIdentity(join(root, 'identity'), 'Capacity fixture');
    const password = `fixture-${randomUUID()}`;
    app = await createApplication({ dataDir: join(root, 'data'), adminPassword: password, ignoreEnvironment: true,
      origins: ['icpc-desktop://trusted'], tls: { key: identity.serverKey, cert: identity.serverCertificate }, publicDeployment: identity.publicDeployment });
    await new Promise<void>((resolve, reject) => { app!.server.once('error', reject); app!.server.listen(0, '127.0.0.1', resolve); });
    const address = app.server.address();
    if (!address || typeof address === 'string') throw new Error('No listener');
    const makeClient = () => { const client = new DeploymentClient(identity.publicDeployment, { address: '127.0.0.1', port: address.port }); clients.push(client); return client; };
    const managers = [makeClient(), makeClient()];
    const adminTokens = await Promise.all(managers.map(client => client.request('/api/auth/login', 'POST', { username: 'admin', password }).then(value => value.token as string)));
    const room = await managers[0].request('/api/rooms', 'POST', { name: 'Capacity', contestUrl: 'https://codeforces.com/contest/123', startAt: '2026-01-01T00:00:00.000Z', endAt: '2026-01-01T05:00:00.000Z', allowedHosts: ['codeforces.com'], allowedApps: [] }, adminTokens[0]);
    const roster = await managers[0].request(`/api/rooms/${room.id}/roster`, 'POST', { students: Array.from({ length: 60 }, (_, i) => ({ displayName: `Student ${i}`, username: `student${i}` })) }, adminTokens[0]);
    expect(new Set(roster.students.map((student: any) => student.id)).size).toBe(60);
    const learners = Array.from({ length: 60 }, makeClient);
    const tokens = await batches(learners, (client, i) => client.request('/api/auth/login', 'POST', { username: roster.students[i].username, password: '123' }).then(value => value.token as string));
    const allClients = [...managers, ...learners], allTokens = [...adminTokens, ...tokens];
    await Promise.all(allClients.map((client, i) => new Promise<void>((resolve, reject) => {
      const ws = client.socket(); sockets.push(ws);
      const timer = setTimeout(() => reject(new Error(`Socket ${i} ready timeout`)), 15000);
      const received: any[] = []; messages[i] = received;
      ws.on('message', data => { const message = JSON.parse(data.toString()); received.push(message); if (message.type === 'ready') { clearTimeout(timer); resolve(); } });
      ws.once('open', () => ws.send(JSON.stringify({ type: 'auth', token: allTokens[i] })));
      ws.once('error', error => { clearTimeout(timer); reject(error); });
      ws.once('close', () => { clearTimeout(timer); reject(new Error(`Socket ${i} closed before ready`)); });
    })));
    expect(sockets.filter(ws => ws.readyState === WebSocket.OPEN)).toHaveLength(62);
    expect(messages.slice(0, 2).every(m => m.find(v => v.type === 'ready')?.data.role === 'admin')).toBe(true);
    expect(messages.slice(2).every(m => m.find(v => v.type === 'ready')?.data.role === 'student')).toBe(true);
    await batches(learners, (client, i) => client.request('/api/student/heartbeat', 'POST', { platform: 'test', appVersion: '1', capabilities: [] }, tokens[i]));
    await waitFor(() => messages.slice(0, 2).every(m => new Set(m.filter(v => v.type === 'student.updated' && v.data.presence.online).map(v => v.data.id)).size === 60), '60 online updates for each manager');
    const students = await managers[1].request(`/api/students?roomId=${room.id}`, 'GET', undefined, adminTokens[1]);
    expect(students.filter((s: any) => s.presence.online)).toHaveLength(60);
    const events = learners.map(() => ({ id: randomUUID(), kind: 'navigation_blocked', at: new Date().toISOString(), details: { destination: 'blocked.example' } }));
    const postEvent = (client: DeploymentClient, i: number) => client.request('/api/student/events', 'POST', { events: [events[i]] }, tokens[i]);
    const accepted = await batches(learners, postEvent);
    accepted.forEach((value, i) => expect(value.acceptedIds).toEqual([events[i].id]));
    const ids = new Set(events.map(event => event.id));
    const matching = (manager: number, status: string) => messages[manager].filter(m => m.type === 'alert.updated' && ids.has(m.data.details.eventId) && m.data.status === status);
    await waitFor(() => [0, 1].every(i => matching(i, 'open').length >= 60), 'event broadcasts');
    for (const i of [0, 1]) expect(new Set(matching(i, 'open').map(m => m.data.details.eventId)).size).toBe(60);
    const alerts = await managers[1].request('/api/alerts', 'GET', undefined, adminTokens[1]);
    const eventAlerts = alerts.filter((a: any) => ids.has(a.details.eventId));
    expect(eventAlerts).toHaveLength(60);
    expect(new Set(eventAlerts.map((a: any) => a.details.eventId)).size).toBe(60);
    await batches(eventAlerts, (alert: any) => managers[0].request(`/api/alerts/${alert.id}`, 'PATCH', { status: 'acknowledged' }, adminTokens[0]));
    await waitFor(() => [0, 1].every(i => matching(i, 'acknowledged').length >= 60), 'acknowledgement broadcasts');
    for (const i of [0, 1]) expect(new Set(matching(i, 'acknowledged').map(m => m.data.details.eventId)).size).toBe(60);
    const replay = await batches(learners, postEvent);
    replay.forEach((value, i) => expect(value.acceptedIds).toEqual([events[i].id]));
    const afterReplay = await managers[1].request('/api/alerts', 'GET', undefined, adminTokens[1]);
    expect(afterReplay.filter((a: any) => ids.has(a.details.eventId))).toHaveLength(60);
    for (const i of [0, 1]) { expect(matching(i, 'open')).toHaveLength(60); expect(matching(i, 'acknowledged')).toHaveLength(60); }
    await managers[0].request('/api/screen/requests', 'POST', { studentId: roster.students[0].id }, adminTokens[0]);
    await managers[1].request('/api/screen/requests', 'POST', { studentId: roster.students[1].id }, adminTokens[1]);
    await expect(managers[0].request('/api/screen/requests', 'POST', { studentId: roster.students[2].id }, adminTokens[0])).rejects.toMatchObject({ status: 409 });
    expect(sockets.filter(ws => ws.readyState === WebSocket.OPEN)).toHaveLength(62);
    expect(await managers[0].request('/api/health', 'GET')).toEqual({ ok: true });
    console.log(`Live-capacity fixture elapsed: ${Date.now() - started} ms`);
  } finally {
    for (const ws of sockets) ws.terminate();
    for (const client of clients) client.close();
    if (app) await app.close();
    await rm(root, { recursive: true, force: true });
  }
}, 90000);
