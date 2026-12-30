import { useState } from 'react';
import { Loader2, Play, Settings, Snowflake, WifiOff } from 'lucide-react';
import { canLaunchResolver } from '@icpc/shared/cf/engine/zeroLeakGuard.ts';
import { useContestClock } from '../hooks/useContestClock';
import type { CfContest } from '@icpc/shared/cf/types/cfApi.ts';
import type {
  AppSettings,
  ConnectionHealth,
  ContestRole,
  SupportedContestType,
} from '@icpc/shared/cf/types/scoreboard.ts';
import { formatClock } from '@icpc/shared/cf/utils/format.ts';
import { SettingsPopover } from './SettingsPopover';

interface HeaderBarProps {
  contest: CfContest;
  contestType: SupportedContestType;
  role: ContestRole;
  isFrozenView: boolean;
  inResolverMode: boolean;
  resolverLoading: boolean;
  resolverLoadProgress: number;
  health: ConnectionHealth;
  lastError: string | null;
  lastSyncedMono: number | null;
  lastSyncedWallMs: number | null;
  settings: AppSettings;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onRefreshNow: () => void;
  onChangeContest: () => void;
  onLaunchResolver: () => void;
}

export function HeaderBar({
  contest,
  contestType,
  role,
  isFrozenView,
  inResolverMode,
  resolverLoading,
  resolverLoadProgress,
  health,
  lastError,
  lastSyncedMono,
  lastSyncedWallMs,
  settings,
  onUpdateSettings,
  onRefreshNow,
  onChangeContest,
  onLaunchResolver,
}: HeaderBarProps) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [logoError, setLogoError] = useState(false);
  const clock = useContestClock(contest, lastSyncedMono);
  const resolverGate = canLaunchResolver(contest, role);

  const waitingForBtcUnfreeze =
    !inResolverMode &&
    contest.phase === 'FINISHED' &&
    contest.frozen &&
    role === 'VIEWER' &&
    Boolean(contest.freezeDurationSeconds && contest.freezeDurationSeconds > 0);

  let statusLabel: string;
  let statusToneClass: string;

  if (inResolverMode) {
    statusLabel = 'ĐANG MỞ BĂNG';
    statusToneClass =
      'border-[var(--resolver-row-ring)]/40 bg-[var(--resolver-row-bg)] text-[var(--resolver-row-text)]';
  } else if (contest.phase === 'BEFORE') {
    statusLabel = 'SẮP DIỄN RA';
    statusToneClass = 'border-[var(--border-strong)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]';
  } else if (contest.phase === 'FINISHED' && isFrozenView) {
    statusLabel = 'KẾT THÚC · ĐÓNG BĂNG';
    statusToneClass =
      'border-[var(--cell-frozen-border)] bg-[var(--cell-frozen-bg)] text-[var(--cell-frozen-text)]';
  } else if (contest.phase === 'FINISHED') {
    statusLabel = 'KẾT THÚC';
    statusToneClass = 'border-[var(--border-strong)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]';
  } else if (isFrozenView) {
    statusLabel = 'ĐANG ĐÓNG BĂNG';
    statusToneClass =
      'border-[var(--cell-frozen-border)] bg-[var(--cell-frozen-bg)] text-[var(--cell-frozen-text)]';
  } else if (contest.phase === 'PENDING_SYSTEM_TEST' || contest.phase === 'SYSTEM_TEST') {
    statusLabel = 'CHẤM HỆ THỐNG';
    statusToneClass =
      'border-[var(--cell-testing-ring)]/40 bg-[var(--cell-testing-bg)] text-[var(--cell-testing-text)]';
  } else {
    statusLabel = 'ĐANG THI';
    statusToneClass =
      'border-[var(--status-live)]/30 bg-[var(--status-live-bg)] text-[var(--status-live)]';
  }

  const clockAriaLabel =
    contest.phase === 'FINISHED'
      ? 'Tổng thời lượng contest'
      : contest.phase === 'BEFORE'
        ? 'Thời gian tới lúc bắt đầu'
        : 'Thời gian còn lại';

  return (
    <header className="select-guard sticky top-0 z-30 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]">
      {/* H2 Fix: wrap cleanly under md (768px) so 320px phones & 200% zoom 1280px keep title + gear visible */}
      <div className="mx-auto flex max-w-[1680px] flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-3 py-2 md:flex-nowrap sm:px-5 sm:py-2.5">
        {/* Left: Bare ITIS Logo + Contest Name */}
        <div className="flex min-w-0 flex-1 items-center gap-2 sm:gap-2.5">
          {!logoError && (
            <img
              src="/logo-itis.png"
              alt="Logo ITIS"
              title="Liên chi đoàn Khoa Công nghệ Thông tin 1 - Học viện Công nghệ Bưu chính Viễn thông"
              width={28}
              height={28}
              onError={() => setLogoError(true)}
              className="h-7 w-7 shrink-0 object-contain"
            />
          )}

          <div className="flex min-w-0 items-center gap-2">
            <h1
              title={contest.name}
              className="min-w-0 truncate text-sm font-bold tracking-[-0.015em] text-[var(--text-primary)] sm:text-base"
            >
              {contest.name}
            </h1>
            <span
              translate="no"
              className="hidden shrink-0 rounded border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[11px] font-semibold text-[var(--text-secondary)] sm:inline-block"
            >
              {contestType}
            </span>
          </div>
        </div>

        {/* Right: Status, Clock, Resolver trigger, Settings (wraps gracefully on 320px) */}
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5 sm:flex-nowrap sm:gap-2.5">
          {/* Connection status */}
          <div aria-live="polite" className="flex items-center">
            {health === 'retrying' ? (
              <span
                title={lastError ?? 'Mất kết nối - đang thử lại…'}
                className="inline-flex items-center gap-1 rounded-md border border-[var(--status-warn)]/30 bg-[var(--resolver-row-bg)] px-2 py-1 text-[11px] font-medium text-[var(--resolver-row-text)]"
              >
                <WifiOff className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span className="sr-only md:not-sr-only">Đang thử lại…</span>
              </span>
            ) : health === 'live' && !inResolverMode ? (
              <span
                role="img"
                title="Đang tự động cập nhật realtime"
                aria-label="Đang kết nối realtime"
                className="inline-block h-2 w-2 rounded-full bg-[var(--status-live)]"
              />
            ) : null}
          </div>

          {/* Phase Badge */}
          <span
            className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-2 py-0.5 text-[11px] font-semibold tracking-wide ${statusToneClass}`}
          >
            {isFrozenView && !inResolverMode && (
              <Snowflake className="h-3 w-3 shrink-0" aria-hidden="true" />
            )}
            <span>{statusLabel}</span>
          </span>

          {/* Clock */}
          <div className="font-mono-num whitespace-nowrap text-xs font-semibold text-[var(--text-primary)] sm:text-sm">
            <span className="sr-only">{clockAriaLabel}: </span>
            {contest.phase === 'FINISHED'
              ? formatClock(contest.durationSeconds)
              : contest.phase === 'BEFORE'
                ? `-${formatClock(clock.remainingSeconds)}`
                : formatClock(clock.remainingSeconds)}
          </div>

          {/* Contextual Run (Resolver) Button */}
          {!inResolverMode && resolverGate.allowed && (
            <button
              type="button"
              disabled={resolverLoading}
              onClick={onLaunchResolver}
              className="btn-press inline-flex items-center gap-1.5 whitespace-nowrap rounded-md bg-[var(--brand-solid)] px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-[var(--brand-solid-hover)] disabled:cursor-not-allowed disabled:opacity-75 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)] focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--bg-surface)]"
            >
              {resolverLoading ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden="true" />
                  <span>
                    {resolverLoadProgress > 0 ? (
                      <>
                        <span className="hidden sm:inline">Đang tải </span>(
                        <span className="font-mono-num">{resolverLoadProgress}</span>)…
                      </>
                    ) : (
                      'Đang tải…'
                    )}
                  </span>
                </>
              ) : (
                <>
                  <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                  <span>
                    Run<span className="hidden lg:inline"> (Mở băng)</span>
                  </span>
                </>
              )}
            </button>
          )}

          {waitingForBtcUnfreeze && (
            <span className="hidden whitespace-nowrap text-xs text-[var(--text-muted)] md:inline">
              Đang chờ BTC mở băng
            </span>
          )}

          {/* Compact Settings Gear + Origin-aware Popover */}
          <div className="relative">
            <button
              type="button"
              data-settings-trigger="true"
              aria-label="Cài đặt bảng xếp hạng"
              aria-expanded={settingsOpen}
              aria-haspopup="dialog"
              onClick={() => setSettingsOpen((o) => !o)}
              className="btn-press inline-flex h-8 w-8 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)]"
            >
              <Settings className="h-4 w-4" aria-hidden="true" />
            </button>

            <SettingsPopover
              open={settingsOpen}
              role={role}
              contestType={contestType}
              contestId={contest.id}
              inResolverMode={inResolverMode}
              health={health}
              lastSyncedWallMs={lastSyncedWallMs}
              settings={settings}
              onClose={() => setSettingsOpen(false)}
              onUpdateSettings={onUpdateSettings}
              onRefreshNow={onRefreshNow}
              onChangeContest={onChangeContest}
            />
          </div>
        </div>
      </div>

      {/* Narrow-screen waiting notice for Viewer when contest finished but still frozen */}
      {waitingForBtcUnfreeze && (
        <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 py-1 text-center text-[11px] text-[var(--text-secondary)] md:hidden">
          Đang chờ BTC mở băng bảng xếp hạng…
        </div>
      )}

      {/* Slim 3px Contest Progress Bar with high-contrast amber Freeze Notch & soft freeze zone */}
      <div
        aria-hidden="true"
        className="relative h-[3px] w-full overflow-hidden bg-[var(--border-subtle)]"
      >
        {clock.freezeRatio !== null && (
          <div
            className="absolute top-0 h-full bg-[var(--cell-frozen-border)]/35"
            style={{ left: `${clock.freezeRatio * 100}%`, right: 0 }}
          />
        )}
        <div
          className="relative h-full origin-left bg-[var(--brand-solid)] transition-transform duration-200 ease-[var(--ease-out)] motion-reduce:transition-none"
          style={{ transform: `scaleX(${clock.progressRatio})` }}
        />
        {clock.freezeRatio !== null && (
          <div
            title="Mốc đóng băng"
            className="absolute top-0 h-full w-[3px] -translate-x-1/2 bg-[var(--resolver-row-ring)]"
            style={{ left: `${Math.min(99.5, Math.max(0.5, clock.freezeRatio * 100))}%` }}
          />
        )}
      </div>
    </header>
  );
}
