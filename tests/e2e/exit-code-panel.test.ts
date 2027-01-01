import { afterAll, beforeAll, expect, it } from 'vitest';
import { chromium, type Browser, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import { fileURLToPath } from 'node:url';

let vite:ViteDevServer,browser:Browser,base:string;
beforeAll(async()=>{
  vite=await createServer({root:fileURLToPath(new URL('../../apps/web/',import.meta.url)),server:{host:'127.0.0.1',port:0},logLevel:'silent'});
  await vite.listen();base=vite.resolvedUrls!.local[0];
  browser=await chromium.launch({headless:true,...(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{})});
},30000);
afterAll(async()=>{await browser?.close();await vite?.close()});

async function dashboard(page:Page) {
  await page.addInitScript(()=>{
    const room=(id:string)=>({id,name:`Room ${id}`,contestUrl:'https://codeforces.com/contest/1',startAt:'2026-01-01T00:00:00.000Z',endAt:'2026-01-02T00:00:00.000Z',allowedHosts:['codeforces.com'],allowedApps:[]});
    const pending:{resolve:(value:unknown)=>void}[]=[];
    Object.assign(window,{exitCalls:[],pendingExit:pending,resolveExit:(ttl=300000)=>pending.shift()?.resolve({code:'012345',expiresAt:new Date(Date.now()+ttl).toISOString()}),failExit:false});
    Object.assign(window,{icpcManager:{
      state:async()=>({phase:'ready',user:{id:'admin',role:'admin'},connection:{state:'connected'}}),subscribe:()=>()=>{},
      request:async(input:{path:string;method:string})=>{
        if(input.path.endsWith('/exit-code')){
          (window as unknown as {exitCalls:unknown[]}).exitCalls.push(input);
          if((window as unknown as {failExit:boolean}).failExit)throw new Error('private PIN 654321 manager:request');
          return new Promise(resolve=>pending.push({resolve}));
        }
        if(input.path==='/api/auth/me')return {id:'admin',role:'admin'};
        if(input.path==='/api/rooms')return [room('a'),room('b')];
        if(input.path.startsWith('/api/students')){const roomId=new URL(input.path,'http://fixture').searchParams.get('roomId');return [{id:`student-${roomId}`,roomId,role:'student',username:'fixture',displayName:`Student ${roomId}`,presence:{studentId:`student-${roomId}`,online:false,lastSeenAt:null}}];}
        if(input.path.includes('/standings'))return {snapshot:null,updatedAt:null};
        return [];
      },logout:async()=>({ok:true})
    }});
  });
  await page.goto(base);await page.getByRole('button',{name:'Chi tiết',exact:true}).click();
}

it('issues through the manager bridge, hides codes on dismissal and room switches, and sanitizes failures',async()=>{
  const page=await browser.newPage({viewport:{width:1440,height:1000}});
  try {
    await dashboard(page);
    expect(await page.getByLabel('Mã thoát',{exact:true}).count()).toBe(0);
    await page.getByRole('button',{name:'Tạo mã thoát',exact:true}).click();
    await page.waitForFunction(()=>(window as unknown as {exitCalls:unknown[]}).exitCalls.length===1);
    expect(await page.evaluate(()=>(window as unknown as {exitCalls:unknown[]}).exitCalls[0])).toEqual({method:'POST',path:'/api/admin/students/student-a/exit-code'});
    await page.evaluate(()=>{(window as unknown as {resolveExit:()=>void}).resolveExit()});
    await page.getByLabel('Mã thoát',{exact:true}).waitFor();expect(await page.getByLabel('Mã thoát',{exact:true}).innerText()).toBe('012345');
    await page.getByRole('button',{name:'Ẩn mã thoát',exact:true}).click();
    expect(await page.getByLabel('Mã thoát',{exact:true}).count()).toBe(0);
    await page.getByRole('button',{name:'Tạo mã thoát',exact:true}).click();
    await page.waitForFunction(()=>(window as unknown as {exitCalls:unknown[]}).exitCalls.length===2);
    await page.getByRole('button',{name:'Room b',exact:false}).click();
    await page.evaluate(()=>{(window as unknown as {resolveExit:()=>void}).resolveExit()});
    await page.getByRole('button',{name:'Chi tiết',exact:true}).click();
    expect(await page.getByLabel('Mã thoát',{exact:true}).count()).toBe(0);
    await page.evaluate(()=>{(window as unknown as {failExit:boolean}).failExit=true});
    await page.getByRole('button',{name:'Tạo mã thoát',exact:true}).click();
    await page.getByText('Không thể tạo mã thoát. Vui lòng thử lại.',{exact:true}).waitFor();
    expect(await page.locator('body').innerText()).not.toMatch(/654321|manager:request|private PIN/);
    await page.evaluate(()=>{(window as unknown as {failExit:boolean}).failExit=false});
    await page.getByRole('button',{name:'Tạo mã thoát',exact:true}).click();
    await page.waitForFunction(()=>(window as unknown as {exitCalls:unknown[]}).exitCalls.length===4);
    await page.evaluate(()=>{(window as unknown as {resolveExit:(ttl:number)=>void}).resolveExit(750)});
    await page.getByLabel('Mã thoát',{exact:true}).waitFor();
    await page.getByLabel('Mã thoát',{exact:true}).waitFor({state:'detached'});
  } finally {await page.close();}
},30000);

it('allows keyboard dismissal of a revealed exit PIN',async()=>{
  const page=await browser.newPage({viewport:{width:1440,height:1000}});
  try {
    await dashboard(page);
    await page.getByRole('button',{name:'Tạo mã thoát',exact:true}).focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(()=>(window as unknown as {exitCalls:unknown[]}).exitCalls.length===1);
    await page.evaluate(()=>{(window as unknown as {resolveExit:()=>void}).resolveExit()});
    await page.getByLabel('Mã thoát',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Ẩn mã thoát',exact:true}).focus();
    await page.keyboard.press('Enter');
    expect(await page.getByLabel('Mã thoát',{exact:true}).count()).toBe(0);
  } finally {await page.close();}
},30000);
