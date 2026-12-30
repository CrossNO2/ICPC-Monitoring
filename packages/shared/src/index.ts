export type Role = 'admin' | 'student';
export type AlertStatus = 'open' | 'acknowledged' | 'in_progress' | 'resolved';
export interface User { id:string; role:Role; username:string; displayName:string; roomId?:string; handle?:string; seat?:string }
export interface Room { id:string; name:string; contestUrl:string; startAt:string; endAt:string; allowedHosts:string[]; allowedApps:string[]; createdAt:string }
export interface Presence { studentId:string; online:boolean; lastSeenAt:string|null; platform?:string; appVersion?:string; capabilities?:string[] }
export interface Student extends User { presence:Presence }
export interface MonitoringEvent { id:string; kind:string; at:string; details:Record<string,unknown> }
export interface Alert { id:string; studentId:string; roomId:string; kind:string; details:Record<string,unknown>; status:AlertStatus; createdAt:string; updatedAt:string; updatedBy?:string }
export interface ScreenRequest { id:string; studentId:string; requestedBy:string; status:'pending'|'active'|'declined'|'failed'|'stopped'|'expired'; createdAt:string; expiresAt:string; reason?:string }
export interface ScreenFrame { requestId:string; studentId:string; capturedAt:string; jpeg:string }
export interface AuditEntry { id:string; at:string; actorId:string; sessionId?:string; action:string; targetId?:string; details:Record<string,unknown> }
export interface StandingsResponse { snapshot:import('./cf/types/scoreboard').ScoreboardSnapshot|null; updatedAt:string|null; error?:string }
export interface Envelope<T=unknown> {type:string; data:T; at:string}
export * from './cf/types/scoreboard';
export * from './cf/types/cfApi';
export * from './deployment';
