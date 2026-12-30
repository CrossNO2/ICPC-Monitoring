import { useEffect, useState } from 'react';
import type { CfContest } from '@icpc/shared/cf/types/cfApi.ts';

export interface ContestClockState {
  elapsedSeconds: number;
  remainingSeconds: number;
  progressRatio: number;
  freezeRatio: number | null;
}

function nowMono(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

/**
 * Smooth 1-second contest clock anchored to Codeforces server `relativeTimeSeconds`
 * using a monotonic `performance.now()` timestamp captured the instant `fetchStandings` resolves.
 */
export function useContestClock(
  contest: CfContest | null,
  syncedAtMono: number | null,
): ContestClockState {
  const [tickMono, setTickMono] = useState(() => nowMono());

  const shouldTick =
    contest !== null &&
    (contest.phase === 'BEFORE' ||
      contest.phase === 'CODING' ||
      contest.phase === 'PENDING_SYSTEM_TEST' ||
      contest.phase === 'SYSTEM_TEST');

  useEffect(() => {
    if (!shouldTick) return;
    setTickMono(nowMono());
    const id = setInterval(() => {
      setTickMono(nowMono());
    }, 1000);
    return () => clearInterval(id);
  }, [shouldTick]);

  if (!contest) {
    return { elapsedSeconds: 0, remainingSeconds: 0, progressRatio: 0, freezeRatio: null };
  }

  const duration = Math.max(1, contest.durationSeconds);
  const deltaSinceSyncSec =
    syncedAtMono !== null ? Math.max(0, Math.floor((tickMono - syncedAtMono) / 1000)) : 0;

  let elapsedSeconds: number;
  if (contest.phase === 'FINISHED') {
    elapsedSeconds = duration;
  } else if (typeof contest.relativeTimeSeconds === 'number') {
    elapsedSeconds = contest.relativeTimeSeconds + deltaSinceSyncSec;
  } else if (typeof contest.startTimeSeconds === 'number') {
    elapsedSeconds = Math.floor(Date.now() / 1000) - contest.startTimeSeconds;
  } else {
    elapsedSeconds = 0;
  }

  const clampedElapsed = Math.max(0, Math.min(duration, elapsedSeconds));
  const remainingSeconds =
    contest.phase === 'BEFORE'
      ? Math.max(0, -elapsedSeconds)
      : Math.max(0, duration - clampedElapsed);

  const progressRatio =
    contest.phase === 'BEFORE' ? 0 : Math.min(1, Math.max(0, clampedElapsed / duration));

  const freezeRatio =
    typeof contest.freezeDurationSeconds === 'number' && contest.freezeDurationSeconds > 0
      ? Math.min(1, Math.max(0, (duration - contest.freezeDurationSeconds) / duration))
      : null;

  return {
    elapsedSeconds,
    remainingSeconds,
    progressRatio,
    freezeRatio,
  };
}
