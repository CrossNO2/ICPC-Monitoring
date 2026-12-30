import {describe,it,expect} from 'vitest';
import {previewState} from './preview-policy';
const request={id:'r',status:'active',expiresAt:'2026-01-01T00:01:00Z'} as any;
const frame={requestId:'r'} as any;
describe('screen preview freshness',()=>{
  it('never displays retained pixels when connection drops',()=>expect(previewState(false,request,frame,0)).toBe('disconnected'));
  it('expires locally without a server event',()=>expect(previewState(true,request,frame,Date.parse(request.expiresAt))).toBe('expired'));
  it('requires matching active consent and live connection',()=>{expect(previewState(true,request,frame,0)).toBe('live');expect(previewState(true,{...request,status:'stopped'},frame,0)).toBe('waiting');expect(previewState(true,request,{...frame,requestId:'other'},0)).toBe('waiting');});
});
