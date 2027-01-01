import { describe, expect, it } from 'vitest';
import { normalizeContestUrl, roomDraft, validateRoomDraft } from './room-form';
import { RequestGuard } from './request-guard';
import { safeApiError } from './api-errors';

describe('room configuration validation', () => {
  it.each([
    ['https://codeforces.com/contest/123', 'https://codeforces.com/contest/123'],
    ['https://www.codeforces.com/contest/123/problem/A?locale=en#statement', 'https://codeforces.com/contest/123'],
    ['https://codeforces.com/gym/100001/standings/', 'https://codeforces.com/gym/100001'],
    ['https://codeforces.com/group/AbCd12/contest/123/problems#A', 'https://codeforces.com/group/AbCd12/contest/123'],
  ])('normalizes a copied contest link %s', (input, expected) => expect(normalizeContestUrl(input)).toBe(expected));
  it.each(['http://codeforces.com/contest/123', 'https://codeforces.com.evil.org/contest/123', 'https://codeforces.com@evil.org/contest/123', 'https://owner@codeforces.com/contest/123', 'https://codeforces.com:8080/contest/123', 'https://codeforces.com/blog/entry/123', 'https://codeforces.com/contest/0', 'https://codeforces.com/contest/9007199254740992', 'https://codeforces.com/group/a-b/contest/123', 'https://codeforces.com/contest/123/unrelated'])('rejects unrelated or unsafe links %s', input => expect(normalizeContestUrl(input)).toBeNull());
  it('validates fields together and produces canonical payloads', () => {
    const draft = {...roomDraft(), name:' Phòng A ', url:'https://www.codeforces.com/contest/123/standings?x=1', start:'2026-01-01T09:00', end:'2026-01-01T14:00'};
    expect(validateRoomDraft(draft)).toMatchObject({errors:{},payload:{name:'Phòng A',contestUrl:'https://codeforces.com/contest/123',allowedHosts:['codeforces.com']}});
    expect(validateRoomDraft({...draft,hosts:'example.org',end:draft.start}).errors).toHaveProperty('hosts');
    expect(validateRoomDraft({...draft,hosts:'https://codeforces.com',start:''}).errors).toHaveProperty('start');
    for (const hosts of ['*.codeforces.com', 'codeforces.com:443', 'codeforces.com/path', 'CODEFORCES.COM']) expect(validateRoomDraft({...draft,hosts}).errors.hosts).toBeTruthy();
  });
});

describe('room request generations', () => {
  it('rejects late A responses after B, including a return to A and logout', async () => {
    const guard = new RequestGuard(); guard.setScope('session:A');
    const oldA = guard.begin('room'), standingsA = guard.begin('standings');
    guard.setScope('session:B'); const currentB = guard.begin('room');
    await Promise.resolve();
    expect(oldA()).toBe(false); expect(standingsA()).toBe(false); expect(currentB()).toBe(true);
    guard.setScope('session:A'); expect(oldA()).toBe(false);
    const newA = guard.begin('room'); guard.begin('room'); expect(newA()).toBe(false);
    const logout = guard.begin('resolver'); guard.setScope('logout'); expect(logout()).toBe(false);
  });
  it('keeps independent current channels valid', () => {
    const guard = new RequestGuard();guard.setScope('A');const room=guard.begin('room');guard.begin('standings');expect(room()).toBe(true);
  });
});

it('never exposes raw transport or validation details', () => {
  expect(safeApiError(new Error("Error invoking remote method 'manager:request': secret host")).message).not.toMatch(/manager:request|secret/);
  expect(safeApiError({code:'RESOLVER_UNAVAILABLE',message:'private upstream'}).message).toContain('Chưa thể mở băng');
});
