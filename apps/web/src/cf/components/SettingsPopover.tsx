import { useEffect, useId, useRef, type FocusEvent } from 'react';
import { LogOut, Moon, RefreshCw, ShieldCheck, Sun, User } from 'lucide-react';
import type {
  AppSettings,
  ConnectionHealth,
  ContestRole,
  SupportedContestType,
} from '@icpc/shared/cf/types/scoreboard.ts';

interface SettingsPopoverProps {
  open: boolean;
  role: ContestRole;
  contestType: SupportedContestType;
  contestId: number;
  inResolverMode: boolean;
  health: ConnectionHealth;
  lastSyncedWallMs: number | null;
  settings: AppSettings;
  onClose: () => void;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onRefreshNow: () => void;
  onChangeContest: () => void;
}

function formatSyncTime(wallMs: number | null): string {
  if (!wallMs) return '';
  try {
    return new Intl.DateTimeFormat('vi-VN', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).format(new Date(wallMs));
  } catch {
    return '';
  }
}

function focusTriggerButton(): void {
  const trigger = document.querySelector<HTMLElement>('[data-settings-trigger="true"]');
  trigger?.focus();
}

export function SettingsPopover({
  open,
  role,
  contestType,
  contestId,
  inResolverMode,
  health,
  lastSyncedWallMs,
  settings,
  onClose,
  onUpdateSettings,
  onRefreshNow,
  onChangeContest,
}: SettingsPopoverProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const unofficialId = useId();
  const darkId = useId();

  useEffect(() => {
    if (!open) return;

    panelRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
        focusTriggerButton();
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (panelRef.current && target && !panelRef.current.contains(target)) {
        const trigger = (target as HTMLElement | null)?.closest?.('[data-settings-trigger="true"]');
        if (!trigger) onClose();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  // H3 Fix: Close popover automatically when Tab focus moves out of dialog
  const handleBlur = (e: FocusEvent<HTMLDivElement>) => {
    const nextTarget = e.relatedTarget as HTMLElement | null;
    if (!nextTarget) return;
    if (panelRef.current?.contains(nextTarget)) return;
    if (nextTarget.closest('[data-settings-trigger="true"]')) return;
    onClose();
  };

  const syncTimeLabel = formatSyncTime(lastSyncedWallMs);
  const healthLabel = inResolverMode
    ? 'Đang ở chế độ Run'
    : health === 'retrying'
      ? 'Mất kết nối - đang thử lại…'
      : health === 'stopped'
        ? 'Đã đồng bộ kết quả cuối'
        : 'Đang tự động cập nhật';

  return (
    <div
      ref={panelRef}
      tabIndex={-1}
      role="dialog"
      aria-label="Cài đặt hiển thị bảng xếp hạng"
      onBlur={handleBlur}
      className="popover-surface absolute right-0 top-full z-50 mt-2 max-h-[calc(100dvh-72px)] w-72 max-w-[calc(100vw-24px)] overflow-y-auto overscroll-contain rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-sm text-[var(--text-primary)] focus:outline-none"
    >
      {/* Session identity & live connection summary */}
      <div className="mb-3 space-y-1.5 border-b border-[var(--border-subtle)] pb-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-secondary)]">
            {role === 'MANAGER' ? (
              <ShieldCheck className="h-3.5 w-3.5 text-[var(--brand)]" aria-hidden="true" />
            ) : (
              <User className="h-3.5 w-3.5 text-[var(--text-muted)]" aria-hidden="true" />
            )}
            <span>
              Quyền:{' '}
              <span translate="no" className="font-semibold text-[var(--text-primary)]">
                {role === 'MANAGER' ? 'Manager' : 'Viewer'}
              </span>
            </span>
          </div>
          <span translate="no" className="font-mono-num text-xs text-[var(--text-muted)]">
            {contestType} · #{contestId}
          </span>
        </div>

        <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
          <span>{healthLabel}</span>
          {syncTimeLabel && <span className="font-mono-num">{syncTimeLabel}</span>}
        </div>
      </div>

      {/* H1 + H3 Fix: Semantic <label htmlFor> + WCAG-compliant OFF track + symmetric thumb travel */}
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <label
            htmlFor={unofficialId}
            className={`text-xs font-medium ${
              inResolverMode
                ? 'cursor-not-allowed text-[var(--text-muted)] opacity-60'
                : 'cursor-pointer text-[var(--text-primary)]'
            }`}
          >
            Hiện Unofficial / Practice (*)
          </label>
          <button
            id={unofficialId}
            type="button"
            role="switch"
            aria-checked={settings.showUnofficial}
            disabled={inResolverMode}
            onClick={() => onUpdateSettings({ showUnofficial: !settings.showUnofficial })}
            className={`btn-press relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)] disabled:cursor-not-allowed disabled:opacity-45 ${
              settings.showUnofficial
                ? 'border-[var(--brand-solid)] bg-[var(--brand-solid)]'
                : 'border-transparent bg-[var(--switch-track-off)]'
            }`}
          >
            <span
              aria-hidden="true"
              className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow-xs transition-transform duration-150 ease-[var(--ease-out)] motion-reduce:transition-none ${
                settings.showUnofficial ? 'translate-x-[18px]' : 'translate-x-[2px]'
              }`}
            />
          </button>
        </div>

        <div className="flex items-center justify-between gap-3">
          <label
            htmlFor={darkId}
            className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-[var(--text-primary)]"
          >
            {settings.theme === 'dark' ? (
              <Moon className="h-3.5 w-3.5 text-[var(--text-secondary)]" aria-hidden="true" />
            ) : (
              <Sun className="h-3.5 w-3.5 text-[var(--text-secondary)]" aria-hidden="true" />
            )}
            <span>Giao diện tối (Dark)</span>
          </label>
          <button
            id={darkId}
            type="button"
            role="switch"
            aria-checked={settings.theme === 'dark'}
            onClick={() =>
              onUpdateSettings({ theme: settings.theme === 'dark' ? 'light' : 'dark' })
            }
            className={`btn-press relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)] ${
              settings.theme === 'dark'
                ? 'border-[var(--brand-solid)] bg-[var(--brand-solid)]'
                : 'border-transparent bg-[var(--switch-track-off)]'
            }`}
          >
            <span
              aria-hidden="true"
              className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow-xs transition-transform duration-150 ease-[var(--ease-out)] motion-reduce:transition-none ${
                settings.theme === 'dark' ? 'translate-x-[18px]' : 'translate-x-[2px]'
              }`}
            />
          </button>
        </div>
      </div>

      {/* Actions */}
      <div className="mt-4 flex flex-col gap-1.5 border-t border-[var(--border-subtle)] pt-3">
        {!inResolverMode && (
          <button
            type="button"
            onClick={() => {
              onRefreshNow();
              onClose();
              focusTriggerButton();
            }}
            className="btn-press inline-flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)]"
          >
            <RefreshCw className="h-3.5 w-3.5 text-[var(--text-secondary)]" aria-hidden="true" />
            <span>Làm mới ngay</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => {
            onClose();
            onChangeContest();
          }}
          className="btn-press inline-flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-subtle)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand)]"
        >
          <LogOut className="h-3.5 w-3.5 text-[var(--text-secondary)]" aria-hidden="true" />
          <span>Đổi Contest / API Key</span>
        </button>
      </div>
    </div>
  );
}
