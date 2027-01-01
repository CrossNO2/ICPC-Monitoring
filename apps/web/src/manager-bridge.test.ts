import { describe, expect, it, vi } from 'vitest';
import { managerLogin, managerRequest, connectionView, connectionFromEvent, type ManagerBridge } from './manager-bridge';

function bridge() {
  return { logout: vi.fn().mockResolvedValue({ok:true}), setupAdmin: vi.fn().mockResolvedValue({ok:true}), login: vi.fn().mockResolvedValue({user:{role:'admin'}}), request: vi.fn().mockResolvedValue({id:'room'}) } as unknown as ManagerBridge;
}
describe('manager bridge transport', () => {
  it('translates known codes and removes Electron invocation details from failures', async () => {
    const b=bridge();
    vi.mocked(b.request).mockRejectedValue(new Error("Error invoking remote method 'manager:request': RESOLVER_UNAVAILABLE private host"));
    await expect(managerRequest(b,'/rooms/room/resolver')).rejects.toThrow('Chưa thể mở băng');
    vi.mocked(b.request).mockRejectedValue(new Error('Use a canonical HTTPS Codeforces contest URL'));
    await expect(managerRequest(b,'/rooms')).rejects.toThrow('Không thể thực hiện yêu cầu');
  });
  it('creates the first admin then logs in through the bridge only', async () => {
    const b=bridge(), input={username:'owner',password:'secret'};
    const fetchSpy=vi.spyOn(globalThis,'fetch');
    await managerLogin(b,input,true);
    expect(b.setupAdmin).toHaveBeenCalledWith(input);
    expect(b.login).toHaveBeenCalledWith(input);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
  it('sends dashboard requests as structured API calls without a token or fetch', async () => {
    const b=bridge(), fetchSpy=vi.spyOn(globalThis,'fetch');
    await expect(managerRequest(b,'/rooms',{method:'POST',body:JSON.stringify({name:'A'})})).resolves.toEqual({id:'room'});
    expect(b.request).toHaveBeenCalledWith({method:'POST',path:'/api/rooms',body:{name:'A'}});
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
  it('does not accept non-admin users or unsupported methods', async () => {
    const b=bridge(); vi.mocked(b.login).mockResolvedValue({user:{role:'student'} as never});
    await expect(managerLogin(b,{username:'s',password:'p'},false)).rejects.toThrow('quản trị');
    expect(b.setupAdmin).not.toHaveBeenCalled();
    expect(b.logout).toHaveBeenCalledOnce();
    await expect(managerRequest(b,'/rooms',{method:'DELETE'})).rejects.toThrow();
  });
});

describe('manager connection status', () => {
  it('shows recovery as stale until the authenticated socket reconnects', () => {
    const lost = connectionFromEvent({ type: 'connection.update', data: { state: 'reconnecting', nextRetryAt: 123, lastError: 'private host details' }, at: '' });
    expect(connectionView(lost)).toMatchObject({ connected: false, label: 'Đang kết nối lại' });
    expect(lost).not.toHaveProperty('lastError');
    const ready = connectionFromEvent({ type: 'connection.update', data: { state: 'connected' }, at: '' });
    expect(connectionView(ready)).toMatchObject({ connected: true, label: 'Đã kết nối' });
  });
  it('presents missing hosts and expired sessions distinctly and ignores malformed updates', () => {
    expect(connectionView(connectionFromEvent({type:'connection.update',data:{state:'not-found'},at:''})).label).toBe('Chưa tìm thấy quản lý');
    expect(connectionView(connectionFromEvent({type:'connection.update',data:{state:'session-expired'},at:''})).label).toBe('Phiên đăng nhập hết hạn');
    expect(connectionFromEvent({type:'connection.update',data:{state:'unknown'},at:''})).toBeUndefined();
    expect(connectionFromEvent({type:'ready',data:{state:'connected'},at:''})).toBeUndefined();
  });
});

it('reports a created account if automatic login fails and keeps short passwords valid for login', async () => {
  const b=bridge(); vi.mocked(b.login).mockRejectedValue(new Error('internal host'));
  await expect(managerLogin(b,{username:'owner',password:'123456789012'},true)).rejects.toThrow('đã được tạo');
  vi.mocked(b.login).mockResolvedValue({user:{role:'admin'} as never});
  await expect(managerLogin(b,{username:'student',password:'student123'},false)).resolves.toBeUndefined();
  expect(b.login).toHaveBeenLastCalledWith({username:'student',password:'student123'});
});
