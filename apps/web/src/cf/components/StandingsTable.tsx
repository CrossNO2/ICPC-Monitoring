import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { makeCellKey } from '@icpc/shared/cf/engine/zeroLeakGuard.ts';
import type { CfProblem } from '@icpc/shared/cf/types/cfApi.ts';
import type {
  BoardRow,
  CellHighlightKind,
  ProblemFooterStat,
  SupportedContestType,
} from '@icpc/shared/cf/types/scoreboard.ts';
import {
  buildProblemUrl,
  buildProfileUrl,
  buildTeamUrl,
  formatScore,
  getPartyDisplayName,
} from '@icpc/shared/cf/utils/format.ts';
import { ProblemCell } from './ProblemCell';

interface StandingsTableProps {
  contestId: number;
  groupCode?: string;
  contestType: SupportedContestType;
  problems: CfProblem[];
  rows: BoardRow[];
  footerStats: ProblemFooterStat[];
  recentHighlights?: Map<string, CellHighlightKind>;
  /** Resolver-only visual focus & staged climb choreography state */
  activePartyKey?: string | null;
  activeProblemIndex?: string | null;
  isResolverSuspense?: boolean;
  climbingPartyKey?: string | null;
  climbDurationMs?: number;
  resolverFlash?: { partyKey: string; problemIndex: string; outcome: CellHighlightKind } | null;
}

const FLIP_ROW_THRESHOLD = 300;
const CLIMB_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';
const OVERTAKEN_SLIDE_MS = 340;
const CLIMBER_START_DELAY_MS = 60;

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e: MediaQueryListEvent) => setReduced(e.matches);
    mql.addEventListener?.('change', onChange);
    return () => mql.removeEventListener?.('change', onChange);
  }, []);

  return reduced;
}

/**
 * Scroll browser viewport smoothly to exact untransformed destination `destDocTop`
 * centered inside the clear visual band between HeaderBar and bottom ResolverControls,
 * AND scroll horizontally if the targeted '?' problem cell is outside the visible area.
 */
function scrollDestinationIntoClearView(
  destDocTop: number,
  rowHeight: number,
  rowEl: HTMLTableRowElement,
  scrollBox: HTMLDivElement | null,
  targetProblemIdx: number,
  isIcpc: boolean,
  instant: boolean,
): void {
  if (rowHeight <= 0) return;

  const headerEl = document.querySelector('header');
  const headerHeight = headerEl ? headerEl.getBoundingClientRect().height : 60;
  const bottomBarHeight = 112;
  const usableHeight = Math.max(160, window.innerHeight - headerHeight - bottomBarHeight);
  const desiredViewportTop = headerHeight + usableHeight * 0.5 - rowHeight * 0.5;

  const maxScrollY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
  const targetScrollY = Math.max(0, Math.min(maxScrollY, destDocTop - desiredViewportTop));

  if (Math.abs(targetScrollY - window.scrollY) >= 16 && typeof window.scrollTo === 'function') {
    window.scrollTo({
      top: targetScrollY,
      behavior: instant ? 'auto' : 'smooth',
    });
  }

  // Ensure the targeted '?' problem cell is visible horizontally on narrow/many-problem tables
  if (scrollBox && targetProblemIdx >= 0 && scrollBox.scrollWidth > scrollBox.clientWidth) {
    const fixedColCount = isIcpc ? 4 : 3;
    const cellEl = rowEl.cells[fixedColCount + targetProblemIdx];
    if (cellEl && typeof scrollBox.scrollTo === 'function') {
      const boxRect = scrollBox.getBoundingClientRect();
      const cellRect = cellEl.getBoundingClientRect();
      const stickyWhoEl = rowEl.cells[1];
      const stickyRightEdge = stickyWhoEl
        ? stickyWhoEl.getBoundingClientRect().right
        : boxRect.left + 200;

      if (cellRect.left < stickyRightEdge + 12) {
        const shiftLeft = cellRect.left - (stickyRightEdge + 24);
        scrollBox.scrollTo({
          left: Math.max(0, scrollBox.scrollLeft + shiftLeft),
          behavior: instant ? 'auto' : 'smooth',
        });
      } else if (cellRect.right > boxRect.right - 12) {
        const shiftRight = cellRect.right - (boxRect.right - 24);
        scrollBox.scrollTo({
          left: scrollBox.scrollLeft + shiftRight,
          behavior: instant ? 'auto' : 'smooth',
        });
      }
    }
  }
}

export function StandingsTable({
  contestId,
  groupCode,
  contestType,
  problems,
  rows,
  footerStats,
  recentHighlights,
  activePartyKey = null,
  activeProblemIndex = null,
  isResolverSuspense = false,
  climbingPartyKey = null,
  climbDurationMs = 0,
  resolverFlash = null,
}: StandingsTableProps) {
  const prefersReducedMotion = usePrefersReducedMotion();
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const rowElementsRef = useRef<Map<string, HTMLTableRowElement>>(new Map());
  const prevDocTopsRef = useRef<Map<string, number>>(new Map());
  const rowHeightsRef = useRef<Map<string, number>>(new Map());
  const prevContestIdRef = useRef<number>(contestId);
  const activeAnimationsRef = useRef<Map<string, Animation>>(new Map());

  const isIcpc = contestType === 'ICPC';

  // Cancel any in-flight WAAPI animations cleanly on unmount
  useEffect(() => {
    const anims = activeAnimationsRef.current;
    return () => {
      for (const anim of anims.values()) {
        anim.cancel();
      }
      anims.clear();
    };
  }, []);

  /**
   * GPU-Composited WAAPI FLIP Animation:
   * - Runs strictly on rows whose document-space Y position actually changed.
   * - Overtaken rows (`deltaY < 0`) pop/glide smoothly DOWN first (`340ms`),
   *   while the climbing row (`deltaY > 0`) holds at its pre-climb slot for 60ms (`fill: 'backwards'`)
   *   and then glides smoothly UP (`440-820ms`) elevated above them!
   */
  useLayoutEffect(() => {
    const rowMap = rowElementsRef.current;

    if (prevContestIdRef.current !== contestId) {
      prevDocTopsRef.current.clear();
      rowHeightsRef.current.clear();
      prevContestIdRef.current = contestId;
    }

    // 1) Cancel any in-flight WAAPI animations so measurements read true untransformed DOM geometry
    for (const anim of activeAnimationsRef.current.values()) {
      anim.cancel();
    }
    activeAnimationsRef.current.clear();

    // 2) Batched DOM read pass in document-space coordinates (immune to scroll & transform!)
    const scrollY = window.scrollY;
    const nextDocTops = new Map<string, number>();
    const nextHeights = new Map<string, number>();
    for (const row of rows) {
      const el = rowMap.get(row.partyKey);
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      nextDocTops.set(row.partyKey, rect.top + scrollY);
      nextHeights.set(row.partyKey, rect.height);
    }

    const canAnimate =
      !prefersReducedMotion &&
      prevDocTopsRef.current.size > 0 &&
      rows.length <= FLIP_ROW_THRESHOLD;

    // 3) Batched GPU WAAPI write pass strictly on moved rows
    if (canAnimate) {
      const isResolverClimb = Boolean(climbingPartyKey);

      for (const row of rows) {
        const prevTop = prevDocTopsRef.current.get(row.partyKey);
        const nextTop = nextDocTops.get(row.partyKey);
        if (prevTop === undefined || nextTop === undefined) continue;

        const deltaY = prevTop - nextTop;
        if (Math.abs(deltaY) < 1) continue;

        const el = rowMap.get(row.partyKey);
        if (!el || typeof el.animate !== 'function') continue;

        const isClimber = isResolverClimb && row.partyKey === climbingPartyKey;

        const duration = isClimber
          ? Math.max(360, climbDurationMs || 560)
          : isResolverClimb
            ? OVERTAKEN_SLIDE_MS
            : 280;
        const delay = isClimber ? CLIMBER_START_DELAY_MS : 0;

        const anim = el.animate(
          [{ transform: `translateY(${deltaY}px)` }, { transform: 'translateY(0px)' }],
          {
            duration,
            delay,
            easing: CLIMB_EASING,
            fill: delay > 0 ? 'backwards' : 'none',
          },
        );
        activeAnimationsRef.current.set(row.partyKey, anim);
        anim.onfinish = () => {
          if (activeAnimationsRef.current.get(row.partyKey) === anim) {
            activeAnimationsRef.current.delete(row.partyKey);
          }
        };
      }
    }

    prevDocTopsRef.current = nextDocTops;
    rowHeightsRef.current = nextHeights;
  }, [contestId, rows, climbingPartyKey, climbDurationMs, prefersReducedMotion]);

  // Reliable viewport Auto-Scroll using untransformed destination document-Y!
  const focusPartyKey = climbingPartyKey ?? activePartyKey;
  const focusProblemIdx =
    !climbingPartyKey && activeProblemIndex
      ? problems.findIndex((p) => p.index === activeProblemIndex)
      : -1;

  useEffect(() => {
    if (!focusPartyKey) return;

    const rafId = requestAnimationFrame(() => {
      const rowEl = rowElementsRef.current.get(focusPartyKey);
      if (!rowEl) return;

      const fallbackRect = rowEl.getBoundingClientRect();
      const destDocTop =
        prevDocTopsRef.current.get(focusPartyKey) ?? fallbackRect.top + window.scrollY;
      const rowHeight =
        rowHeightsRef.current.get(focusPartyKey) ?? (fallbackRect.height || rowEl.offsetHeight || 47);

      scrollDestinationIntoClearView(
        destDocTop,
        rowHeight,
        rowEl,
        scrollContainerRef.current,
        focusProblemIdx,
        isIcpc,
        prefersReducedMotion,
      );
    });

    return () => cancelAnimationFrame(rafId);
  }, [focusPartyKey, focusProblemIdx, isIcpc, prefersReducedMotion]);

  if (rows.length === 0) {
    return (
      <div className="px-3 sm:px-5">
        <div className="mx-auto my-10 max-w-lg rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-10 text-center">
          <p className="text-sm font-semibold text-[var(--text-primary)]">
            Chưa có thí sinh nào trên bảng xếp hạng
          </p>
          <p className="mt-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
            Bảng xếp hạng sẽ tự động cập nhật ngay khi contest bắt đầu hoặc có thí sinh nộp bài.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="select-guard mx-auto w-full max-w-[1680px] px-2 py-3 sm:px-5 sm:py-4">
      <div
        ref={scrollContainerRef}
        className="table-scroll-area overflow-x-auto rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)]"
      >
        <table className="w-full border-separate border-spacing-0 text-left text-sm">
          <thead>
            <tr className="bg-[var(--bg-subtle)] text-xs font-semibold text-[var(--text-secondary)]">
              <th
                scope="col"
                className="sticky left-0 z-20 w-[50px] min-w-[50px] max-w-[50px] border-b border-[var(--border-strong)] bg-[var(--bg-subtle)] px-1 py-2.5 text-center"
              >
                #
              </th>
              <th
                scope="col"
                className="sticky-edge sticky left-[50px] z-20 w-[92px] min-w-[92px] max-w-[92px] border-b border-l border-r border-[var(--border-strong)] bg-[var(--bg-subtle)] px-2 py-2.5 sm:w-[160px] sm:min-w-[160px] sm:max-w-[160px] sm:px-2.5 lg:w-[220px] lg:min-w-[220px] lg:max-w-[220px] xl:w-[250px] xl:min-w-[250px] xl:max-w-[250px]"
              >
                <span translate="no">Who</span>
              </th>
              <th
                scope="col"
                title={isIcpc ? 'Số bài giải được' : 'Tổng điểm'}
                className="w-[62px] min-w-[62px] border-b border-[var(--border-strong)] bg-[var(--bg-subtle)] px-2 py-2.5 text-center"
              >
                =
              </th>
              {isIcpc && (
                <th
                  scope="col"
                  translate="no"
                  className="w-[74px] min-w-[74px] border-b border-l border-[var(--border-strong)] bg-[var(--bg-subtle)] px-2 py-2.5 text-center"
                >
                  Penalty
                </th>
              )}
              {problems.map((problem) => (
                <th
                  key={problem.index}
                  scope="col"
                  className="min-w-[68px] border-b border-l border-[var(--border-strong)] bg-[var(--bg-subtle)] px-1.5 py-2 text-center"
                >
                  <a
                    href={buildProblemUrl(contestId, problem.index, groupCode)}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={`${problem.index} - ${problem.name}`}
                    className="link-cf inline-flex flex-col items-center rounded leading-tight text-[var(--brand)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--brand)]"
                  >
                    <span translate="no" className="font-mono-num text-[13px] font-bold">
                      {problem.index}
                    </span>
                    {!isIcpc && typeof problem.points === 'number' && problem.points > 0 ? (
                      <span className="font-mono-num mt-0.5 text-[10px] font-medium text-[var(--text-muted)]">
                        {formatScore(problem.points)}
                      </span>
                    ) : null}
                  </a>
                </th>
              ))}
            </tr>
          </thead>

          <tbody className="[&>tr:last-child>td]:border-b-0">
            {rows.map((row, index) => {
              const isClimbingRow = climbingPartyKey !== null && row.partyKey === climbingPartyKey;
              const isActiveResolverRow =
                !climbingPartyKey && activePartyKey !== null && row.partyKey === activePartyKey;

              const rowToneClass = isClimbingRow
                ? 'row-climbing'
                : isActiveResolverRow
                  ? 'row-resolver-active'
                  : index % 2 === 1
                    ? 'row-odd'
                    : 'row-even';

              const fullDisplayName = getPartyDisplayName(row.party);
              const isTeam = Boolean(row.party.teamName);
              const memberHandles = row.party.members.map((m) => m.handle);

              return (
                <tr
                  key={row.partyKey}
                  ref={(el) => {
                    if (el) {
                      rowElementsRef.current.set(row.partyKey, el);
                    } else {
                      rowElementsRef.current.delete(row.partyKey);
                    }
                  }}
                  data-active-resolver-row={
                    isClimbingRow || isActiveResolverRow ? 'true' : undefined
                  }
                  className={`row-hoverable ${rowToneClass}`}
                >
                  {/* Rank */}
                  <td className="sticky-col font-mono-num sticky left-0 z-10 w-[50px] min-w-[50px] max-w-[50px] border-b border-[var(--border-subtle)] px-1 py-2 text-center text-[13px] font-semibold text-[var(--text-secondary)]">
                    {row.rank !== null ? row.rank : ''}
                  </td>

                  {/* Who */}
                  <td
                    title={fullDisplayName}
                    className="sticky-col sticky-edge sticky left-[50px] z-10 w-[92px] min-w-[92px] max-w-[92px] border-b border-l border-r border-r-[var(--border-strong)] border-b-[var(--border-subtle)] border-l-[var(--border-subtle)] px-2 py-1.5 sm:w-[160px] sm:min-w-[160px] sm:max-w-[160px] sm:px-2.5 lg:w-[220px] lg:min-w-[220px] lg:max-w-[220px] xl:w-[250px] xl:min-w-[250px] xl:max-w-[250px]"
                  >
                    <div className="flex max-w-[76px] flex-col leading-normal sm:max-w-[140px] lg:max-w-[200px] xl:max-w-[230px]">
                      <div className="flex min-w-0 items-baseline gap-1">
                        {!row.isOfficial && (
                          <span
                            aria-label="Không chính thức"
                            className="font-mono-num shrink-0 text-xs font-bold text-[var(--text-muted)]"
                          >
                            *
                          </span>
                        )}

                        {isTeam ? (
                          row.party.teamId ? (
                            <a
                              href={buildTeamUrl(row.party.teamId)}
                              target="_blank"
                              rel="noopener noreferrer"
                              translate="no"
                              className="link-cf min-w-0 truncate rounded-xs text-[13px] font-semibold text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--brand)]"
                            >
                              {row.party.teamName}
                            </a>
                          ) : (
                            <span
                              translate="no"
                              className="min-w-0 truncate text-[13px] font-semibold text-[var(--text-primary)]"
                            >
                              {row.party.teamName}
                            </span>
                          )
                        ) : memberHandles[0] ? (
                          <a
                            href={buildProfileUrl(memberHandles[0])}
                            target="_blank"
                            rel="noopener noreferrer"
                            translate="no"
                            className="link-cf min-w-0 truncate rounded-xs text-[13px] font-semibold text-[var(--brand)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--brand)]"
                          >
                            {memberHandles[0]}
                          </a>
                        ) : (
                          <span className="min-w-0 truncate text-[13px] text-[var(--text-muted)]">
                            Unknown
                          </span>
                        )}
                      </div>

                      {isTeam && memberHandles.length > 0 && (
                        <div
                          translate="no"
                          className="min-w-0 truncate text-[11px] leading-normal text-[var(--text-secondary)]"
                        >
                          {memberHandles.map((handle, mIdx) => (
                            <span key={`${handle}-${mIdx}`}>
                              {mIdx > 0 ? ', ' : ''}
                              <a
                                href={buildProfileUrl(handle)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="link-cf rounded-xs hover:text-[var(--brand)] focus-visible:outline-1 focus-visible:outline-offset-1 focus-visible:outline-[var(--brand)]"
                              >
                                {handle}
                              </a>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </td>

                  {/* Total (=) */}
                  <td className="font-mono-num whitespace-nowrap border-b border-[var(--border-subtle)] px-2 py-2 text-center text-[13px] font-bold text-[var(--text-primary)]">
                    {formatScore(row.points)}
                  </td>

                  {/* Penalty (ICPC ONLY) */}
                  {isIcpc && (
                    <td className="font-mono-num whitespace-nowrap border-b border-l border-[var(--border-subtle)] px-2 py-2 text-center text-[13px] font-medium text-[var(--text-secondary)]">
                      {row.isOfficial ? row.penalty : ''}
                    </td>
                  )}

                  {/* Problem Cells A..Z */}
                  {problems.map((problem) => {
                    const cell = row.cells[problem.index];
                    const cellKey = makeCellKey(row.partyKey, problem.index);

                    const highlightKind =
                      resolverFlash &&
                      resolverFlash.partyKey === row.partyKey &&
                      resolverFlash.problemIndex === problem.index
                        ? resolverFlash.outcome
                        : recentHighlights?.get(cellKey);

                    const isResolverTarget =
                      isActiveResolverRow && activeProblemIndex === problem.index;

                    return (
                      <ProblemCell
                        key={problem.index}
                        cell={cell}
                        contestType={contestType}
                        isOfficialRow={row.isOfficial}
                        highlightKind={highlightKind}
                        isResolverTarget={isResolverTarget}
                        isResolverSuspense={isResolverTarget && isResolverSuspense}
                      />
                    );
                  })}
                </tr>
              );
            })}
          </tbody>

          {/* Footer Summary Row: Accepted / Tried */}
          <tfoot>
            <tr className="bg-[var(--bg-subtle)] text-[11px]">
              <td
                colSpan={2}
                className="sticky-edge sticky left-0 z-10 border-t border-r border-[var(--border-strong)] bg-[var(--bg-subtle)] px-3 py-2 text-right font-semibold text-[var(--text-secondary)]"
              >
                <div translate="no">Accepted</div>
                <div translate="no" className="mt-0.5 font-normal text-[var(--text-muted)]">
                  Tried
                </div>
              </td>
              <td
                colSpan={isIcpc ? 2 : 1}
                aria-hidden="true"
                className="border-t border-[var(--border-strong)] bg-[var(--bg-subtle)]"
              />
              {footerStats.map((stat) => (
                <td
                  key={stat.index}
                  className="font-mono-num border-t border-l border-[var(--border-strong)] bg-[var(--bg-subtle)] px-1.5 py-2 text-center leading-tight"
                >
                  <div className="font-semibold text-[var(--status-live)]">{stat.accepted}</div>
                  <div className="mt-0.5 text-[var(--text-muted)]">{stat.tried}</div>
                </td>
              ))}
            </tr>
          </tfoot>
        </table>
      </div>

      {/* Minimalist Status Legend (rendered only when rows.length > 0) */}
      <div
        role="region"
        aria-label="Chú thích trạng thái"
        className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 px-1 text-[11px] text-[var(--text-secondary)]"
      >
        <div className="inline-flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="h-3.5 w-3.5 shrink-0 rounded-[3px] border border-[var(--cell-fts-border)] bg-[var(--cell-fts-bg)]"
          />
          <span>First Solve</span>
        </div>
        <div className="inline-flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="h-3.5 w-3.5 shrink-0 rounded-[3px] border border-[var(--cell-ac-border)] bg-[var(--cell-ac-bg)]"
          />
          <span>AC (Đạt)</span>
        </div>
        {isIcpc ? (
          <div className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="h-3.5 w-3.5 shrink-0 rounded-[3px] border border-[var(--cell-reject-border)] bg-[var(--cell-reject-bg)]"
            />
            <span>Chưa đạt (-k)</span>
          </div>
        ) : (
          <div className="inline-flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="h-3.5 w-3.5 shrink-0 rounded-[3px] border border-[var(--cell-partial-legend-border)] bg-[var(--bg-surface)]"
            />
            <span>Điểm thành phần</span>
          </div>
        )}
        <div className="inline-flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="h-3.5 w-3.5 shrink-0 rounded-[3px] border border-[var(--cell-testing-ring)] bg-[var(--cell-testing-bg)]"
          />
          <span>Đang chấm</span>
        </div>
        <div className="inline-flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="h-3.5 w-3.5 shrink-0 rounded-[3px] border border-[var(--cell-frozen-border)] bg-[var(--cell-frozen-bg)]"
          />
          <span>Đóng băng (?)</span>
        </div>
      </div>
    </div>
  );
}
