import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import { test, expect } from 'vitest';
import { _electron as electron } from 'playwright';
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { provisionIdentity } from '../../apps/server/src/identity';
import { Bonjour } from 'bonjour-service';

// Opt-in: points at an already built win-unpacked directory. Always copies it to a temporary directory.
test.skipIf(!process.env.ICPC_QA_UNPACKED && !process.env.ICPC_QA_SOURCE)('desktop cold starts, provisions, logs in, and discovers a student', async () => {
  const root = await mkdtemp(join(tmpdir(), 'icpc-packaged-qa-'));
  const appDir = join(root, 'app');
  const profile = join(root, 'manager');
  const studentProfile = join(root, 'student');
  let startupReady=false;
  const startupStderr:string[]=[];
  const fixturePids:number[]=[];
  let manager: Awaited<ReturnType<typeof electron.launch>> | undefined;
  let student: Awaited<ReturnType<typeof electron.launch>> | undefined;
  let joining: Awaited<ReturnType<typeof electron.launch>> | undefined;
  const bonjour = new Bonjour();
  let browser: ReturnType<Bonjour['find']> | undefined;
  try {
    const source = !!process.env.ICPC_QA_SOURCE;
    if (source) {
      await mkdir(join(root, 'apps', 'desktop'), { recursive: true });
      await mkdir(join(root, 'apps', 'server', 'dist'), { recursive: true });
      await mkdir(join(root, 'apps', 'web'), { recursive: true });
      await mkdir(join(root, 'work'), { recursive: true });
      await cp(resolve('apps/desktop/dist'), join(root, 'apps/desktop/dist'), { recursive: true });
      await cp(resolve('apps/desktop/package.json'), join(root, 'apps/desktop/package.json'));
      await cp(resolve('apps/server/dist/host'), join(root, 'apps/server/dist/host'), { recursive: true });
      await cp(resolve('apps/web/dist'), join(root, 'apps/web/dist'), { recursive: true });
      await symlink(resolve('node_modules'), join(root, 'node_modules'), 'junction');
    } else await cp(resolve(process.env.ICPC_QA_UNPACKED!), appDir, { recursive: true });
    const identityDir = join(root, 'private-identity');
    const identity = await provisionIdentity(identityDir, 'QA test room');
    await cp(identityDir, join(profile, 'deployments', identity.publicDeployment.deploymentId, 'identity'), { recursive: true });
    await writeFile(source ? join(root, 'work/public-deployment.json') : join(appDir, 'resources', 'deployment.json'), JSON.stringify(identity.publicDeployment));
    if(!source)await writeFile(join(appDir,'deployment.json'),JSON.stringify(identity.publicDeployment));
    const executablePath = source ? resolve('node_modules/electron/dist/electron.exe') : join(appDir, 'ICPC Monitoring.exe');
    const args = source ? [join(root, 'apps/desktop')] : [];
    const env = { ...process.env, PATH: join(process.env.SystemRoot || 'C:\\Windows', 'System32'), ICPC_PROFILE_DIR: profile };
    // The copied fixture must never inherit a portable launcher's external manifest.
    delete env.PORTABLE_EXECUTABLE_FILE;delete env.PORTABLE_EXECUTABLE_DIR;
    manager = await electron.launch({ executablePath, args, cwd: root, env, timeout: 30000 });
    fixturePids.push(await manager.evaluate(()=>process.pid));
    manager.process().stderr?.on('data',chunk=>{if(!startupReady&&startupStderr.length<20)startupStderr.push(String(chunk).slice(0,2000));});
    const role = await manager.firstWindow();
    const nextWindow = manager.waitForEvent('window');
    await role.getByRole('button', { name: 'Quản lý · Mở máy chủ' }).click();
    const dashboard = await nextWindow;
    await expect.poll(() => dashboard.getByText('Tạo tài khoản quản trị').isVisible(), { timeout: 30000 }).toBe(true);
    startupReady=true;
    await dashboard.getByLabel('Tên đăng nhập').fill('qa.manager');
    await dashboard.getByLabel('Mật khẩu').fill('temporary qa password 2026');
    await dashboard.getByRole('button', { name: 'Tạo tài khoản', exact: false }).click();
    await expect.poll(() => dashboard.getByRole('button', { name: 'Tạo phòng thi' }).isVisible(), { timeout: 30000 }).toBe(true);
    expect(await dashboard.evaluate(() => Object.keys(sessionStorage))).toEqual([]);
    await dashboard.getByRole('button', { name: 'Tạo phòng thi' }).click();
    await dashboard.getByLabel('Tên phòng').fill('QA Room');
    await dashboard.getByLabel('Đường dẫn contest Codeforces').fill('https://codeforces.com/contest/123');
    await dashboard.getByLabel('Bắt đầu').fill('2026-01-01T09:00');
    await dashboard.getByLabel('Kết thúc').fill('2026-01-01T14:00');
    await dashboard.getByRole('button', { name: 'Lưu cấu hình' }).click();
    await expect.poll(() => dashboard.getByText('Thông tin phòng thi').isVisible()).toBe(true);
    await dashboard.getByLabel('Nội dung CSV').fill('displayName,username\nQA Student,qa.student');
    await dashboard.getByRole('button', { name: 'Nhập danh sách' }).click();
    await expect.poll(() => dashboard.getByText('Đã tạo 1 tài khoản.').isVisible()).toBe(true);
    student = await electron.launch({ executablePath, args, cwd: root, env: { ...env, ICPC_PROFILE_DIR: studentProfile }, timeout: 30000 });
    fixturePids.push(await student.evaluate(()=>process.pid));
    const learner = await student.firstWindow();
    await learner.getByRole('button', { name: 'Thí sinh', exact: true }).click();
    await expect.poll(() => learner.locator('#login-form').isVisible(), { timeout: 30000 }).toBe(true);
    await learner.getByLabel('Tên đăng nhập').fill('qa.student');
    await learner.getByLabel('Mật khẩu').fill('123');
    await learner.getByRole('button', { name: 'Vào phòng thi' }).click();
    await expect.poll(() => learner.locator('#workspace').isVisible(), { timeout: 30000 }).toBe(true);
    await expect.poll(() => learner.locator('#student-name').textContent()).toContain('QA Student');
    await expect.poll(() => learner.evaluate(async () => (await (window as any).contest.state()).connected), { timeout: 30000 }).toBe(true);
    await expect.poll(() => dashboard.evaluate(async () => (await (window as any).icpcManager.state()).connection?.state), { timeout: 30000 }).toBe('connected');
    await expect.poll(() => dashboard.evaluate(async () => (await (window as any).icpcManager.request({ method: 'GET', path: '/api/students' })).some((student: any) => student.username === 'qa.student' && student.presence.online)), { timeout: 30000 }).toBe(true);
    // Exercise the actual contest WebContents navigation policy, not a synthetic API event.
    await student.evaluate(({ BrowserWindow }) => {
      const contestView = BrowserWindow.getAllWindows().flatMap(w => w.contentView.children).find((view: any) => view.webContents) as any;
      if (!contestView) throw new Error('Student contest view was not created');
      void contestView.webContents.loadURL('https://blocked.example/qa-navigation').catch(() => {});
    });
    await expect.poll(async () => dashboard.evaluate(async () => {
      const alerts = await (window as any).icpcManager.request({ path: '/api/alerts', method: 'GET' });
      return alerts.some((alert: any) => alert.kind === 'navigation.blocked' && alert.details.destination?.includes('blocked.example'));
    }), { timeout: 30000 }).toBe(true);
    joining = await electron.launch({ executablePath, args, cwd: root, env: { ...env, ICPC_PROFILE_DIR: join(root, 'joining') }, timeout: 30000 });
    fixturePids.push(await joining.evaluate(()=>process.pid));
    const joinRole = await joining.firstWindow();
    const joinWindowPromise = joining.waitForEvent('window');
    await joinRole.getByRole('button', { name: /giám thị|tham gia/i }).click();
    const joinDashboard = await joinWindowPromise;
    await expect.poll(() => joinDashboard.getByLabel('Tên đăng nhập').isVisible(), { timeout: 30000 }).toBe(true);
    await joinDashboard.getByLabel('Tên đăng nhập').fill('qa.manager');
    await joinDashboard.getByLabel('Mật khẩu').fill('temporary qa password 2026');
    await joinDashboard.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
    await expect.poll(() => joinDashboard.evaluate(async () => (await (window as any).icpcManager.state()).connection?.state), { timeout: 30000 }).toBe('connected');
    await learner.evaluate(() => { (window as any).qaStates = []; (window as any).qaQueues = []; (window as any).contest.subscribe((state: any) => { (window as any).qaStates.push(state.connection?.state); (window as any).qaQueues.push(state.queueLength); }); });
    await joinDashboard.evaluate(() => { (window as any).qaStates = []; (window as any).icpcManager.subscribe((event: any) => { if (event.type === 'connection.update') (window as any).qaStates.push(event.data.state); }); });
    const advertisedPorts: number[] = [];
    browser = bonjour.find({ type: 'icpc-monitor', protocol: 'tcp' }, service => { if (service.txt?.deploymentId === identity.publicDeployment.deploymentId && service.port) advertisedPorts.push(service.port); });
    await expect.poll(() => advertisedPorts.length, { timeout: 15000 }).toBeGreaterThan(0);
    const oldPort = advertisedPorts.at(-1)!;
    const hostPid = await manager.evaluate(({ app }) => app.getAppMetrics().find(metric => metric.name === 'ICPC deployment host')?.pid);
    if (!hostPid) throw new Error('Owned host utility process not found');
    await manager.evaluate((_electron, pid) => process.kill(pid), hostPid);
    await expect.poll(() => learner.evaluate(() => (window as any).qaStates.includes('reconnecting')), { timeout: 15000 }).toBe(true);
    expect((await learner.evaluate(async () => (window as any).contest.state())).connected).toBe(false);
    await student.evaluate(({ BrowserWindow }) => {
      const view = BrowserWindow.getAllWindows().flatMap(w => w.contentView.children).find((child: any) => child.webContents) as any;
      if (!view) throw new Error('Student contest view was not found during interruption');
      void view.webContents.loadURL('https://queued.invalid/offline').catch(() => {});
    });
    await expect.poll(() => manager!.evaluate(({ app }, pid) => app.getAppMetrics().some(metric => metric.name === 'ICPC deployment host' && metric.pid !== pid), hostPid), { timeout: 60000 }).toBe(true);
    browser.stop();
    browser = bonjour.find({ type: 'icpc-monitor', protocol: 'tcp' }, service => { if (service.txt?.deploymentId === identity.publicDeployment.deploymentId && service.port) advertisedPorts.push(service.port); });
    await expect.poll(() => advertisedPorts.some(port => port !== oldPort), { timeout: 30000 }).toBe(true);
    await expect.poll(() => learner.evaluate(async () => (await (window as any).contest.state()).connected), { timeout: 60000 }).toBe(true);
    await expect.poll(() => joinDashboard.evaluate(async () => (await (window as any).icpcManager.state()).connection?.state), { timeout: 60000 }).toBe('connected');
    await expect.poll(() => dashboard.evaluate(async () => (await (window as any).icpcManager.state()).connection?.state), { timeout: 60000 }).toBe('connected');
    const recovered = (states: string[]) => { const interrupted = states.indexOf('reconnecting'); return interrupted >= 0 && states.slice(interrupted + 1).includes('connected'); };
    await expect.poll(async () => recovered(await learner.evaluate(() => (window as any).qaStates)), { timeout: 30000 }).toBe(true);
    await expect.poll(async () => recovered(await joinDashboard.evaluate(() => (window as any).qaStates)), { timeout: 30000 }).toBe(true);
    expect((await learner.evaluate(async () => (window as any).contest.state())).user.role).toBe('student');
    expect((await joinDashboard.evaluate(async () => (window as any).icpcManager.state())).user.role).toBe('admin');
    expect(await learner.evaluate(() => (window as any).qaQueues.some((length: number) => length > 0))).toBe(true);
    await expect.poll(() => joinDashboard.evaluate(async () => (await (window as any).icpcManager.request({ method: 'GET', path: '/api/alerts' })).filter((alert: any) => alert.kind === 'navigation.blocked' && alert.details.destination?.includes('queued.invalid')).length), { timeout: 30000 }).toBe(1);
    await expect.poll(() => learner.evaluate(() => (window as any).qaQueues.at(-1)), { timeout: 30000 }).toBe(0);
    const priorAlerts = await joinDashboard.evaluate(async () => (await (window as any).icpcManager.request({ method: 'GET', path: '/api/alerts' })).filter((alert: any) => alert.kind === 'navigation.blocked').length);
    await student.evaluate(({ BrowserWindow }) => {
      const view = BrowserWindow.getAllWindows().flatMap(w => w.contentView.children).find((child: any) => child.webContents) as any;
      if (!view) throw new Error('Student contest view was not restored');
      void view.webContents.loadURL('https://blocked.example/after-restart').catch(() => {});
    });
    await expect.poll(() => joinDashboard.evaluate(async () => (await (window as any).icpcManager.request({ method: 'GET', path: '/api/alerts' })).filter((alert: any) => alert.kind === 'navigation.blocked').length), { timeout: 30000 }).toBeGreaterThan(priorAlerts);
    // Native window close is guarded without destroying the current contest document.
    const viewState = () => student!.evaluate(({ BrowserWindow }) => {
      const view=BrowserWindow.getAllWindows()[0].contentView.children.find((child:any)=>child.webContents) as any;
      return {id:view.webContents.id,visible:view.getVisible()};
    });
    const originalView=await viewState();
    await student.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].close());
    await expect.poll(()=>learner.locator('#exit-dialog').isVisible()).toBe(true);
    expect((await viewState()).visible).toBe(false);
    await learner.locator('#exit-cancel').click();
    await expect.poll(()=>learner.locator('#exit-dialog').isVisible()).toBe(false);
    expect(await viewState()).toEqual(originalView);
    await student.evaluate(({app})=>app.quit());
    await expect.poll(()=>learner.locator('#exit-dialog').isVisible()).toBe(true);
    await learner.locator('#exit-code').fill('000000');
    await learner.locator('#exit-submit').click();
    await expect.poll(()=>learner.locator('#exit-error').textContent(),{timeout:10000}).toContain('Chưa thể xác nhận');
    expect(learner.isClosed()).toBe(false);
    expect(await learner.locator('#exit-code').inputValue()).toBe('');
    const approval=await dashboard.evaluate(async()=>{
      const bridge=(window as any).icpcManager;
      const students=await bridge.request({method:'GET',path:'/api/students'});
      const owner=students.find((item:any)=>item.username==='qa.student');
      return bridge.request({method:'POST',path:`/api/admin/students/${owner.id}/exit-code`});
    });
    const studentClosed=student.waitForEvent('close',{timeout:15000});
    await learner.locator('#exit-code').fill(approval.code);
    await learner.locator('#exit-submit').click();
    await studentClosed;
    expect(learner.isClosed()).toBe(true);
    await manager.evaluate(({ dialog }) => { (globalThis as any).qaCancelCalls=0;dialog.showMessageBoxSync = (() => { (globalThis as any).qaCancelCalls++;return 0; }) as typeof dialog.showMessageBoxSync; });
    const managerNativeWindow=await manager.browserWindow(dashboard);
    await managerNativeWindow.evaluate(window=>window.close());
    await expect.poll(()=>manager!.evaluate(()=>(globalThis as any).qaCancelCalls),{timeout:10000}).toBe(1);
    expect(dashboard.isClosed()).toBe(false);
    expect(await dashboard.evaluate(async()=>(await (window as any).icpcManager.request({method:'GET',path:'/api/auth/me'})).role)).toBe('admin');
    await manager.evaluate(({ dialog }) => { dialog.showMessageBoxSync = (() => 1) as typeof dialog.showMessageBoxSync; });
    await managerNativeWindow.evaluate(window=>window.close()).catch(() => {});
    await expect.poll(() => dashboard.isClosed(), { timeout: 10000 }).toBe(true);
  } catch(error) {
    if(!startupReady&&manager){
      const windows=await Promise.all(manager.windows().map(async page=>({url:page.url(),text:await page.locator('body').innerText({timeout:2000}).catch(()=>'(unavailable)')})));
      console.error('Isolated fixture startup diagnostics',JSON.stringify({windows,stderr:startupStderr}));
    }
    throw error;
  } finally {
    browser?.stop(); bonjour.destroy();
    // Terminate exact fixture-owned Electron main PIDs, including their child processes.
    // ElectronApplication.process() can identify a launcher instead of the packaged main process.
    for(const pid of fixturePids.reverse()){
      if(process.platform==='win32')await promisify(execFile)('taskkill',['/PID',String(pid),'/T','/F'],{windowsHide:true,timeout:10000}).catch(()=>{});
      else try{process.kill(pid,'SIGKILL');}catch{}
    }

    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
}, 240000);
