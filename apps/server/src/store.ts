import { randomBytes, scrypt as scryptCallback, timingSafeEqual, createHash, randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { mkdir, open, readFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import type { User, Room, Alert, AuditEntry, MonitoringEvent } from '@icpc/shared';

const scrypt = promisify(scryptCallback);
export const now = () => new Date().toISOString();
export const id = () => randomUUID();
export const digest = (value:string) => createHash('sha256').update(value).digest('hex');
export async function hashPassword(password:string) {
  const salt = randomBytes(16).toString('hex');
  const derived = await scrypt(password, salt, 64) as Buffer;
  return `${salt}:${derived.toString('hex')}`;
}
export async function checkPassword(password:string, hash:string) {
  const [salt, encoded] = hash.split(':');
  if (!salt || !encoded) return false;
  const expected = Buffer.from(encoded, 'hex');
  const actual = await scrypt(password, salt, 64) as Buffer;
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
export interface StoredUser extends User { passwordHash:string }
export interface Session {id:string;userId:string;tokenHash:string;createdAt:string;expiresAt:string}
export interface State {version:1;rooms:Room[];users:StoredUser[];sessions:Session[];alerts:Alert[];audit:AuditEntry[];events:{studentId:string;event:MonitoringEvent}[]}
export function publicUser(user:StoredUser):User {
  const {passwordHash:_, ...safe} = user;
  return safe;
}
export class Store {
  state:State = {version:1,rooms:[],users:[],sessions:[],alerts:[],audit:[],events:[]};
  private tail:Promise<unknown> = Promise.resolve();
  constructor(readonly directory:string) {}
  async init(username?:string,password?:string) {
    await mkdir(this.directory,{recursive:true,mode:0o700});
    try {
      const value = JSON.parse(await readFile(join(this.directory,'state.json'),'utf8'));
      if(value.version!==1 || !['rooms','users','sessions','alerts','audit','events'].every(k=>Array.isArray(value[k]))) throw new Error('Unsupported or invalid state file');
      this.state = value;
      const usernames = new Set<string>();
      for(const user of this.state.users) {
        if(usernames.has(user.username) || !['student','admin'].includes(user.role) || (user.role==='student' && !this.state.rooms.some(r=>r.id===user.roomId))) throw new Error('Invalid stored user relationship');
        usernames.add(user.username);
      }
      const users=new Map(this.state.users.map(u=>[u.id,u]));
      for(const session of this.state.sessions)if(!users.has(session.userId))throw new Error('Invalid stored session relationship');
      for(const alert of this.state.alerts)if(users.get(alert.studentId)?.roomId!==alert.roomId)throw new Error('Invalid stored alert relationship');
      for(const event of this.state.events)if(users.get(event.studentId)?.role!=='student')throw new Error('Invalid stored event relationship');
    } catch(error) { if((error as NodeJS.ErrnoException).code!=='ENOENT') throw error; }
    if(password!==undefined) {
      if(!username)throw new Error('Administrator username required');
      const existingAdmin=this.state.users.find(u=>u.role==='admin');
      if(this.state.users.some(u=>u.username===username&&u.role!=='admin'))throw new Error('Admin username conflicts with an existing student');
      const credentialsChanged=existingAdmin && (existingAdmin.username!==username || !await checkPassword(password,existingAdmin.passwordHash));
      const passwordHash=await hashPassword(password);
      await this.mutate(state=>{
        const admin=state.users.find(u=>u.role==='admin');
        if(admin){admin.username=username;admin.passwordHash=passwordHash;}
        else state.users.push({id:id(),role:'admin',username,displayName:'Administrator',passwordHash});
        state.sessions=state.sessions.filter(s=>Date.parse(s.expiresAt)>Date.now()&&!(credentialsChanged&&s.userId===existingAdmin?.id));
      });
    }
  }
  async provisionAdmin(username:string,password:string) {
    if(!/^[a-zA-Z0-9_.-]{1,64}$/.test(username)||password.length<12||password.length>512)throw new Error('Use a valid username and password of 12-512 characters');
    const passwordHash=await hashPassword(password);
    await this.mutate(state=>{
      if(state.users.some(u=>u.role==='admin'))throw new Error('Administrator already configured');
      if(state.users.some(u=>u.username===username.toLowerCase()))throw new Error('Username already exists');
      state.users.push({id:id(),role:'admin',username:username.toLowerCase(),displayName:'Administrator',passwordHash});
    });
  }
  async flush(){await this.tail;}
  async mutate<T>(change:(state:State)=>T):Promise<T> {
    const operation=this.tail.then(async()=>{
      const next=structuredClone(this.state);
      const result=change(next);
      next.audit=next.audit.slice(-20000); next.events=next.events.slice(-50000); next.alerts=next.alerts.slice(-20000);
      const file=join(this.directory,`state.${id()}.tmp`);
      const handle=await open(file,'wx',0o600);
      try {await handle.writeFile(JSON.stringify(next));await handle.sync();} finally {await handle.close();}
      await rename(file,join(this.directory,'state.json'));
      this.state=next;
      return result;
    });
    this.tail=operation.catch(()=>undefined);
    return operation;
  }
}
export function audit(state:State,actorId:string,sessionId:string,action:string,targetId?:string,details:Record<string,unknown>={}) {
  state.audit.push({id:id(),at:now(),actorId,sessionId,action,targetId,details});
}
