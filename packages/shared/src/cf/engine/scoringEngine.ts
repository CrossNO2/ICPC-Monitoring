import type {
  CfContest,
  CfParty,
  CfProblem,
  CfProblemResult,
  CfRanklistRow,
  CfStandingsResult,
  CfSubmission,
  CfVerdict,
} from '../types/cfApi';
import type {
  BoardCell,
  BoardRow,
  ProblemFooterStat,
  ScoreboardSnapshot,
  SupportedContestType,
} from '../types/scoreboard';
import { getPartyDisplayName, getPartyKey, roundScore } from '../utils/format';
import { makeCellKey, type SanitizedLiveSignals } from './zeroLeakGuard';

const NON_PENALIZED_ICPC_VERDICTS = new Set<CfVerdict | undefined>([
  undefined,
  'OK',
  'COMPILATION_ERROR',
  'SKIPPED',
  'TESTING',
  'SUBMITTED',
  'FAILED',
  'CRASHED',
  'INPUT_PREPARATION_CRASHED',
]);

const SKIPPED_IOI_VERDICTS = new Set<CfVerdict | undefined>([
  undefined,
  'COMPILATION_ERROR',
  'SKIPPED',
  'TESTING',
  'SUBMITTED',
  'FAILED',
  'CRASHED',
  'INPUT_PREPARATION_CRASHED',
]);

export function isIcpcPenalizedVerdict(verdict?: CfVerdict): boolean {
  return !NON_PENALIZED_ICPC_VERDICTS.has(verdict);
}

export function isIoiProblemFullScore(
  points: number,
  problem: CfProblem,
  hasOkVerdict = false,
): boolean {
  if (points <= 0) return false;
  if (typeof problem.points === 'number' && problem.points > 0) {
    return points >= problem.points - 1e-6;
  }
  if (hasOkVerdict) return true;
  return points >= 100 - 1e-6;
}

export function createEmptyCell(problemIndex: string): BoardCell {
  return {
    problemIndex,
    status: 'EMPTY',
    points: 0,
    penalty: 0,
    rejectedAttemptCount: 0,
    bestSubmissionTimeSeconds: undefined,
    bestSubmissionId: undefined,
    isFirstToSolve: false,
    isFullScore: false,
    hasFrozenSubmission: false,
    isTesting: false,
  };
}

export function cloneBoardRow(row: BoardRow): BoardRow {
  const clonedCells: Record<string, BoardCell> = {};
  for (const [key, cell] of Object.entries(row.cells)) {
    clonedCells[key] = { ...cell };
  }
  return {
    ...row,
    cells: clonedCells,
  };
}

/**
 * Sort official rows by contest rules, assign standard competition ranks (1, 2, 2, 4...),
 * compute First-to-Solve across official contestants (tie-breaking by smallest submission ID when available),
 * and compute Footer Accepted/Tried stats.
 */
export function rankAndDecorateBoard(
  rows: BoardRow[],
  problems: readonly CfProblem[],
  contestType: SupportedContestType,
): { rows: BoardRow[]; footerStats: ProblemFooterStat[] } {
  const official = rows.filter((r) => r.isOfficial);
  const unofficial = rows.filter((r) => !r.isOfficial);

  const compareRows = (a: BoardRow, b: BoardRow): number => {
    const ptsDiff = roundScore(b.points) - roundScore(a.points);
    if (Math.abs(ptsDiff) > 1e-6) return ptsDiff > 0 ? 1 : -1;

    if (contestType === 'ICPC') {
      if (a.penalty !== b.penalty) return a.penalty - b.penalty;
    }

    const nameA = getPartyDisplayName(a.party).toLowerCase();
    const nameB = getPartyDisplayName(b.party).toLowerCase();
    if (nameA < nameB) return -1;
    if (nameA > nameB) return 1;
    return a.partyKey < b.partyKey ? -1 : a.partyKey > b.partyKey ? 1 : 0;
  };

  official.sort(compareRows);
  unofficial.sort(compareRows);

  for (let i = 0; i < official.length; i++) {
    if (i === 0) {
      official[i].rank = 1;
    } else {
      const prev = official[i - 1];
      const curr = official[i];
      const samePoints = Math.abs(roundScore(curr.points) - roundScore(prev.points)) <= 1e-6;
      const samePenalty = contestType === 'IOI' || curr.penalty === prev.penalty;
      official[i].rank = samePoints && samePenalty ? prev.rank : i + 1;
    }
  }

  for (const row of unofficial) {
    row.rank = null;
  }

  // First-to-Solve strictly among Official contestants (excluding frozen cells)
  const earliestByProblem = new Map<string, { time: number; subId?: number }>();
  for (const p of problems) {
    for (const row of official) {
      const cell = row.cells[p.index];
      if (!cell) continue;
      cell.isFirstToSolve = false;
      if (
        cell.isFullScore &&
        cell.status === 'SOLVED' &&
        typeof cell.bestSubmissionTimeSeconds === 'number'
      ) {
        const current = earliestByProblem.get(p.index);
        if (!current || cell.bestSubmissionTimeSeconds < current.time) {
          earliestByProblem.set(p.index, {
            time: cell.bestSubmissionTimeSeconds,
            subId: cell.bestSubmissionId,
          });
        } else if (
          cell.bestSubmissionTimeSeconds === current.time &&
          cell.bestSubmissionId !== undefined &&
          (current.subId === undefined || cell.bestSubmissionId < current.subId)
        ) {
          earliestByProblem.set(p.index, {
            time: cell.bestSubmissionTimeSeconds,
            subId: cell.bestSubmissionId,
          });
        }
      }
    }
  }

  for (const row of official) {
    for (const p of problems) {
      const cell = row.cells[p.index];
      if (!cell) continue;
      const earliest = earliestByProblem.get(p.index);
      if (
        earliest &&
        cell.isFullScore &&
        cell.status === 'SOLVED' &&
        cell.bestSubmissionTimeSeconds === earliest.time &&
        (earliest.subId === undefined || cell.bestSubmissionId === earliest.subId)
      ) {
        cell.isFirstToSolve = true;
      }
    }
  }

  for (const row of unofficial) {
    for (const p of problems) {
      const cell = row.cells[p.index];
      if (cell) cell.isFirstToSolve = false;
    }
  }

  const combined = [...official, ...unofficial];
  const footerStats: ProblemFooterStat[] = problems.map((p) => {
    let accepted = 0;
    let tried = 0;
    for (const row of combined) {
      const cell = row.cells[p.index];
      if (!cell || cell.status === 'EMPTY') continue;
      tried += 1;
      if (cell.isFullScore && cell.status === 'SOLVED') {
        accepted += 1;
      }
    }
    return { index: p.index, accepted, tried };
  });

  return { rows: combined, footerStats };
}

/**
 * Convert a single CfProblemResult from contest.standings into a normalized BoardCell.
 * NOTE (CF ICPC quirk): ProblemResult.penalty on CF is often absent, 0 (placeholder), or
 * rejection-only (20 * rejected without floor(time/60)). Compute the full standard ICPC
 * penalty and only prefer `pr.penalty` when it already includes solve time (>= expectedPenalty).
 */
export function convertCfProblemResultToCell(
  pr: CfProblemResult | undefined,
  problem: CfProblem,
  contestType: SupportedContestType,
): BoardCell {
  if (!pr) return createEmptyCell(problem.index);

  const rejected = pr.rejectedAttemptCount ?? 0;
  const pts = roundScore(pr.points ?? 0);

  if (contestType === 'ICPC') {
    const solved = pts > 0;
    if (solved) {
      const timeSec = pr.bestSubmissionTimeSeconds;
      const expectedPenalty =
        typeof timeSec === 'number' ? Math.floor(timeSec / 60) + 20 * rejected : 0;
      const calcPenalty =
        typeof pr.penalty === 'number' && pr.penalty >= expectedPenalty && pr.penalty > 0
          ? pr.penalty
          : expectedPenalty;
      return {
        problemIndex: problem.index,
        status: 'SOLVED',
        points: 1,
        penalty: calcPenalty,
        rejectedAttemptCount: rejected,
        bestSubmissionTimeSeconds: timeSec,
        bestSubmissionId: undefined,
        isFirstToSolve: false,
        isFullScore: true,
        hasFrozenSubmission: false,
        isTesting: false,
      };
    }

    if (rejected > 0) {
      return {
        problemIndex: problem.index,
        status: 'REJECTED',
        points: 0,
        penalty: 0,
        rejectedAttemptCount: rejected,
        bestSubmissionTimeSeconds: undefined,
        bestSubmissionId: undefined,
        isFirstToSolve: false,
        isFullScore: false,
        hasFrozenSubmission: false,
        isTesting: false,
      };
    }

    return createEmptyCell(problem.index);
  }

  // IOI contest
  const fullScore = isIoiProblemFullScore(pts, problem);
  if (pts > 0) {
    return {
      problemIndex: problem.index,
      status: fullScore ? 'SOLVED' : 'PARTIAL',
      points: pts,
      penalty: 0,
      rejectedAttemptCount: rejected,
      bestSubmissionTimeSeconds: pr.bestSubmissionTimeSeconds,
      bestSubmissionId: undefined,
      isFirstToSolve: false,
      isFullScore: fullScore,
      hasFrozenSubmission: false,
      isTesting: false,
    };
  }

  if (rejected > 0 || pr.bestSubmissionTimeSeconds !== undefined) {
    return {
      problemIndex: problem.index,
      status: 'PARTIAL',
      points: 0,
      penalty: 0,
      rejectedAttemptCount: rejected,
      bestSubmissionTimeSeconds: pr.bestSubmissionTimeSeconds,
      bestSubmissionId: undefined,
      isFirstToSolve: false,
      isFullScore: false,
      hasFrozenSubmission: false,
      isTesting: false,
    };
  }

  return createEmptyCell(problem.index);
}

/**
 * Build a live ScoreboardSnapshot from CfStandingsResult + SanitizedLiveSignals.
 * Always hides MANAGER rows. Filters Unofficial rows unless `showUnofficial === true`.
 * Includes Defense-in-Depth Zero-Leak sanitization: if `signals.isFrozenView` is true and any
 * cell somehow carries `bestSubmissionTimeSeconds >= freezeStartSeconds`, it is forcibly masked
 * back to FROZEN (`?`) and row totals are recalculated from pre-freeze cells only.
 */
export function buildLiveScoreboard(
  standings: CfStandingsResult,
  contestType: SupportedContestType,
  signals: SanitizedLiveSignals,
  showUnofficial: boolean,
): ScoreboardSnapshot {
  const { contest, problems } = standings;
  const rows: BoardRow[] = [];

  for (const cfRow of standings.rows) {
    const pType = cfRow.party.participantType;
    if (pType === 'MANAGER') continue;
    const isOfficial = pType === 'CONTESTANT';
    if (!isOfficial && !showUnofficial) continue;

    const partyKey = getPartyKey(cfRow.party);
    const cells: Record<string, BoardCell> = {};
    let hadDefenseSanitization = false;

    for (let i = 0; i < problems.length; i++) {
      const problem = problems[i];
      const pr = cfRow.problemResults[i];
      let cell = convertCfProblemResultToCell(pr, problem, contestType);
      const cellKey = makeCellKey(partyKey, problem.index);

      // Defense-in-Depth Zero-Leak check on standings cells
      if (
        signals.isFrozenView &&
        isOfficial &&
        signals.freezeStartSeconds !== null &&
        typeof cell.bestSubmissionTimeSeconds === 'number' &&
        cell.bestSubmissionTimeSeconds >= signals.freezeStartSeconds
      ) {
        hadDefenseSanitization = true;
        cell = {
          ...createEmptyCell(problem.index),
          status: 'FROZEN',
          hasFrozenSubmission: true,
        };
      }

      if (signals.isFrozenView && isOfficial && signals.frozenPendingCellKeys.has(cellKey)) {
        if (!cell.isFullScore) {
          cell.hasFrozenSubmission = true;
          cell.status = 'FROZEN';
          cell.isTesting = false;
        }
      } else if (!signals.isFrozenView && signals.testingCellKeys.has(cellKey)) {
        // Purple pulse for live Testing submission (never overwrite an already full-score cell)
        if (!cell.isFullScore) {
          cell.isTesting = true;
          cell.status = 'TESTING';
        }
      }

      cells[problem.index] = cell;
    }

    const row: BoardRow = {
      partyKey,
      party: cfRow.party,
      rank: isOfficial ? cfRow.rank : null,
      isOfficial,
      points: isOfficial ? roundScore(cfRow.points) : 0,
      penalty: contestType === 'ICPC' && isOfficial ? cfRow.penalty : 0,
      cells,
    };

    if (!isOfficial || hadDefenseSanitization) {
      recalculateRowTotals(row, problems, contestType);
      if (!isOfficial) {
        row.penalty = 0;
      }
    }

    rows.push(row);
  }

  const decorated = rankAndDecorateBoard(rows, problems, contestType);

  return {
    contest,
    contestType,
    problems,
    rows: decorated.rows,
    footerStats: decorated.footerStats,
    isFrozenView: signals.isFrozenView,
    freezeStartSeconds: signals.freezeStartSeconds,
    hasFreezeConfig: signals.hasFreezeConfig,
  };
}

/**
 * Reconstruct exact cell state for one (party, problem) from chronologically sorted official submissions.
 */
export function computeCellFromSubmissions(
  subs: readonly CfSubmission[],
  problem: CfProblem,
  contestType: SupportedContestType,
): BoardCell {
  if (subs.length === 0) return createEmptyCell(problem.index);

  if (contestType === 'ICPC') {
    let rejected = 0;
    for (const sub of subs) {
      if (sub.verdict === 'OK') {
        const timeSec = sub.relativeTimeSeconds;
        return {
          problemIndex: problem.index,
          status: 'SOLVED',
          points: 1,
          penalty: Math.floor(timeSec / 60) + 20 * rejected,
          rejectedAttemptCount: rejected,
          bestSubmissionTimeSeconds: timeSec,
          bestSubmissionId: sub.id,
          isFirstToSolve: false,
          isFullScore: true,
          hasFrozenSubmission: false,
          isTesting: false,
        };
      }
      if (isIcpcPenalizedVerdict(sub.verdict)) {
        rejected += 1;
      }
    }

    if (rejected > 0) {
      return {
        problemIndex: problem.index,
        status: 'REJECTED',
        points: 0,
        penalty: 0,
        rejectedAttemptCount: rejected,
        bestSubmissionTimeSeconds: undefined,
        bestSubmissionId: undefined,
        isFirstToSolve: false,
        isFullScore: false,
        hasFrozenSubmission: false,
        isTesting: false,
      };
    }

    return createEmptyCell(problem.index);
  }

  // IOI contest: take maximum points across valid submissions
  let maxPoints = -1;
  let bestTime: number | undefined;
  let bestSubId: number | undefined;
  let hasOk = false;
  let rejected = 0;

  for (const sub of subs) {
    if (SKIPPED_IOI_VERDICTS.has(sub.verdict)) {
      continue;
    }
    const pts = roundScore(
      typeof sub.points === 'number'
        ? sub.points
        : sub.verdict === 'OK'
          ? (problem.points ?? 100)
          : 0,
    );
    if (sub.verdict === 'OK') hasOk = true;
    if (pts === 0) rejected += 1;
    if (pts > maxPoints) {
      maxPoints = pts;
      bestTime = sub.relativeTimeSeconds;
      bestSubId = sub.id;
    }
  }

  if (maxPoints < 0) {
    return createEmptyCell(problem.index);
  }

  const fullScore = isIoiProblemFullScore(maxPoints, problem, hasOk);
  return {
    problemIndex: problem.index,
    status: fullScore ? 'SOLVED' : 'PARTIAL',
    points: maxPoints,
    penalty: 0,
    rejectedAttemptCount: rejected,
    bestSubmissionTimeSeconds: bestTime,
    bestSubmissionId: bestSubId,
    isFirstToSolve: false,
    isFullScore: fullScore,
    hasFrozenSubmission: false,
    isTesting: false,
  };
}

/**
 * Recompute row totals (points & penalty) strictly from its current cells map.
 */
export function recalculateRowTotals(
  row: BoardRow,
  problems: readonly CfProblem[],
  contestType: SupportedContestType,
): void {
  let totalPoints = 0;
  let totalPenalty = 0;

  for (const p of problems) {
    const cell = row.cells[p.index];
    if (!cell) continue;
    totalPoints = roundScore(totalPoints + cell.points);
    if (contestType === 'ICPC' && cell.isFullScore && cell.status === 'SOLVED') {
      totalPenalty += cell.penalty;
    }
  }

  row.points = totalPoints;
  row.penalty = contestType === 'ICPC' ? totalPenalty : 0;
}

export function indexAuthoritativeRows(
  standings: CfStandingsResult,
): Map<string, CfRanklistRow> {
  const map = new Map<string, CfRanklistRow>();
  for (const row of standings.rows) {
    if (row.party.participantType !== 'CONTESTANT') continue;
    map.set(getPartyKey(row.party), row);
  }
  return map;
}

export function collectOfficialParties(
  standings: CfStandingsResult,
  submissions: readonly CfSubmission[],
  contest: CfContest,
): Map<string, CfParty> {
  const parties = new Map<string, CfParty>();
  for (const row of standings.rows) {
    if (row.party.participantType !== 'CONTESTANT') continue;
    parties.set(getPartyKey(row.party), row.party);
  }
  for (const sub of submissions) {
    if (sub.author.participantType !== 'CONTESTANT') continue;
    if (sub.relativeTimeSeconds < 0 || sub.relativeTimeSeconds > contest.durationSeconds) continue;
    const key = getPartyKey(sub.author);
    if (!parties.has(key)) {
      parties.set(key, sub.author);
    }
  }
  return parties;
}
