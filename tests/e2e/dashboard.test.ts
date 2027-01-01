import { test, expect } from 'vitest';
import { chromium } from 'playwright';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createApplication } from '../../apps/server/src/app';

test('administrator creates room, imports student and updates alert in the dashboard', async () => {
  const dir=await mkdtemp(join(tmpdir(),'icpc-ui-'));
  const secret=`qa-${randomUUID()}`; const origins:string[]=[];
  const server=await createApplication({dataDir:dir,adminPassword:secret,origins});
  await new Promise<void>(resolve=>server.server.listen(0,'127.0.0.1',resolve));
  const address=server.server.address(); if(!address||typeof address==='string')throw new Error('No listener');
  const base=`http://127.0.0.1:${address.port}`; origins.push(base);
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH || undefined});
  try {
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    await page.goto(base);
    await page.getByLabel('Mật khẩu').fill(secret);
    await page.getByRole('button',{name:'Đăng nhập'}).click();
    await page.getByRole('button',{name:'Tạo phòng thi'}).click();
    await page.getByLabel('Tên phòng').fill('QA Room');
    await page.getByLabel('Đường dẫn contest Codeforces').fill('https://codeforces.com/contest/123');
    await page.getByLabel('Bắt đầu').fill('2026-01-01T09:00');
    await page.getByLabel('Kết thúc').fill('2026-01-01T14:00');
    await page.getByRole('button',{name:'Lưu cấu hình'}).click();
    await expect.poll(async()=>page.getByText('Thông tin phòng thi').isVisible()).toBe(true);
    await page.getByLabel('Nội dung CSV').fill('displayName,username,handle,seat\nQA Student,qa.student,handle,01');
    await page.getByRole('button',{name:'Nhập danh sách'}).click();
    await expect.poll(async()=>page.getByText('Đã tạo 1 tài khoản.').isVisible()).toBe(true);
    await page.getByRole('button',{name:'Tổng quan'}).click();
    await expect.poll(async()=>page.getByText('QA Student').isVisible()).toBe(true);
    const login=await fetch(`${base}/api/auth/login`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'qa.student',password:'123'})});
    const {token}=await login.json() as {token:string};
    const event={id:randomUUID(),kind:'qa_navigation_blocked',at:new Date().toISOString(),details:{destination:'blocked.example'}};
    const response=await fetch(`${base}/api/student/events`,{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${token}`},body:JSON.stringify({events:[event]})});
    expect(response.status).toBe(200);
    await expect.poll(async()=>page.getByRole('button',{name:/Mở cảnh báo, 1 chưa giải quyết/}).isVisible()).toBe(true);
    await page.getByRole('button',{name:/Mở cảnh báo/}).click();
    await expect.poll(async()=>page.locator('.alert-card').getByText('QA Student').isVisible()).toBe(true);
    await page.getByLabel('Trạng thái').selectOption('resolved');
    await expect.poll(async()=>page.getByLabel('Trạng thái').inputValue()).toBe('resolved');
    await mkdir('reports/tests', { recursive: true });
    await page.screenshot({path:'reports/tests/dashboard.png',fullPage:true});
  } finally {await browser.close();await server.close();await rm(dir,{recursive:true,force:true});}
},30000);

