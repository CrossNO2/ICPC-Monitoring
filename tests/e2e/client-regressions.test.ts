import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import { fileURLToPath } from 'node:url';

let vite: ViteDevServer, browser: Browser, base: string;
const rooms = ['a','b'].map(id => ({id,name:`Phòng ${id.toUpperCase()}`,contestUrl:'https://codeforces.com/contest/123',startAt:'2026-01-01T09:00:00.000Z',endAt:'2026-01-01T14:00:00.000Z',allowedHosts:['codeforces.com'],allowedApps:[],createdAt:''}));
const student = (roomId: string) => ({id:`student-${roomId}`,roomId,role:'student',username:`student.${roomId}`,displayName:`Student ${roomId.toUpperCase()}`,presence:{studentId:`student-${roomId}`,online:false,lastSeenAt:null}});

beforeAll(async () => {
  vite = await createServer({root:fileURLToPath(new URL('../../apps/web/',import.meta.url)),server:{host:'127.0.0.1',port:0},logLevel:'silent'});
  await vite.listen();base=vite.resolvedUrls!.local[0];
  browser=await chromium.launch({headless:true,...(process.env.CHROME_PATH ? {executablePath:process.env.CHROME_PATH} : {})});
},30000);
afterAll(async () => {await browser?.close();await vite?.close()});

async function dashboard(page:Page, delayedA?:()=>Promise<void>) {
  await page.addInitScript(()=>{
    sessionStorage.setItem('icpc-admin-token','test-token');
    class FixtureSocket { send(){} close(){} }
    Object.defineProperty(window,'WebSocket',{value:FixtureSocket});
  });
  await page.route('**/api/**',async route=>{
    const url=new URL(route.request().url()),path=url.pathname;
    let body:unknown=[];
    if(path==='/api/auth/me')body={id:'admin',role:'admin',username:'admin'};
    else if(path==='/api/auth/login')body={token:'test-token',user:{id:'admin',role:'admin'}};
    else if(path==='/api/rooms')body=rooms;
    else if(path==='/api/students'){const id=url.searchParams.get('roomId')!;if(id==='a'&&delayedA)await delayedA();body=[student(id)]}
    else if(path.includes('/standings'))body={snapshot:null,updatedAt:null};
    await route.fulfill({json:body});
  });
  await page.goto(base);
  await page.getByRole('button',{name:'Cấu hình phòng',exact:true}).waitFor();
}

describe('dashboard navigation regressions',()=>{
  it('shows inline validation, normalizes copied links and retains drafts after a failed save',async()=>{
    const page=await browser.newPage();let payload:Record<string,unknown>|undefined,fail=true;
    try{
      await dashboard(page);
      await page.route('**/api/rooms/a',async route=>{
        payload=route.request().postDataJSON();
        await route.fulfill(fail?{status:400,json:{error:{code:'VALIDATION',message:"Error invoking remote method 'manager:request': private host"}}}:{json:{...rooms[0],...payload}});
      });
      await page.getByRole('button',{name:'Cấu hình phòng',exact:true}).click();
      await page.getByLabel('Đường dẫn contest Codeforces').fill('https://evil.org/contest/123');
      await page.getByLabel('Máy chủ được phép').fill('example.org');
      await page.getByRole('button',{name:'Lưu cấu hình',exact:true}).click();
      await page.locator('#room-url-feedback').waitFor();
      expect(await page.locator('#room-hosts-feedback').isVisible()).toBe(true);
      expect(payload).toBeUndefined();
      await page.getByLabel('Đường dẫn contest Codeforces').fill('https://www.codeforces.com/contest/123/problem/A?locale=en#statement');
      await page.getByLabel('Máy chủ được phép').fill('codeforces.com');
      await page.getByRole('button',{name:'Lưu cấu hình',exact:true}).click();
      await page.locator('.global-error').waitFor();
      expect(await page.locator('.global-error').innerText()).not.toMatch(/manager:request|private host/);
      expect(payload?.contestUrl).toBe('https://codeforces.com/contest/123');
      await page.getByRole('button',{name:'Tổng quan',exact:true}).click();
      await page.getByRole('button',{name:'Cấu hình phòng',exact:true}).click();
      expect(await page.getByLabel('Đường dẫn contest Codeforces').inputValue()).toContain('/problem/A');
      fail=false;
      await page.getByRole('button',{name:'Lưu cấu hình',exact:true}).click();
      await page.waitForLoadState('networkidle');
      expect(await page.getByLabel('Đường dẫn contest Codeforces').inputValue()).toBe('https://codeforces.com/contest/123');
    }finally{await page.close()}
  },30000);
  it('retains room and new-room drafts across tabs and rooms; clears them on logout',async()=>{
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    try{
      await dashboard(page);
      await page.getByRole('button',{name:'Cấu hình phòng',exact:true}).click();
      await page.getByLabel('Tên phòng',{exact:true}).fill('Bản nháp A');
      await page.getByLabel('Nội dung CSV').fill('displayName\nDraft Student');
      await page.getByRole('button',{name:'Tổng quan',exact:true}).click();
      await page.getByRole('button',{name:'Cấu hình phòng',exact:true}).click();
      expect(await page.getByLabel('Tên phòng',{exact:true}).inputValue()).toBe('Bản nháp A');
      await page.getByRole('button',{name:'Phòng B',exact:true}).click();
      await page.getByLabel('Tên phòng',{exact:true}).fill('Bản nháp B');
      await page.getByRole('button',{name:'Phòng A',exact:true}).click();
      expect(await page.getByLabel('Nội dung CSV').inputValue()).toBe('displayName\nDraft Student');
      expect(await page.getByLabel('Tên phòng',{exact:true}).inputValue()).toBe('Bản nháp A');
      await page.getByRole('button',{name:'Thêm phòng',exact:true}).click();
      await page.getByLabel('Tên phòng',{exact:true}).fill('Phòng mới chưa lưu');
      await page.getByRole('button',{name:'Tổng quan',exact:true}).click();
      await page.getByRole('button',{name:'Cấu hình phòng',exact:true}).click();
      expect(await page.getByLabel('Tên phòng',{exact:true}).inputValue()).toBe('Phòng mới chưa lưu');
      for(const width of [390,768,1440]){
        await page.setViewportSize({width,height:900});
        expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
      }
      await page.setViewportSize({width:1440,height:900});
      await page.getByRole('button',{name:'Đăng xuất',exact:true}).click();
      await page.getByLabel('Mật khẩu',{exact:true}).fill('secret');
      await page.getByRole('button',{name:'Đăng nhập',exact:true}).click();
      await page.getByRole('button',{name:'Cấu hình phòng',exact:true}).click();
      expect(await page.getByLabel('Tên phòng',{exact:true}).inputValue()).toBe('Phòng A');
      expect(await page.getByLabel('Nội dung CSV').inputValue()).toBe('');
      await page.getByRole('button',{name:'Thêm phòng',exact:true}).click();
      expect(await page.getByLabel('Tên phòng',{exact:true}).inputValue()).toBe('');
    }finally{await page.close()}
  },30000);

  it('rejects a late room A response after room B is selected',async()=>{
    const page=await browser.newPage();let release!:()=>void;
    const pending=new Promise<void>(resolve=>{release=resolve});
    try{
      await dashboard(page,()=>pending);
      await page.getByRole('button',{name:'Phòng B',exact:true}).click();
      await page.getByText('Student B',{exact:true}).waitFor();
      release();
      // A completed browser request must not alter B's rendered roster.
      await page.waitForLoadState('networkidle');
      expect(await page.getByText('Student A',{exact:true}).count()).toBe(0);
      expect(await page.getByText('Student B',{exact:true}).count()).toBe(1);
    }finally{release();await page.close()}
  },30000);
});
