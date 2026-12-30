import type { User } from '@icpc/shared';

export type ManagerState = { phase: 'starting' | 'setup' | 'login' | 'ready' | 'error'; user?: User; error?: string };
export type ManagerEvent = { type: string; data: unknown; at: string };
export interface ManagerBridge {
  state(): Promise<ManagerState>;
  retry(): Promise<{ ok: true }>;
  exportPackage?(): Promise<{ ok: true; cancelled?: boolean }>;
  setupAdmin(input: { username: string; password: string }): Promise<{ ok: true }>;
  login(input: { username: string; password: string }): Promise<{ user: User }>;
  logout(): Promise<{ ok: true }>;
  request(input: { method: 'GET' | 'POST' | 'PATCH'; path: string; body?: unknown }): Promise<unknown>;
  subscribe(callback: (event: ManagerEvent) => void): () => void;
}
declare global { interface Window { icpcManager?: ManagerBridge } }

export async function managerRequest<T>(bridge: ManagerBridge, path: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'POST' && method !== 'PATCH') throw new Error('Phương thức không được hỗ trợ.');
  const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
  return await bridge.request({ method, path: '/api' + path, ...(body === undefined ? {} : { body }) }) as T;
}

export async function managerLogin(bridge: ManagerBridge, input: { username: string; password: string }, setup: boolean): Promise<void> {
  if (setup) await bridge.setupAdmin(input);
  const { user } = await bridge.login(input);
  if (user.role !== 'admin') { await bridge.logout(); throw new Error('Tài khoản này không có quyền quản trị.'); }
}
