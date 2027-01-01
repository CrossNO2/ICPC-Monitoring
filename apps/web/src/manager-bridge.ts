import { AdminCreatedLoginError } from './admin-setup';
import { safeApiError } from './api-errors';
import type { User } from '@icpc/shared';

export type ManagerConnection = { state: 'connected' | 'reconnecting' | 'not-found' | 'session-expired'; nextRetryAt?: number; lastError?: string };
export type ManagerState = { phase: 'starting' | 'setup' | 'login' | 'ready' | 'error'; user?: User; error?: string; connection?: ManagerConnection };
export function connectionView(connection?: ManagerConnection) {
  const state = connection?.state ?? 'reconnecting';
  return { state, connected: state === 'connected', label: ({ connected: 'Đã kết nối', reconnecting: 'Đang kết nối lại', 'not-found': 'Chưa tìm thấy quản lý', 'session-expired': 'Phiên đăng nhập hết hạn' } as const)[state] };
}
export function connectionFromEvent(event: ManagerEvent): ManagerConnection | undefined {
  if (event.type !== 'connection.update' || !event.data || typeof event.data !== 'object') return undefined;
  const value = event.data as Partial<ManagerConnection>;
  if (!['connected', 'reconnecting', 'not-found', 'session-expired'].includes(value.state ?? '')) return undefined;
  return { state: value.state!, ...(typeof value.nextRetryAt === 'number' ? { nextRetryAt: value.nextRetryAt } : {}) };
}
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
  try {
    return await bridge.request({ method, path: '/api' + path, ...(body === undefined ? {} : { body }) }) as T;
  } catch (error) { throw safeApiError(error); }
}

export async function managerLogin(bridge: ManagerBridge, input: { username: string; password: string }, setup: boolean): Promise<void> {
  if (setup) await bridge.setupAdmin(input);
  try {
    const { user } = await bridge.login(input);
    if (user.role !== 'admin') { await bridge.logout(); throw new Error('Tài khoản này không có quyền quản trị.'); }
  } catch (error) {
    if (setup) throw new AdminCreatedLoginError();
    throw error;
  }
}
