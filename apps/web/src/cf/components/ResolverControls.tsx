import { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Pause,
  Play,
  RotateCcw,
  StepBack,
  X,
} from 'lucide-react';
import type { ResolverSpeed, UseResolverResult } from '../hooks/useResolver';

interface ResolverControlsProps {
  resolver: UseResolverResult;
  onExit: () => void;
}

const SPEED_OPTIONS: readonly { id: ResolverSpeed; label: string }[] = [
  { id: 'slow', label: 'Chậm' },
  { id: 'medium', label: 'Vừa' },
  { id: 'fast', label: 'Nhanh' },
];

export function ResolverControls({ resolver, onExit }: ResolverControlsProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmExit, setConfirmExit] = useState(false);
  const [topNDraft, setTopNDraft] = useState(String(resolver.topN));
  const nextBtnRef = useRef<HTMLButtonElement>(null);

  const {
    snapshot,
    isPlaying,
    speed,
    pauseAtTopNEnabled,
    topN,
    pausedByTopNNotice,
    canUndo,
    stepForward,
    stepBackward,
    reset,
    togglePlay,
    setSpeed,
    setPauseAtTopNEnabled,
    setTopN,
  } = resolver;

  useEffect(() => {
    setTopNDraft(String(topN));
  }, [topN]);

  // B2 Fix: When Auto-Play pauses at Top N, move focus from "Tự chạy" to "Mở tiếp" so MC pressing Space steps 1 cell!
  useEffect(() => {
    if (pausedByTopNNotice && !snapshot.isDone && !collapsed) {
      nextBtnRef.current?.focus();
    }
  }, [pausedByTopNNotice, snapshot.isDone, collapsed]);

  useEffect(() => {
    if (!confirmReset) return;
    const id = setTimeout(() => setConfirmReset(false), 3000);
    return () => clearTimeout(id);
  }, [confirmReset]);

  useEffect(() => {
    if (!confirmExit) return;
    const id = setTimeout(() => setConfirmExit(false), 3000);
    return () => clearTimeout(id);
  }, [confirmExit]);

  const handleResetClick = () => {
    if (!canUndo) {
      reset();
      return;
    }
    if (!confirmReset) {
      setConfirmExit(false);
      setConfirmReset(true);
      return;
    }
    setConfirmReset(false);
    reset();
  };

  // H5 Fix: Guard accidental Exit click mid-reveal on stage
  const handleExitClick = () => {
    if (!canUndo || snapshot.isDone) {
      onExit();
      return;
    }
    if (!confirmExit) {
      setConfirmReset(false);
      setConfirmExit(true);
      return;
    }
    setConfirmExit(false);
    onExit();
  };

  if (collapsed) {
    return (
      <div className="select-guard fixed bottom-[max(1rem,env(safe-area-inset-bottom))] right-4 z-40">
        <button
          type="button"
          onClick={() => setCollapsed(false)}
          aria-label="Mở thanh điều khiển mở băng"
          style={{ boxShadow: 'var(--shadow-bar)' }}
          className="btn-press inline-flex items-center gap-2 rounded-full border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3.5 py-2 text-xs font-semibold text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)]"
        >
          <span className="font-mono-num text-[var(--brand)]">
            {snapshot.revealedCount}/{snapshot.totalPendingCount}
          </span>
          <span>Điều khiển Run</span>
          <ChevronUp className="h-3.5 w-3.5 text-[var(--text-secondary)]" aria-hidden="true" />
        </button>
      </div>
    );
  }

  return (
    <div
      role="region"
      aria-label="Điều khiển chế độ Run mở băng"
      className="select-guard fixed inset-x-0 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-40 mx-auto flex w-fit max-w-[calc(100vw-16px)] flex-col items-center gap-1.5 px-2"
    >
      {/* M5 Fix: permanently mounted aria-live region + clean mobile rounded-xl */}
      <div aria-live="polite" className="flex w-full justify-center">
        {pausedByTopNNotice && !snapshot.isDone && (
          <div className="rounded-xl border border-[var(--resolver-row-ring)]/40 bg-[var(--resolver-row-bg)] px-3 py-1 text-center text-xs font-medium text-[var(--resolver-row-text)] shadow-xs sm:rounded-full">
            Đã tới Top {topN} - Nhấn <kbd className="font-mono-num font-bold">Space</kbd> /{' '}
            <kbd className="font-mono-num font-bold">→</kbd> để MC chủ động mở từng ô (hoặc bấm Tự chạy để tiếp tục)
          </div>
        )}
      </div>

      <div
        style={{ boxShadow: 'var(--shadow-bar)' }}
        className="flex flex-wrap items-center justify-center gap-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-primary)]"
      >
        {/* Progress counter */}
        <div className="flex items-center gap-1.5 md:border-r md:border-[var(--border-subtle)] md:pr-2.5">
          {snapshot.isDone ? (
            <span className="inline-flex items-center gap-1 font-semibold text-[var(--status-live)]">
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Hoàn tất mở băng</span>
            </span>
          ) : (
            <span className="font-mono-num font-semibold text-[var(--text-secondary)]">
              {snapshot.revealedCount}/{snapshot.totalPendingCount} ô ?
            </span>
          )}
        </div>

        {/* Play / Pause */}
        <button
          type="button"
          disabled={snapshot.isDone}
          onClick={togglePlay}
          className="btn-press inline-flex items-center gap-1.5 rounded-lg bg-[var(--brand-solid)] px-2.5 py-1.5 font-semibold text-white hover:bg-[var(--brand-solid-hover)] disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)]"
        >
          {isPlaying ? (
            <>
              <Pause className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Tạm dừng</span>
            </>
          ) : (
            <>
              <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
              <span>Tự chạy</span>
            </>
          )}
        </button>

        {/* Manual Next (Space / Enter / ->) - auto-focused when Top-N pause fires */}
        <button
          ref={nextBtnRef}
          type="button"
          disabled={snapshot.isDone}
          onClick={stepForward}
          title="Mở ô tiếp theo (Space / Enter / →)"
          className="btn-press inline-flex items-center gap-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-2.5 py-1.5 font-semibold text-[var(--text-primary)] hover:border-[var(--brand)] disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)]"
        >
          <span>Mở tiếp</span>
          <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        {/* Undo (ArrowLeft / Backspace) */}
        <button
          type="button"
          disabled={!canUndo}
          onClick={stepBackward}
          aria-label="Lùi lại 1 bước (Phím mũi tên trái)"
          title="Lùi 1 bước (← / Backspace)"
          className="btn-press inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 font-medium text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)]"
        >
          <StepBack className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="hidden sm:inline">Lùi</span>
        </button>

        {/* Speed segmented group */}
        <div
          role="group"
          aria-label="Tốc độ tự chạy"
          className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-0.5"
        >
          {SPEED_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setSpeed(opt.id)}
              aria-pressed={speed === opt.id}
              className={`btn-press rounded-md px-2 py-1 text-[11px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)] ${
                speed === opt.id
                  ? 'bg-[var(--bg-surface)] font-semibold text-[var(--text-primary)] shadow-2xs'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {/* Auto-pause at Top N */}
        <div className="flex items-center gap-1.5 md:border-l md:border-[var(--border-subtle)] md:pl-2.5">
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-medium text-[var(--text-secondary)]">
            <input
              type="checkbox"
              name="pauseAtTopN"
              checked={pauseAtTopNEnabled}
              onChange={(e) => setPauseAtTopNEnabled(e.target.checked)}
              className="h-3.5 w-3.5 accent-[var(--brand-solid)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)]"
            />
            <span>Dừng Top</span>
          </label>
          <input
            type="text"
            name="resolverTopN"
            inputMode="numeric"
            autoComplete="off"
            aria-label="Số hạng Top N tự dừng"
            disabled={!pauseAtTopNEnabled}
            value={topNDraft}
            onChange={(e) => {
              const digits = e.target.value.replace(/\D/g, '').slice(0, 3);
              setTopNDraft(digits);
              if (digits.length > 0) {
                const parsed = Number.parseInt(digits, 10);
                if (parsed >= 1) setTopN(parsed);
              }
            }}
            onBlur={() => {
              const parsed = Number.parseInt(topNDraft, 10);
              const safe = Number.isFinite(parsed) && parsed >= 1 ? Math.min(500, parsed) : 1;
              setTopN(safe);
              setTopNDraft(String(safe));
            }}
            className="font-mono-num w-11 rounded border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-center text-[11px] font-semibold text-[var(--text-primary)] disabled:opacity-45 focus-visible:border-[var(--brand)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)]/25"
          />
        </div>

        {/* Reset (2-click confirm), Collapse & Exit (2-click confirm mid-reveal) */}
        <div className="flex items-center gap-1 md:border-l md:border-[var(--border-subtle)] md:pl-2">
          <button
            type="button"
            onClick={handleResetClick}
            aria-label={
              confirmReset
                ? 'Xác nhận chạy lại từ trạng thái đóng băng ban đầu'
                : 'Chạy lại từ trạng thái đóng băng ban đầu'
            }
            title={confirmReset ? 'Bấm lần nữa để chạy lại từ đầu' : 'Chạy lại từ đầu'}
            className={`btn-press inline-flex h-8 items-center justify-center gap-1 rounded-md text-[11px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)] ${
              confirmReset
                ? 'border border-[var(--status-error-border)] bg-[var(--status-error-bg)] px-2 text-[var(--status-error)]'
                : 'w-8 text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]'
            }`}
          >
            <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {confirmReset && <span>Chạy lại?</span>}
          </button>

          <button
            type="button"
            onClick={() => setCollapsed(true)}
            aria-label="Thu gọn thanh điều khiển"
            title="Thu gọn"
            className="btn-press inline-flex h-8 w-8 items-center justify-center rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)]"
          >
            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={handleExitClick}
            aria-label={
              confirmExit
                ? 'Xác nhận thoát chế độ Run về bảng xếp hạng chính'
                : 'Thoát chế độ Run về bảng xếp hạng chính'
            }
            title={confirmExit ? 'Bấm lần nữa để thoát chế độ Run' : 'Về BXH chính'}
            className={`btn-press inline-flex h-8 items-center gap-1 rounded-md border px-2 text-[11px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)] ${
              confirmExit
                ? 'border-[var(--status-error-border)] bg-[var(--status-error-bg)] text-[var(--status-error)]'
                : 'border-[var(--border-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]'
            }`}
          >
            <X className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className={confirmExit ? 'inline' : 'hidden sm:inline'}>
              {confirmExit ? 'Thoát?' : 'Thoát'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
