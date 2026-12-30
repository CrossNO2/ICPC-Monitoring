import { memo } from 'react';
import type { BoardCell, CellHighlightKind, SupportedContestType } from '@icpc/shared/cf/types/scoreboard.ts';
import { formatScore, formatSolveTime } from '@icpc/shared/cf/utils/format.ts';

interface ProblemCellProps {
  cell?: BoardCell;
  contestType: SupportedContestType;
  isOfficialRow: boolean;
  highlightKind?: CellHighlightKind;
  isResolverTarget?: boolean;
  isResolverSuspense?: boolean;
}

export const ProblemCell = memo(function ProblemCell({
  cell,
  contestType,
  isOfficialRow,
  highlightKind,
  isResolverTarget = false,
  isResolverSuspense = false,
}: ProblemCellProps) {
  if (!cell) {
    return (
      <td className="h-[46px] min-w-[68px] border-b border-l border-[var(--border-subtle)]" />
    );
  }

  const timeText = isOfficialRow ? formatSolveTime(cell.bestSubmissionTimeSeconds) : '';

  let bgStyle: string = 'transparent';
  let semanticBorderClass = '';
  let primaryColor: string = 'var(--text-primary)';
  let secondaryColor: string = 'var(--text-muted)';
  let primaryText = '';
  let secondaryText = '';
  let extraClass = '';
  let ariaDesc = '';

  if (cell.status === 'FROZEN') {
    bgStyle = isResolverSuspense ? 'var(--resolver-cell-suspense)' : 'var(--cell-frozen-bg)';
    semanticBorderClass = isResolverSuspense ? '' : 'border border-[var(--cell-frozen-border)]';
    primaryColor = isResolverSuspense ? 'var(--resolver-suspense-text)' : 'var(--cell-frozen-text)';
    secondaryColor = isResolverSuspense ? 'var(--resolver-suspense-text)' : 'var(--cell-frozen-sub)';

    if (contestType === 'ICPC') {
      primaryText = cell.rejectedAttemptCount > 0 ? `-${cell.rejectedAttemptCount} ?` : '?';
      ariaDesc = `Bài ${cell.problemIndex}: Đang đóng băng (${primaryText})`;
    } else {
      primaryText = cell.points > 0 ? `${formatScore(cell.points)} ?` : '?';
      ariaDesc = `Bài ${cell.problemIndex}: Đang đóng băng (${primaryText})`;
    }
  } else if (cell.status === 'TESTING') {
    bgStyle = 'var(--cell-testing-bg)';
    primaryColor = 'var(--cell-testing-text)';
    secondaryColor = 'var(--cell-testing-text)';
    extraClass = 'cell-testing-pulse';

    if (contestType === 'ICPC') {
      primaryText = cell.rejectedAttemptCount > 0 ? `-${cell.rejectedAttemptCount}` : '…';
      secondaryText = cell.rejectedAttemptCount > 0 ? '…' : '';
    } else {
      primaryText = cell.points > 0 ? formatScore(cell.points) : '…';
      secondaryText = cell.points > 0 ? '…' : '';
    }
    ariaDesc = `Bài ${cell.problemIndex}: Đang chấm (${primaryText})`;
  } else if (cell.status === 'SOLVED') {
    if (cell.isFirstToSolve) {
      bgStyle = 'var(--cell-fts-bg)';
      primaryColor = 'var(--cell-fts-text)';
      secondaryColor = 'var(--cell-fts-time)';
    } else {
      bgStyle = 'var(--cell-ac-bg)';
      primaryColor = 'var(--cell-ac-text)';
      secondaryColor = 'var(--cell-ac-time)';
    }

    if (contestType === 'ICPC') {
      primaryText = cell.rejectedAttemptCount > 0 ? `+${cell.rejectedAttemptCount}` : '+';
      secondaryText = timeText;
      ariaDesc = `Bài ${cell.problemIndex}: Accepted (${primaryText}${timeText ? `, ${timeText}` : ''})${cell.isFirstToSolve ? ' - Giải đầu tiên' : ''}`;
    } else {
      primaryText = formatScore(cell.points);
      secondaryText = timeText;
      ariaDesc = `Bài ${cell.problemIndex}: ${primaryText} điểm tối đa${timeText ? ` (${timeText})` : ''}${cell.isFirstToSolve ? ' - Giải đầu tiên' : ''}`;
    }
  } else if (cell.status === 'PARTIAL') {
    // H4 Fix: transparent bg so odd zebra, row hover, and active Resolver amber bg show through cleanly
    bgStyle = 'transparent';
    primaryColor = 'var(--cell-partial-text)';
    secondaryColor = 'var(--cell-partial-time)';
    primaryText = formatScore(cell.points);
    secondaryText = timeText;
    ariaDesc = `Bài ${cell.problemIndex}: ${primaryText} điểm${timeText ? ` (${timeText})` : ''}`;
  } else if (cell.status === 'REJECTED') {
    bgStyle = 'var(--cell-reject-bg)';
    primaryColor = 'var(--cell-reject-text)';
    primaryText = `-${cell.rejectedAttemptCount}`;
    ariaDesc = `Bài ${cell.problemIndex}: ${cell.rejectedAttemptCount} lần sai (${primaryText})`;
  }

  let flashClass = '';
  if (highlightKind === 'AC' || highlightKind === 'POINTS') {
    flashClass = 'cell-just-updated';
  } else if (highlightKind === 'REJECTED') {
    flashClass = 'cell-just-rejected';
  }

  // H5 Fix: use ::after class so target border never collides with row inset box-shadow
  const targetClass =
    isResolverTarget && isResolverSuspense
      ? 'cell-resolver-suspense'
      : isResolverTarget
        ? 'cell-resolver-target'
        : '';

  return (
    <td
      title={ariaDesc || undefined}
      aria-label={ariaDesc || undefined}
      style={{ backgroundColor: 'transparent' }}
      className={`font-mono-num relative z-0 h-[46px] min-w-[68px] border-b border-l border-[var(--border-subtle)] p-[2px] text-center align-middle transition-colors duration-200 ${extraClass} ${flashClass} ${targetClass}`}
    >
      {primaryText ? (
        <div
          style={{ backgroundColor: bgStyle }}
          className={`relative z-[1] flex h-full min-h-[41px] w-full flex-col items-center justify-center rounded-[3px] px-1.5 py-1 leading-tight transition-colors duration-200 ${semanticBorderClass}`}
        >
          <span
            style={{ color: primaryColor }}
            className="whitespace-nowrap text-[13px] font-bold tracking-tight"
          >
            {primaryText}
          </span>
          {secondaryText ? (
            <span
              style={{ color: secondaryColor }}
              className="mt-0.5 whitespace-nowrap text-[10px] font-medium leading-none"
            >
              {secondaryText}
            </span>
          ) : null}
        </div>
      ) : null}
    </td>
  );
});
