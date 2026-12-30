import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:https';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { generate } from 'selfsigned';
import { WebSocketServer } from 'ws';
import { provisionIdentity, type PrivateIdentity } from '../../apps/server/src/identity';
import { DeploymentClient } from '../../apps/desktop/src/tls-trust';
import { localAddress } from '../../apps/desktop/src/discovery';

let root: string;
let trusted: PrivateIdentity;
let other: PrivateIdentity;
const servers: Server[] = [];
const clients: DeploymentClient[] = [];
let requests: string[] = [];
let upgrades = 0;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'icpc-zero-trust-'));
  trusted = await provisionIdentity(join(root, 'trusted'), 'Test room');
  other = await provisionIdentity(join(root, 'other'), 'Other room');
}, 60000);
afterAll(async () => {
  for (const client of clients) client.close();
  await Promise.all(servers.map(server => new Promise<void>(resolve => server.close(() => resolve()))));
  if (root) await rm(root, { recursive: true, force: true });
});
async function listener(key: string, cert: string) {
  requests = []; upgrades = 0;
  const server = createServer({ key, cert }, (req, res) => {
    requests.push(`${req.method} ${req.url}`);
    if (req.url === '/api/redirect') { res.writeHead(302, { Location: 'http://127.0.0.1:1/api/auth/login' }); res.end(); return; }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ version: 1, deploymentId: trusted.publicDeployment.deploymentId, name: 'Test room', setupRequired: false }));
  });
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => { upgrades++; wss.handleUpgrade(req, socket, head, ws => ws.close()); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  const address = server.address(); if (!address || typeof address === 'string') throw new Error('Missing listener');
  return address.port;
}
function client(port: number, manifest = trusted.publicDeployment) {
  const value = new DeploymentClient(manifest, { address: '127.0.0.1', port }); clients.push(value); return value;
}
async function socketError(value: DeploymentClient) {
  const socket = value.socket();
  return new Promise<Error>((resolve, reject) => {
    const timer = setTimeout(() => { socket.terminate(); reject(new Error('WebSocket did not fail')); }, 5000);
    socket.once('error', error => { clearTimeout(timer); resolve(error); });
    socket.once('open', () => { clearTimeout(timer); socket.terminate(); reject(new Error('Unexpected WebSocket connection')); });
  });
}

describe('deployment trust across real TLS sockets', () => {
  it('accepts the pinned CA and stable DNS SAN when connecting by IP, and rejects redirects', async () => {
    const port = await listener(trusted.serverKey, trusted.serverCertificate);
    const value = client(port);
    expect((await value.probe()).deploymentId).toBe(trusted.publicDeployment.deploymentId);
    const socket = value.socket();
    await new Promise<void>((resolve, reject) => { socket.once('open', () => resolve()); socket.once('error', reject); });
    await new Promise<void>(resolve => socket.once('close', () => resolve()));
    expect(upgrades).toBe(1);
    await expect(value.request('/api/redirect')).rejects.toThrow(/redirect/i);
    expect(requests).toEqual(['GET /api/deployment', 'GET /api/redirect']);
  });
  it('rejects a spoofed endpoint with another CA before credentials or WebSocket upgrade', async () => {
    const port = await listener(other.serverKey, other.serverCertificate);
    const value = client(port);
    await expect(value.request('/api/auth/login', 'POST', { username: 'student', password: '123' })).rejects.toThrow();
    await socketError(value);
    expect(requests).toEqual([]); expect(upgrades).toBe(0);
  });
  it('rejects a trusted CA certificate with the wrong SAN before credentials or WebSocket upgrade', async () => {
    const wrong = await generate([{ name: 'commonName', value: 'wrong.local' }], {
      algorithm: 'sha256', keySize: 2048, ca: { key: trusted.caKey, cert: trusted.publicDeployment.caCertificatePem },
      extensions: [{ name: 'basicConstraints', cA: false }, { name: 'extKeyUsage', serverAuth: true }, { name: 'subjectAltName', altNames: [{ type: 2, value: 'wrong.local' }] }],
    });
    const port = await listener(wrong.private, wrong.cert);
    const value = client(port);
    await expect(value.request('/api/auth/login', 'POST', { username: 'student', password: '123' })).rejects.toThrow();
    await socketError(value);
    expect(requests).toEqual([]); expect(upgrades).toBe(0);
  }, 30000);
  it('rejects an expired certificate before credentials or WebSocket upgrade', async () => {
    const expired = await generate([{ name: 'commonName', value: trusted.publicDeployment.serverName }], {
      algorithm: 'sha256', keySize: 2048, notBeforeDate: new Date(Date.now() - 86400000 * 3), notAfterDate: new Date(Date.now() - 86400000),
      ca: { key: trusted.caKey, cert: trusted.publicDeployment.caCertificatePem },
      extensions: [{ name: 'basicConstraints', cA: false }, { name: 'extKeyUsage', serverAuth: true }, { name: 'subjectAltName', altNames: [{ type: 2, value: trusted.publicDeployment.serverName }] }],
    });
    const port = await listener(expired.private, expired.cert);
    const value = client(port);
    await expect(value.request('/api/auth/login', 'POST', { username: 'student', password: '123' })).rejects.toThrow();
    await socketError(value);
    expect(requests).toEqual([]); expect(upgrades).toBe(0);
  }, 30000);
  it('limits locator addresses to private or link-local IPv4', () => {
    for (const ip of ['8.8.8.8', '0.0.0.0', '224.0.0.1', '127.0.0.1', '::1', '192.168.1.999']) expect(localAddress(ip)).toBe(false);
    for (const ip of ['10.0.0.1', '172.16.0.1', '192.168.1.1', '169.254.2.1']) expect(localAddress(ip)).toBe(true);
    expect(localAddress('127.0.0.1', true)).toBe(true);
  });
});
