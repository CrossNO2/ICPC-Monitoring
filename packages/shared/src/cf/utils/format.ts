import type { CfParty } from '../types/cfApi';

const PRACTICE_SENTINEL_SECONDS = 2_000_000_000;

/**
 * Round floating point score to 4 decimal places to eliminate IEEE-754 noise
 * (e.g. 93.20000000000001 -> 93.2).
 */
export function roundScore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 10_000) / 10_000;
}

/**
 * Format IOI/ICPC score cleanly without trailing zeroes (e.g. 100, 93.2, 56.25).
 */
export function formatScore(value: number): string {
  const rounded = roundScore(value);
  if (Number.isInteger(rounded)) {
    return String(rounded);
  }
  return rounded.toFixed(4).replace(/\.?0+$/, '');
}

/**
 * Format contest relative time in seconds as HH:MM (or D:HH:MM if >= 24h),
 * matching Codeforces standings cell timestamps.
 */
export function formatSolveTime(seconds?: number): string {
  if (seconds === undefined || seconds === null || seconds < 0 || seconds >= PRACTICE_SENTINEL_SECONDS) {
    return '';
  }
  const totalMinutes = Math.floor(seconds / 60);
  const minutes = totalMinutes % 60;
  const totalHours = Math.floor(totalMinutes / 60);
  if (totalHours >= 24) {
    const days = Math.floor(totalHours / 24);
    const hours = totalHours % 24;
    return `${days}:${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
  }
  return `${String(totalHours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

/**
 * Format clock countdown/elapsed duration as HH:MM:SS (or Dd HH:MM:SS).
 */
export function formatClock(seconds: number): string {
  const clamped = Math.max(0, Math.floor(seconds));
  const secs = clamped % 60;
  const mins = Math.floor(clamped / 60) % 60;
  const totalHours = Math.floor(clamped / 3600);
  if (totalHours >= 24) {
    const days = Math.floor(totalHours / 24);
    const hours = totalHours % 24;
    return `${days}d ${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(totalHours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/**
 * Canonical unique key for a Codeforces Party.
 * Separates official CONTESTANT rows from PRACTICE/VIRTUAL rows for the same handle,
 * and uses teamId when available for team contests.
 */
export function getPartyKey(party: CfParty): string {
  const virtualSuffix =
    party.participantType === 'VIRTUAL' && typeof party.startTimeSeconds === 'number'
      ? `@${party.startTimeSeconds}`
      : '';

  if (party.teamId !== undefined && party.teamId !== null) {
    return `${party.participantType}::T:${party.teamId}${virtualSuffix}`;
  }
  const handles = party.members
    .map((m) => m.handle.trim().toLowerCase())
    .sort()
    .join(',');
  if (handles.length > 0) {
    return `${party.participantType}::U:${handles}${virtualSuffix}`;
  }
  const ghostId =
    typeof party.participantId === 'number'
      ? `#${party.participantId}`
      : (party.teamName ?? 'unknown').trim().toLowerCase();
  return `${party.participantType}::G:${ghostId}${virtualSuffix}`;
}

/**
 * Display label for a party (used for tooltips, aria labels, and tie-breaking).
 */
export function getPartyDisplayName(party: CfParty): string {
  const memberHandles = party.members.map((m) => m.handle).join(', ');
  if (party.teamName) {
    return memberHandles ? `${party.teamName}: ${memberHandles}` : party.teamName;
  }
  return memberHandles || 'Unknown';
}

export function buildProblemUrl(contestId: number, problemIndex: string, groupCode?: string): string {
  if (groupCode) {
    return `https://codeforces.com/group/${encodeURIComponent(groupCode)}/contest/${contestId}/problem/${encodeURIComponent(problemIndex)}`;
  }
  // Gym/Mashup contests on Codeforces typically have IDs >= 100000
  const segment = contestId >= 100_000 ? 'gym' : 'contest';
  return `https://codeforces.com/${segment}/${contestId}/problem/${encodeURIComponent(problemIndex)}`;
}

export function buildProfileUrl(handle: string): string {
  return `https://codeforces.com/profile/${encodeURIComponent(handle)}`;
}

export function buildTeamUrl(teamId: number): string {
  return `https://codeforces.com/team/${teamId}`;
}
