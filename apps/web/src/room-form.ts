import type { Room } from '@icpc/shared';

export interface RoomDraft { name: string; url: string; start: string; end: string; hosts: string; apps: string; csv: string }
export type RoomErrors = Partial<Record<keyof RoomDraft, string>>;
const localTime = (value: string) => value ? new Date(Date.parse(value) - new Date(value).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '';
export function roomDraft(room?: Room): RoomDraft {
  return { name: room?.name ?? '', url: room?.contestUrl ?? '', start: localTime(room?.startAt ?? ''), end: localTime(room?.endAt ?? ''), hosts: room?.allowedHosts.join('\n') ?? 'codeforces.com', apps: room?.allowedApps.join('\n') ?? '', csv: '' };
}
export const splitList = (value: string) => value.split(/\n|,/).map(s => s.trim()).filter(Boolean);

export function normalizeContestUrl(input: string): string | null {
  try {
    const url = new URL(input.trim());
    if (url.protocol !== 'https:' || !['codeforces.com', 'www.codeforces.com'].includes(url.hostname) || url.username || url.password || url.port) return null;
    const match = url.pathname.match(/^(\/(?:contest|gym)\/([1-9]\d*)|\/group\/[a-zA-Z0-9]+\/contest\/([1-9]\d*))(?:\/(?:standings|problems|problem\/[a-zA-Z0-9]+))?\/?$/);
    if (!match || !Number.isSafeInteger(Number(match[2] ?? match[3]))) return null;
    return 'https://codeforces.com' + match[1];
  } catch { return null; }
}

export function validateRoomDraft(draft: RoomDraft) {
  const errors: RoomErrors = {};
  const contestUrl = normalizeContestUrl(draft.url);
  if (!draft.name.trim() || draft.name.trim().length > 160) errors.name = 'Tên phòng cần từ 1 đến 160 ký tự.';
  if (!contestUrl || contestUrl.length > 300) errors.url = 'Dùng liên kết HTTPS Codeforces dạng /contest/123, /gym/100001 hoặc /group/AbCd12/contest/123.';
  const start = Date.parse(draft.start), end = Date.parse(draft.end);
  if (!Number.isFinite(start)) errors.start = 'Chọn thời gian bắt đầu hợp lệ.';
  if (!Number.isFinite(end) || end <= start) errors.end = 'Thời gian kết thúc phải sau thời gian bắt đầu.';
  const allowedHosts = splitList(draft.hosts);
  if (allowedHosts.length > 50 || allowedHosts.some(host => host.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(host))) errors.hosts = 'Nhập tối đa 50 tên miền chính xác viết thường, không kèm https://, đường dẫn, cổng hay ký tự *.';
  else if (!allowedHosts.includes('codeforces.com')) errors.hosts = 'Danh sách phải có codeforces.com để thí sinh mở contest.';
  const allowedApps = splitList(draft.apps);
  if (allowedApps.length > 100 || allowedApps.some(app => app.length > 160)) errors.apps = 'Nhập tối đa 100 ứng dụng, mỗi tên không quá 160 ký tự.';
  return { errors, payload: { name: draft.name.trim(), contestUrl: contestUrl ?? '', startAt: Number.isFinite(start) ? new Date(start).toISOString() : '', endAt: Number.isFinite(end) ? new Date(end).toISOString() : '', allowedHosts, allowedApps } };
}
