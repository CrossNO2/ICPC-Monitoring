import { test, expect } from 'vitest';
import { _electron as electron } from 'playwright';
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { provisionIdentity } from '../../apps/server/src/identity';

// Opt-in: points at an already built win-unpacked directory. Always copies it to a temporary directory.
test.skipIf(!process.env.ICPC_QA_UNPACKED)('packaged executable cold starts, provisions, logs in, and discovers a student', async () => {
  const root = await mkdtemp(join(tmpdir(), 'icpc-packaged-qa-'));
  const appDir = join(root, 'app');
  const profile = join(root, 'manager');
  const studentProfile = join(root, 'student');
  let manager: Awaited<ReturnType<typeof electron.launch>> | undefined;
  let student: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    await cp(resolve(process.env.ICPC_QA_UNPACKED!), appDir, { recursive: true });
    const identityDir = join(root, 'private-identity');
    const identity = await provisionIdentity(identityDir, 'QA test room');
    await cp(identityDir, join(profile, 'deployments', identity.publicDeployment.deploymentId, 'identity'), { recursive: true });
    await writeFile(join(appDir, 'resources', 'deployment.json'), JSON.stringify(identity.publicDeployment));
    const executablePath = join(appDir, 'ICPC Monitoring.exe');
    const env = { ...process.env, PATH: join(process.env.SystemRoot || 'C:\\Windows', 'System32'), ICPC_PROFILE_DIR: profile };
    manager = await electron.launch({ executablePath, cwd: root, env, timeout: 30000 });
    const role = await manager.firstWindow();
    const nextWindow = manager.waitForEvent('window');
    await role.getByRole('button', { name: 'Quản lý · Mở máy chủ' }).click();
    const dashboard = await nextWindow;
    await expect.poll(() => dashboard.getByText('Tạo tài khoản quản trị').isVisible(), { timeout: 30000 }).toBe(true);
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
    student = await electron.launch({ executablePath, cwd: root, env: { ...env, ICPC_PROFILE_DIR: studentProfile }, timeout: 30000 });
    const learner = await student.firstWindow();
    await learner.getByRole('button', { name: 'Thí sinh', exact: true }).click();
    await expect.poll(() => learner.locator('#login-form').isVisible(), { timeout: 30000 }).toBe(true);
    await learner.getByLabel('Tên đăng nhập').fill('qa.student');
    await learner.getByLabel('Mật khẩu').fill('123');
    await learner.getByRole('button', { name: 'Vào phòng thi' }).click();
    await expect.poll(() => learner.locator('#workspace').isVisible(), { timeout: 30000 }).toBe(true);
    await expect.poll(() => learner.locator('#student-name').textContent()).toContain('QA Student');
  } finally {
    await student?.close().catch(() => {});
    await manager?.close().catch(() => {});
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
}, 120000);
