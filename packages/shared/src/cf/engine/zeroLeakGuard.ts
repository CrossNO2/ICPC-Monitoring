import type { CfContest, CfSubmission } from '../types/cfApi';
import { getPartyKey } from '../utils/format';

export interface FreezeInfo {
  hasFreezeConfig: boolean;
  freezeStartSeconds: number | null;
}

export interface SanitizedLiveSignals {
  /** Whether the scoreboard MUST render in strict frozen view right now. */
  isFrozenView: boolean;
  hasFreezeConfig: boolean;
  freezeStartSeconds: number | null;
  /** Keys "${partyKey}::${problemIndex}" that have active TESTING/SUBMITTED submissions (ONLY when NOT frozen). */
  testingCellKeys: Set<string>;
  /** Keys "${partyKey}::${problemIndex}" that have at least one official submission in [freezeStart, duration]. */
  frozenPendingCellKeys: Set<string>;
  /** Lowest submission ID currently in TESTING/SUBMITTED state (for incremental re-fetch watermark). */
  minActiveTestingSubmissionId: number | null;
}

/**
 * Freeze threshold comes 100% from Codeforces contest metadata (no manual override allowed).
 */
export function getFreezeInfo(contest: CfContest): FreezeInfo {
  const hasFreezeConfig =
    typeof contest.freezeDurationSeconds === 'number' &&
    contest.freezeDurationSeconds > 0 &&
    contest.durationSeconds > 0;

  if (!hasFreezeConfig) {
    return { hasFreezeConfig: false, freezeStartSeconds: null };
  }

  const freezeStartSeconds = Math.max(
    0,
    contest.durationSeconds - (contest.freezeDurationSeconds as number),
  );
  return { hasFreezeConfig: true, freezeStartSeconds };
}

export function isContestRunning(contest: CfContest): boolean {
  return (
    contest.phase === 'CODING' ||
    contest.phase === 'PENDING_SYSTEM_TEST' ||
    contest.phase === 'SYSTEM_TEST'
  );
}

/**
 * Derive current elapsed seconds safely, failing closed if metadata is missing during CODING.
 */
function resolveElapsedSeconds(contest: CfContest, currentElapsedSeconds?: number): number | null {
  if (typeof currentElapsedSeconds === 'number' && Number.isFinite(currentElapsedSeconds)) {
    return currentElapsedSeconds;
  }
  if (typeof contest.relativeTimeSeconds === 'number' && Number.isFinite(contest.relativeTimeSeconds)) {
    return contest.relativeTimeSeconds;
  }
  if (typeof contest.startTimeSeconds === 'number' && Number.isFinite(contest.startTimeSeconds)) {
    return Math.floor(Date.now() / 1000) - contest.startTimeSeconds;
  }
  return null;
}

/**
 * HARD INVARIANT - Should the Live View enforce strict Zero-Leak Freeze?
 * True whenever the contest has freeze configured AND either:
 * 1) Contest is in PENDING_SYSTEM_TEST / SYSTEM_TEST (always frozen until FINISHED),
 * 2) Contest is CODING and (frozen=true OR elapsed >= freezeStartSeconds OR elapsed unknown -> fail closed),
 * 3) Contest is FINISHED while CF still reports frozen=true (so Manager projector doesn't spoil before clicking Run!).
 */
export function shouldEnforceFrozenLiveView(
  contest: CfContest,
  currentElapsedSeconds?: number,
): boolean {
  const { hasFreezeConfig, freezeStartSeconds } = getFreezeInfo(contest);
  if (!hasFreezeConfig || freezeStartSeconds === null) {
    return false;
  }

  if (contest.phase === 'BEFORE') {
    return false;
  }

  if (contest.phase === 'PENDING_SYSTEM_TEST' || contest.phase === 'SYSTEM_TEST') {
    return true;
  }

  if (contest.phase === 'CODING') {
    if (contest.frozen) return true;
    const elapsed = resolveElapsedSeconds(contest, currentElapsedSeconds);
    // Fail closed if elapsed time cannot be determined during CODING with freeze configured
    if (elapsed === null) return true;
    return elapsed >= freezeStartSeconds;
  }

  // phase === 'FINISHED': stay frozen on Live screen while CF says frozen=true
  return Boolean(contest.frozen);
}

/**
 * Check if Run (Resolver) mode is permitted for the given role & contest state.
 * STRICT GUARD:
 * - Never allowed before FINISHED (even for Manager).
 * - Requires freezeDurationSeconds > 0 on CF.
 * - If CF still frozen=true -> ONLY MANAGER can run.
 * - If CF frozen=false -> BOTH MANAGER and VIEWER can run.
 */
export function canLaunchResolver(
  contest: CfContest,
  role: 'MANAGER' | 'VIEWER',
): { allowed: boolean; reason?: string } {
  const { hasFreezeConfig } = getFreezeInfo(contest);
  if (!hasFreezeConfig) {
    return {
      allowed: false,
      reason: 'Contest này không cấu hình thời gian đóng băng trên Codeforces.',
    };
  }
  if (contest.phase !== 'FINISHED') {
    return {
      allowed: false,
      reason: 'Chế độ Run chỉ mở sau khi contest kết thúc hoàn toàn.',
    };
  }
  if (contest.frozen && role !== 'MANAGER') {
    return { allowed: false, reason: 'Đang chờ BTC mở băng bảng xếp hạng.' };
  }
  return { allowed: true };
}

export function makeCellKey(partyKey: string, problemIndex: string): string {
  return `${partyKey}::${problemIndex}`;
}

/**
 * ZERO-LEAK BOUNDARY SANITIZER
 * Processes raw CfSubmission[] from contest.status BEFORE anything reaches UI state.
 * - Protects across the 2.2s polling gap: ANY official submission with `rel >= freezeStartSeconds`
 *   during a running contest is NEVER inspected for verdict/points/testing - it immediately
 *   activates frozen-view protection and adds ONLY to `frozenPendingCellKeys`.
 * - Merges `previousFrozenPendingKeys` so incremental polling never needs to retain raw post-freeze
 *   submission objects in memory.
 */
export function extractSanitizedLiveSignals(
  contest: CfContest,
  submissions: readonly CfSubmission[],
  currentElapsedSeconds?: number,
  previousFrozenPendingKeys?: ReadonlySet<string>,
  forceFrozenView = false,
): SanitizedLiveSignals {
  const { hasFreezeConfig, freezeStartSeconds } = getFreezeInfo(contest);
  let isFrozenView =
    forceFrozenView || shouldEnforceFrozenLiveView(contest, currentElapsedSeconds);

  const testingCellKeys = new Set<string>();
  const frozenPendingCellKeys = new Set<string>(previousFrozenPendingKeys ?? []);
  const latestByCell = new Map<string, { id: number; isTesting: boolean }>();

  const running = isContestRunning(contest);

  for (const sub of submissions) {
    if (sub.author.participantType === 'MANAGER') continue;

    const rel = sub.relativeTimeSeconds;
    const isOfficialTime =
      sub.author.participantType === 'CONTESTANT' &&
      rel >= 0 &&
      rel <= contest.durationSeconds;

    const partyKey = getPartyKey(sub.author);
    const cellKey = makeCellKey(partyKey, sub.problem.index);

    // Hard boundary check across the 2.2s poll gap: never read verdict of post-freeze official submission
    // while contest is running or still frozen on CF.
    if (
      hasFreezeConfig &&
      freezeStartSeconds !== null &&
      isOfficialTime &&
      rel >= freezeStartSeconds &&
      (running || contest.frozen)
    ) {
      isFrozenView = true;
      frozenPendingCellKeys.add(cellKey);
      continue;
    }

    if (isFrozenView) {
      // Do NOT expose testing pulse during frozen view to prevent side-channel leaks.
      continue;
    }

    if (running) {
      const isTesting =
        sub.verdict === undefined ||
        sub.verdict === 'TESTING' ||
        sub.verdict === 'SUBMITTED';

      const prev = latestByCell.get(cellKey);
      if (!prev || sub.id > prev.id) {
        latestByCell.set(cellKey, { id: sub.id, isTesting });
      }
    }
  }

  let minActiveTestingSubmissionId: number | null = null;
  if (!isFrozenView) {
    for (const [cellKey, info] of latestByCell.entries()) {
      if (info.isTesting) {
        testingCellKeys.add(cellKey);
        if (minActiveTestingSubmissionId === null || info.id < minActiveTestingSubmissionId) {
          minActiveTestingSubmissionId = info.id;
        }
      }
    }
  }

  return {
    isFrozenView,
    hasFreezeConfig,
    freezeStartSeconds,
    testingCellKeys,
    frozenPendingCellKeys,
    minActiveTestingSubmissionId,
  };
}
