import type {ScreenFrame,ScreenRequest} from '@icpc/shared';
export function previewState(connected:boolean, request:ScreenRequest|undefined, frame:ScreenFrame|null, now:number):'disconnected'|'expired'|'live'|'waiting'{
  if(!connected)return 'disconnected';
  if(request&&Date.parse(request.expiresAt)<=now)return 'expired';
  return request?.status==='active'&&frame?.requestId===request.id?'live':'waiting';
}
