import { useCallback, useEffect, useRef, useState } from 'react';
import {
  type ResolverModel,
  previewResolverReveal,
  shouldPauseAtTopN,
  stepResolverForward,
} from '@icpc/shared/cf/engine/resolverEngine.ts';
import type { ResolverSnapshot } from '@icpc/shared/cf/types/scoreboard.ts';

export type ResolverSpeed = 'slow' | 'medium' | 'fast';
export type ResolverVisualPhase = 'idle' | 'suspense' | 'reveal_hold' | 'climbing';

interface SpeedProfile {
  suspenseMs: number;
  revealHoldMs: number;
  climbBaseMs: number;
  climbPerRowMs: number;
  climbMaxMs: number;
  betweenStepMs: number;
}

const SPEED_CONFIG: Record<ResolverSpeed, SpeedProfile> = {
  slow: {
    suspenseMs: 650,
    revealHoldMs: 420,
    climbBaseMs: 560,
    climbPerRowMs: 36,
    climbMaxMs: 1050,
    betweenStepMs: 650,
  },
  medium: {
    suspenseMs: 420,
    revealHoldMs: 280,
    climbBaseMs: 440,
    climbPerRowMs: 28,
    climbMaxMs: 820,
    betweenStepMs: 420,
  },
  fast: {
    suspenseMs: 180,
    revealHoldMs: 110,
    climbBaseMs: 260,
    climbPerRowMs: 14,
    climbMaxMs: 420,
    betweenStepMs: 200,
  },
};

function prefersReducedMotionNow(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function computeClimbDuration(rowsClimbed: number, profile: SpeedProfile): number {
  if (rowsClimbed <= 0) return 0;
  return Math.min(profile.climbMaxMs, profile.climbBaseMs + rowsClimbed * profile.climbPerRowMs);
}

interface ResolverStackState {
  history: ResolverSnapshot[];
  cursor: number;
  lastMoveWasUndo: boolean;
}

interface ActiveStageState {
  phase: ResolverVisualPhase;
  /** Temporary in-place preview snapshot during 'reveal_hold' before climbing. */
  previewSnapshot: ResolverSnapshot | null;
  /** Pending sorted snapshot waiting to commit after 'reveal_hold'. */
  pendingFinalSnapshot: ResolverSnapshot | null;
  /** Party key currently gliding up the table during 'climbing'. */
  climbingPartyKey: string | null;
  /** Duration in ms of the GPU climb animation. */
  climbDurationMs: number;
}

const IDLE_STAGE: ActiveStageState = {
  phase: 'idle',
  previewSnapshot: null,
  pendingFinalSnapshot: null,
  climbingPartyKey: null,
  climbDurationMs: 0,
};

export interface UseResolverResult {
  snapshot: ResolverSnapshot;
  isPlaying: boolean;
  isSuspenseActive: boolean;
  climbingPartyKey: string | null;
  climbDurationMs: number;
  suppressFlash: boolean;
  speed: ResolverSpeed;
  pauseAtTopNEnabled: boolean;
  topN: number;
  pausedByTopNNotice: boolean;
  canUndo: boolean;
  stepForward: () => void;
  stepBackward: () => void;
  reset: () => void;
  togglePlay: () => void;
  setSpeed: (speed: ResolverSpeed) => void;
  setPauseAtTopNEnabled: (enabled: boolean) => void;
  setTopN: (n: number) => void;
}

/**
 * Choreographed ICPC Resolver controller:
 * 1) `suspense`: target '?' cell pulses warm amber
 * 2) `reveal_hold` (on rank jump): '?' flips green AC / new IOI score IN PLACE so audience reads it
 * 3) `climbing` (on rank jump): overtaken rows glide smoothly DOWN, climbing row glides smoothly UP
 * 4) `idle`: focus advances cleanly to next lowest '?' row and viewport scrolls to center it
 *
 * Fully interruptible on rapid Space / button taps, with atomic Undo & Top-N auto-pause latch.
 */
export function useResolver(model: ResolverModel, disabled = false): UseResolverResult {
  const initialStack: ResolverStackState = {
    history: [model.initialSnapshot],
    cursor: 0,
    lastMoveWasUndo: false,
  };

  const [stack, setStack] = useState<ResolverStackState>(() => initialStack);
  const [stage, setStage] = useState<ActiveStageState>(IDLE_STAGE);
  const [isPlaying, setIsPlaying] = useState(false);
  const [speed, setSpeed] = useState<ResolverSpeed>('medium');
  const [pauseAtTopNEnabled, setPauseAtTopNEnabledState] = useState(true);
  const [topN, setTopNState] = useState(10);
  const [pausedByTopNNotice, setPausedByTopNNotice] = useState(false);

  const stageTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stackRef = useRef<ResolverStackState>(initialStack);
  const stageRef = useRef<ActiveStageState>(IDLE_STAGE);
  const isPlayingRef = useRef(false);
  const speedRef = useRef<ResolverSpeed>(speed);
  const hasPausedAtTopNRef = useRef(false);

  speedRef.current = speed;

  const clearTimers = useCallback(() => {
    if (stageTimerRef.current !== null) {
      clearTimeout(stageTimerRef.current);
      stageTimerRef.current = null;
    }
    if (autoTimerRef.current !== null) {
      clearTimeout(autoTimerRef.current);
      autoTimerRef.current = null;
    }
  }, []);

  const setStageSync = useCallback((next: ActiveStageState) => {
    stageRef.current = next;
    setStage(next);
  }, []);

  // Reset cleanly when a new ResolverModel arrives
  useEffect(() => {
    clearTimers();
    const initial: ResolverStackState = {
      history: [model.initialSnapshot],
      cursor: 0,
      lastMoveWasUndo: false,
    };
    stackRef.current = initial;
    isPlayingRef.current = false;
    hasPausedAtTopNRef.current = false;
    setStageSync(IDLE_STAGE);
    setStack(initial);
    setIsPlaying(false);
    setPausedByTopNNotice(false);
  }, [model, clearTimers, setStageSync]);

  // Pause immediately if security shield engages
  useEffect(() => {
    if (!disabled) return;
    clearTimers();
    isPlayingRef.current = false;
    setStageSync(IDLE_STAGE);
    setIsPlaying(false);
  }, [disabled, clearTimers, setStageSync]);

  const pushSnapshot = useCallback((nextSnap: ResolverSnapshot) => {
    const { history, cursor } = stackRef.current;
    const nextHistory = [...history.slice(0, cursor + 1), nextSnap];
    const nextStack: ResolverStackState = {
      history: nextHistory,
      cursor: cursor + 1,
      lastMoveWasUndo: false,
    };
    stackRef.current = nextStack;
    setStack(nextStack);

    if (nextSnap.isDone) {
      isPlayingRef.current = false;
      setIsPlaying(false);
    }
  }, []);

  const startClimbPhase = useCallback(
    (finalSnap: ResolverSnapshot, partyKey: string, climbDurationMs: number) => {
      pushSnapshot(finalSnap);

      if (climbDurationMs <= 0 || prefersReducedMotionNow()) {
        setStageSync(IDLE_STAGE);
        return;
      }

      setStageSync({
        phase: 'climbing',
        previewSnapshot: null,
        pendingFinalSnapshot: null,
        climbingPartyKey: partyKey,
        climbDurationMs,
      });

      if (stageTimerRef.current !== null) clearTimeout(stageTimerRef.current);
      // Add 60ms delay + 80ms settle cushion so climbing row lands smoothly before focus moves on
      stageTimerRef.current = setTimeout(() => {
        stageTimerRef.current = null;
        setStageSync(IDLE_STAGE);
      }, climbDurationMs + 140);
    },
    [pushSnapshot, setStageSync],
  );

  const commitInstantReveal = useCallback(() => {
    if (stageTimerRef.current !== null) {
      clearTimeout(stageTimerRef.current);
      stageTimerRef.current = null;
    }

    // If we were holding an in-place preview, commit its final snapshot immediately
    if (stageRef.current.phase === 'reveal_hold' && stageRef.current.pendingFinalSnapshot) {
      const pending = stageRef.current.pendingFinalSnapshot;
      setStageSync(IDLE_STAGE);
      pushSnapshot(pending);
      return;
    }

    setStageSync(IDLE_STAGE);
    const { history, cursor } = stackRef.current;
    const currentSnap = history[cursor];
    if (!currentSnap || currentSnap.isDone) {
      isPlayingRef.current = false;
      setIsPlaying(false);
      return;
    }

    const nextSnap = stepResolverForward(model, currentSnap);
    if (nextSnap === currentSnap) {
      isPlayingRef.current = false;
      setIsPlaying(false);
      return;
    }
    pushSnapshot(nextSnap);
  }, [model, pushSnapshot, setStageSync]);

  const executeRevealStage = useCallback(() => {
    const { history, cursor } = stackRef.current;
    const currentSnap = history[cursor];
    if (!currentSnap || currentSnap.isDone) {
      setStageSync(IDLE_STAGE);
      isPlayingRef.current = false;
      setIsPlaying(false);
      return;
    }

    const transition = previewResolverReveal(model, currentSnap);
    if (!transition) {
      setStageSync(IDLE_STAGE);
      isPlayingRef.current = false;
      setIsPlaying(false);
      return;
    }

    const profile = SPEED_CONFIG[speedRef.current];
    const reduced = prefersReducedMotionNow();

    // No rank climb (WA / unchanged / already at top of band) -> commit immediately
    if (transition.rowsClimbed <= 0 || reduced) {
      setStageSync(IDLE_STAGE);
      pushSnapshot(transition.finalSnapshot);
      return;
    }

    // Rank climb! Beat 2: show AC/score flipped IN PLACE first, then Beat 3: smooth GPU climb!
    const climbDurationMs = computeClimbDuration(transition.rowsClimbed, profile);
    setStageSync({
      phase: 'reveal_hold',
      previewSnapshot: transition.previewSnapshot,
      pendingFinalSnapshot: transition.finalSnapshot,
      climbingPartyKey: null,
      climbDurationMs,
    });

    if (stageTimerRef.current !== null) clearTimeout(stageTimerRef.current);
    stageTimerRef.current = setTimeout(() => {
      stageTimerRef.current = null;
      startClimbPhase(transition.finalSnapshot, transition.partyKey, climbDurationMs);
    }, profile.revealHoldMs);
  }, [model, pushSnapshot, setStageSync, startClimbPhase]);

  const triggerStepWithChoreography = useCallback(
    (suspenseMs: number) => {
      const currentSnap = stackRef.current.history[stackRef.current.cursor];
      if (!currentSnap || currentSnap.isDone) return;

      const phase = stageRef.current.phase;
      // Interruptible rapid Space presses:
      if (phase === 'suspense' || phase === 'reveal_hold') {
        commitInstantReveal();
        return;
      }
      if (phase === 'climbing') {
        // Finish current climb immediately and move straight into next step!
        if (stageTimerRef.current !== null) {
          clearTimeout(stageTimerRef.current);
          stageTimerRef.current = null;
        }
        setStageSync(IDLE_STAGE);
      }

      setPausedByTopNNotice(false);
      const effectiveSuspenseMs = prefersReducedMotionNow() ? 0 : suspenseMs;
      if (effectiveSuspenseMs <= 0) {
        executeRevealStage();
        return;
      }

      if (stageTimerRef.current !== null) clearTimeout(stageTimerRef.current);
      setStageSync({
        ...IDLE_STAGE,
        phase: 'suspense',
      });
      stageTimerRef.current = setTimeout(() => {
        stageTimerRef.current = null;
        executeRevealStage();
      }, effectiveSuspenseMs);
    },
    [commitInstantReveal, executeRevealStage, setStageSync],
  );

  const stepForward = useCallback(() => {
    if (disabled) return;
    if (autoTimerRef.current !== null) {
      clearTimeout(autoTimerRef.current);
      autoTimerRef.current = null;
    }
    isPlayingRef.current = false;
    setIsPlaying(false);
    triggerStepWithChoreography(SPEED_CONFIG[speedRef.current].suspenseMs);
  }, [disabled, triggerStepWithChoreography]);

  const stepBackward = useCallback(() => {
    if (disabled) return;
    clearTimers();
    isPlayingRef.current = false;
    setIsPlaying(false);
    setPausedByTopNNotice(false);

    // If mid-reveal_hold, cancel back to pre-reveal cleanly without losing cursor
    if (stageRef.current.phase === 'reveal_hold' || stageRef.current.phase === 'suspense') {
      setStageSync(IDLE_STAGE);
      return;
    }

    setStageSync(IDLE_STAGE);
    const prev = stackRef.current;
    if (prev.cursor <= 0) return;
    const nextCursor = prev.cursor - 1;
    const targetSnap = prev.history[nextCursor];
    if (targetSnap && !shouldPauseAtTopN(targetSnap, pauseAtTopNEnabled, topN)) {
      hasPausedAtTopNRef.current = false;
    }
    const nextStack: ResolverStackState = {
      history: prev.history,
      cursor: nextCursor,
      lastMoveWasUndo: true,
    };
    stackRef.current = nextStack;
    setStack(nextStack);
  }, [disabled, clearTimers, pauseAtTopNEnabled, topN, setStageSync]);

  const reset = useCallback(() => {
    clearTimers();
    isPlayingRef.current = false;
    hasPausedAtTopNRef.current = false;
    setStageSync(IDLE_STAGE);
    const fresh: ResolverStackState = {
      history: [model.initialSnapshot],
      cursor: 0,
      lastMoveWasUndo: true,
    };
    stackRef.current = fresh;
    setStack(fresh);
    setIsPlaying(false);
    setPausedByTopNNotice(false);
  }, [clearTimers, model, setStageSync]);

  const togglePlay = useCallback(() => {
    if (disabled) return;
    const currentSnap = stackRef.current.history[stackRef.current.cursor];
    if (!currentSnap || currentSnap.isDone) return;

    if (isPlayingRef.current) {
      clearTimers();
      isPlayingRef.current = false;
      // If paused during reveal_hold, settle cleanly
      if (stageRef.current.phase === 'reveal_hold' && stageRef.current.pendingFinalSnapshot) {
        const pending = stageRef.current.pendingFinalSnapshot;
        setStageSync(IDLE_STAGE);
        pushSnapshot(pending);
      } else {
        setStageSync(IDLE_STAGE);
      }
      setIsPlaying(false);
      setPausedByTopNNotice(false);
    } else {
      if (shouldPauseAtTopN(currentSnap, pauseAtTopNEnabled, topN)) {
        hasPausedAtTopNRef.current = true;
      }
      isPlayingRef.current = true;
      setPausedByTopNNotice(false);
      setIsPlaying(true);
    }
  }, [disabled, clearTimers, pauseAtTopNEnabled, topN, pushSnapshot, setStageSync]);

  const setPauseAtTopNEnabled = useCallback((enabled: boolean) => {
    hasPausedAtTopNRef.current = false;
    setPauseAtTopNEnabledState(enabled);
  }, []);

  const setTopN = useCallback((n: number) => {
    const clamped = Math.max(1, Math.min(500, Math.floor(n) || 1));
    hasPausedAtTopNRef.current = false;
    setTopNState(clamped);
  }, []);

  const committedSnapshot = stack.history[stack.cursor] ?? model.initialSnapshot;
  const displayedSnapshot =
    stage.phase === 'reveal_hold' && stage.previewSnapshot
      ? stage.previewSnapshot
      : committedSnapshot;

  // Auto-play scheduler: waits strictly until stage.phase === 'idle' so climbs never get cut off
  useEffect(() => {
    if (!isPlaying || disabled) return;
    if (stage.phase !== 'idle') return;
    if (committedSnapshot.isDone) {
      isPlayingRef.current = false;
      setIsPlaying(false);
      return;
    }

    if (
      stack.cursor > 0 &&
      !hasPausedAtTopNRef.current &&
      shouldPauseAtTopN(committedSnapshot, pauseAtTopNEnabled, topN)
    ) {
      clearTimers();
      hasPausedAtTopNRef.current = true;
      isPlayingRef.current = false;
      setIsPlaying(false);
      setPausedByTopNNotice(true);
      return;
    }

    const profile = SPEED_CONFIG[speed];
    autoTimerRef.current = setTimeout(() => {
      autoTimerRef.current = null;
      triggerStepWithChoreography(profile.suspenseMs);
    }, stack.cursor === 0 ? 180 : profile.betweenStepMs);

    return () => {
      if (autoTimerRef.current !== null) {
        clearTimeout(autoTimerRef.current);
        autoTimerRef.current = null;
      }
    };
  }, [
    isPlaying,
    disabled,
    stage.phase,
    stack.cursor,
    committedSnapshot,
    speed,
    pauseAtTopNEnabled,
    topN,
    clearTimers,
    triggerStepWithChoreography,
  ]);

  // Accessible MC keyboard shortcuts
  useEffect(() => {
    if (disabled) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;

      const target = e.target;
      const isTextControl =
        target instanceof HTMLElement &&
        Boolean(target.closest('input, textarea, select, [contenteditable="true"]'));
      if (isTextControl) return;

      const isInteractiveControl =
        target instanceof HTMLElement &&
        Boolean(target.closest('button, a, summary, [role="button"], [role="switch"]'));

      if (e.key === ' ' || e.key === 'Enter') {
        if (isInteractiveControl) return;
        e.preventDefault();
        stepForward();
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        stepForward();
      } else if (e.key === 'ArrowLeft' || e.key === 'Backspace') {
        e.preventDefault();
        stepBackward();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [disabled, stepForward, stepBackward]);

  useEffect(() => () => clearTimers(), [clearTimers]);

  return {
    snapshot: displayedSnapshot,
    isPlaying,
    isSuspenseActive: stage.phase === 'suspense',
    climbingPartyKey: stage.climbingPartyKey,
    climbDurationMs: stage.climbDurationMs,
    suppressFlash: stack.lastMoveWasUndo,
    speed,
    pauseAtTopNEnabled,
    topN,
    pausedByTopNNotice,
    canUndo: stack.cursor > 0,
    stepForward,
    stepBackward,
    reset,
    togglePlay,
    setSpeed,
    setPauseAtTopNEnabled,
    setTopN,
  };
}
