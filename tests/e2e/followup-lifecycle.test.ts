import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import { test, expect } from 'vitest';
import { _electron as electron } from 'playwright';
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { provisionIdentity } from '../../apps/server/src/identity';
import { Bonjour } from 'bonjour-service';

import https from 'node:https';

// Explicit opt-in: this starts only fixture-owned Electron processes and copies the package to TEMP.
test.skipIf(!process.env.ICPC_QA_LIFECYCLE || !process.env.ICPC_QA_UNPACKED)('offline manager retry and revoked student session clean up correctly', async () => {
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
    joining = await electron.launch({ executablePath, args, cwd: root, env: { ...env, ICPC_PROFILE_DIR: join(root, 'joining') }, timeout: 30000 });
    fixturePids.push(await joining.evaluate(()=>process.pid));
    const joinRole = await joining.firstWindow();
    const joinWindowPromise = joining.waitForEvent('window');
    await joinRole.getByRole('button', { name: /giám thị|tham gia/i }).click();
    const joinDashboard = await joinWindowPromise;
    await expect.poll(() => joinDashboard.getByText('Chưa tìm thấy quản lý').isVisible(), { timeout: 30000 }).toBe(true);
    expect(await joinDashboard.locator('input').count()).toBe(0);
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
    // Observe the actual Authorization header on the fixture-owned student process only.
    await student.evaluate(() => {
      const https = process.getBuiltinModule('node:https')!;
      const original = https.request;
      https.request = function(options: any, ...args: any[]) {
        if (options?.headers?.Authorization && options.path === '/api/auth/me')
          (globalThis as any).qaStudentToken = options.headers.Authorization.slice(7);
        return original.call(this, options, ...args);
      };
    });
    await learner.getByLabel('Tên đăng nhập').fill('qa.student');
    await learner.getByLabel('Mật khẩu').fill('123');
    await learner.getByRole('button', { name: 'Vào phòng thi' }).click();
    await expect.poll(() => learner.locator('#workspace').isVisible(), { timeout: 30000 }).toBe(true);
    await expect.poll(() => learner.locator('#student-name').textContent()).toContain('QA Student');
    await expect.poll(() => learner.evaluate(async () => (await (window as any).contest.state()).connected), { timeout: 30000 }).toBe(true);
    await expect.poll(() => dashboard.evaluate(async () => (await (window as any).icpcManager.state()).connection?.state), { timeout: 30000 }).toBe('connected');
    await expect.poll(() => dashboard.evaluate(async () => (await (window as any).icpcManager.request({ method: 'GET', path: '/api/students' })).some((student: any) => student.username === 'qa.student' && student.presence.online)), { timeout: 30000 }).toBe(true);
    await joinDashboard.getByRole('button', { name: 'Thử kết nối lại' }).click();
    await expect.poll(() => joinDashboard.getByLabel('Tên đăng nhập').isVisible(), { timeout: 30000 }).toBe(true);
    expect(await joinDashboard.locator('input').count()).toBe(2);
    await joinDashboard.getByLabel('Tên đăng nhập').fill('qa.manager');
    await joinDashboard.getByLabel('Mật khẩu').fill('temporary qa password 2026');
    await joinDashboard.getByRole('button', { name: 'Đăng nhập', exact: true }).click();
    await expect.poll(() => joinDashboard.evaluate(async () => (await (window as any).icpcManager.state()).connection?.state), { timeout: 30000 }).toBe('connected');
    await expect.poll(() => joinDashboard.evaluate(async () => (await (window as any).icpcManager.request({ method: 'GET', path: '/api/students' })).some((s: any) => s.username === 'qa.student' && s.presence.online)), { timeout: 30000 }).toBe(true);

    const oldView = await student.evaluate(async ({ BrowserWindow, session }) => {
      const view = BrowserWindow.getAllWindows().flatMap(w => w.contentView.children).find((v: any) => v.webContents) as any;
      if (!view) throw new Error('Student contest view missing');
      await session.fromPartition('persist:codeforces').cookies.set({ url: 'https://codeforces.com', name: 'qa_fixture', value: 'temporary' });
      (globalThis as any).qaOldView = view.webContents.id;
      return view.webContents.id;
    });
    expect(await student.evaluate(async ({ session }) => (await session.fromPartition('persist:codeforces').cookies.get({ name: 'qa_fixture' })).length)).toBe(1);
    const token = await student.evaluate(() => (globalThis as any).qaStudentToken as string);
    expect(token).toBeTruthy();
    browser = bonjour.find({ type: 'icpc-monitor', protocol: 'tcp' });
    const port = await new Promise<number>((resolvePort, reject) => {
      const timer = setTimeout(() => reject(new Error('Host advertisement not found')), 15000);
      browser!.on('up', service => { if (service.txt?.deploymentId === identity.publicDeployment.deploymentId) { clearTimeout(timer); resolvePort(service.port); } });
    });
    const status = await new Promise<number>((resolveStatus, reject) => {
      const req = https.request({ hostname: '127.0.0.1', port, path: '/api/auth/logout', method: 'POST', servername: identity.publicDeployment.serverName, ca: identity.publicDeployment.caCertificatePem, headers: { Authorization: `Bearer ${token}` } }, res => { res.resume(); res.on('end', () => resolveStatus(res.statusCode!)); });
      req.on('error', reject); req.end();
    });
    expect(status).toBe(200);
    await expect.poll(() => learner.evaluate(async () => (await (window as any).contest.state()).connection?.state), { timeout: 30000 }).toBe('session-expired');
    const state = await learner.evaluate(async () => (window as any).contest.state());
    expect(state.user).toBeFalsy();
    expect(state.connected).toBe(false);
    await expect.poll(() => learner.locator('#login-form').isVisible(), { timeout: 10000 }).toBe(true);
    await student.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; const [width, height] = w.getSize(); w.setSize(width + 1, height + 1); });
    await expect.poll(() => student!.evaluate(({ BrowserWindow, webContents }) => ({ oldDestroyed: !webContents.fromId((globalThis as any).qaOldView), count: BrowserWindow.getAllWindows().flatMap(w => w.contentView.children).filter((v: any) => v.webContents).length })), { timeout: 10000 }).toEqual({ oldDestroyed: true, count: 0 });
    await expect.poll(() => student!.evaluate(async ({ session }) => (await session.fromPartition('persist:codeforces').cookies.get({ name: 'qa_fixture' })).length), { timeout: 10000 }).toBe(0);
    await learner.getByLabel('Tên đăng nhập').fill('qa.student');
    await learner.getByLabel('Mật khẩu').fill('123');
    await learner.getByRole('button', { name: 'Vào phòng thi' }).click();
    await expect.poll(() => learner.evaluate(async () => (await (window as any).contest.state()).connected), { timeout: 30000 }).toBe(true);
    const newView = await student.evaluate(({ BrowserWindow }) => (BrowserWindow.getAllWindows().flatMap(w => w.contentView.children).find((v: any) => v.webContents) as any)?.webContents.id);
    expect(newView).toBeTruthy();
    expect(newView).not.toBe(oldView);
    await learner.locator('#logout').click();
    await expect.poll(()=>learner.locator('#exit-dialog').isVisible()).toBe(true);
    await learner.locator('#exit-cancel').click();
    await expect.poll(()=>learner.locator('#exit-dialog').isVisible()).toBe(false);
    expect((await learner.evaluate(async()=>(window as any).contest.state())).user.role).toBe('student');
    await learner.locator('#logout').click();
    const approval=await dashboard.evaluate(async()=>{
      const bridge=(window as any).icpcManager;
      const owner=(await bridge.request({method:'GET',path:'/api/students'})).find((item:any)=>item.username==='qa.student');
      return bridge.request({method:'POST',path:`/api/admin/students/${owner.id}/exit-code`});
    });
    await learner.locator('#exit-code').fill(approval.code);
    await learner.locator('#exit-submit').click();
    await expect.poll(()=>learner.locator('#login-form').isVisible()).toBe(true);
    expect((await learner.evaluate(async()=>(window as any).contest.state())).user).toBeFalsy();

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

    const tempPrefix = resolve(tmpdir(), 'icpc-packaged-qa-');
    if (!resolve(root).startsWith(tempPrefix)) throw new Error('Refusing to remove a path outside the fixture temp prefix');
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
}, 180000);
