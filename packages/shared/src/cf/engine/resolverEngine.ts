import type { CfContest, CfProblem, CfStandingsResult, CfSubmission } from '../types/cfApi';
import type {
  BoardCell,
  BoardRow,
  CellHighlightKind,
  ResolverSnapshot,
  SupportedContestType,
} from '../types/scoreboard';
import { getPartyKey, roundScore } from '../utils/format';
import {
  cloneBoardRow,
  collectOfficialParties,
  computeCellFromSubmissions,
  convertCfProblemResultToCell,
  createEmptyCell,
  indexAuthoritativeRows,
  rankAndDecorateBoard,
  recalculateRowTotals,
} from './scoringEngine';

export interface ResolverModel {
  contestId: number;
  contest: CfContest;
  contestType: SupportedContestType;
  problems: CfProblem[];
  freezeStartSeconds: number;
  /** Map[partyKey][problemIndex] = reconciled final cell state to reveal on single flip. */
  pendingFinalCells: Record<string, Record<string, BoardCell>>;
  /** Authoritative final (points, penalty) per party for row-level Polygon penalty reconciliation. */
  authoritativeRowTotals: Record<string, { points: number; penalty: number }>;
  initialSnapshot: ResolverSnapshot;
}

function locateNextTarget(
  rows: readonly BoardRow[],
  problems: readonly CfProblem[],
  alreadyFinalized: Set<string>,
): {
  activePartyKey: string | null;
  activeProblemIndex: string | null;
  finalizedParties: string[];
  isDone: boolean;
} {
  const finalized = new Set(alreadyFinalized);

  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (finalized.has(row.partyKey)) continue;

    let pendingProblem: string | null = null;
    for (const p of problems) {
      const cell = row.cells[p.index];
      if (cell && cell.status === 'FROZEN') {
        pendingProblem = p.index;
        break;
      }
    }

    if (pendingProblem !== null) {
      return {
        activePartyKey: row.partyKey,
        activeProblemIndex: pendingProblem,
        finalizedParties: Array.from(finalized),
        isDone: false,
      };
    }

    finalized.add(row.partyKey);
  }

  return {
    activePartyKey: null,
    activeProblemIndex: null,
    finalizedParties: Array.from(finalized),
    isDone: true,
  };
}

/**
 * M2 Fix: Reconcile an authoritative CF ProblemResult cell with submission-computed cell
 * without losing IOI `verdict === 'OK'` full-score detection when `problem.points` is absent.
 */
function mergeAuthoritativeCell(
  authCell: BoardCell,
  computed: BoardCell,
  contestType: SupportedContestType,
): BoardCell {
  if (contestType === 'IOI') {
    const isFull =
      authCell.isFullScore ||
      (computed.isFullScore && computed.points >= authCell.points - 1e-6);
    return {
      ...authCell,
      status: isFull ? 'SOLVED' : authCell.status,
      isFullScore: isFull,
      bestSubmissionId: computed.bestSubmissionId,
      isFirstToSolve: false,
      hasFrozenSubmission: false,
      isTesting: false,
    };
  }
  return {
    ...authCell,
    bestSubmissionId: computed.bestSubmissionId,
    isFirstToSolve: false,
    hasFrozenSubmission: false,
    isTesting: false,
  };
}

function applyRowTotalsWithReconciliation(
  row: BoardRow,
  problems: readonly CfProblem[],
  contestType: SupportedContestType,
  authoritativeRowTotals: Record<string, { points: number; penalty: number }>,
): void {
  recalculateRowTotals(row, problems, contestType);

  const hasRemainingFrozen = problems.some((p) => row.cells[p.index]?.status === 'FROZEN');
  if (!hasRemainingFrozen) {
    const authTotals = authoritativeRowTotals[row.partyKey];
    if (authTotals) {
      row.points = authTotals.points;
      row.penalty = contestType === 'ICPC' ? authTotals.penalty : 0;
    }
  }
}

export function createResolverModel(
  standings: CfStandingsResult,
  submissions: readonly CfSubmission[],
  contestType: SupportedContestType,
  freezeStartSeconds: number,
  standingsAreUnfrozenFinal = !standings.contest.frozen,
): ResolverModel {
  const { contest, problems } = standings;
  const authoritativeRows = indexAuthoritativeRows(standings);
  const parties = collectOfficialParties(standings, submissions, contest);

  const authoritativeRowTotals: Record<string, { points: number; penalty: number }> = {};
  if (standingsAreUnfrozenFinal) {
    for (const [partyKey, authRow] of authoritativeRows.entries()) {
      authoritativeRowTotals[partyKey] = {
        points: roundScore(authRow.points),
        penalty: contestType === 'ICPC' ? authRow.penalty : 0,
      };
    }
  }

  const officialSubs = submissions
    .filter(
      (s) =>
        s.author.participantType === 'CONTESTANT' &&
        s.relativeTimeSeconds >= 0 &&
        s.relativeTimeSeconds <= contest.durationSeconds,
    )
    .slice()
    .sort((a, b) =>
      a.relativeTimeSeconds !== b.relativeTimeSeconds
        ? a.relativeTimeSeconds - b.relativeTimeSeconds
        : a.id - b.id,
    );

  const preSubsByParty = new Map<string, Map<string, CfSubmission[]>>();
  const postSubsByParty = new Map<string, Map<string, CfSubmission[]>>();
  const allSubsByParty = new Map<string, Map<string, CfSubmission[]>>();

  const pushTo = (
    root: Map<string, Map<string, CfSubmission[]>>,
    pKey: string,
    pIdx: string,
    sub: CfSubmission,
  ) => {
    let byProb = root.get(pKey);
    if (!byProb) {
      byProb = new Map();
      root.set(pKey, byProb);
    }
    let list = byProb.get(pIdx);
    if (!list) {
      list = [];
      byProb.set(pIdx, list);
    }
    list.push(sub);
  };

  for (const sub of officialSubs) {
    const pKey = getPartyKey(sub.author);
    const pIdx = sub.problem.index;
    pushTo(allSubsByParty, pKey, pIdx, sub);
    if (sub.relativeTimeSeconds < freezeStartSeconds) {
      pushTo(preSubsByParty, pKey, pIdx, sub);
    } else {
      pushTo(postSubsByParty, pKey, pIdx, sub);
    }
  }

  const pendingFinalCells: Record<string, Record<string, BoardCell>> = {};
  const initialRows: BoardRow[] = [];
  let totalPendingCount = 0;

  for (const [partyKey, party] of parties.entries()) {
    const authRow = authoritativeRows.get(partyKey);
    const cells: Record<string, BoardCell> = {};

    for (let i = 0; i < problems.length; i++) {
      const problem = problems[i];
      const preList = preSubsByParty.get(partyKey)?.get(problem.index) ?? [];
      const postList = postSubsByParty.get(partyKey)?.get(problem.index) ?? [];
      const allList = allSubsByParty.get(partyKey)?.get(problem.index) ?? [];

      const authCell = authRow
        ? convertCfProblemResultToCell(authRow.problemResults[i], problem, contestType)
        : null;

      const computedPre = computeCellFromSubmissions(preList, problem, contestType);

      let preCell: BoardCell;
      if (standingsAreUnfrozenFinal && authCell && (postList.length === 0 || computedPre.isFullScore)) {
        preCell = mergeAuthoritativeCell(authCell, computedPre, contestType);
      } else {
        preCell = computedPre;
      }

      const needsFreezeReveal = postList.length > 0 && !preCell.isFullScore;

      if (needsFreezeReveal) {
        const computedFinal = computeCellFromSubmissions(allList, problem, contestType);
        const reconciledFinal: BoardCell =
          standingsAreUnfrozenFinal && authCell
            ? mergeAuthoritativeCell(authCell, computedFinal, contestType)
            : computedFinal;

        if (!pendingFinalCells[partyKey]) {
          pendingFinalCells[partyKey] = {};
        }
        pendingFinalCells[partyKey][problem.index] = reconciledFinal;
        totalPendingCount += 1;

        cells[problem.index] = {
          ...preCell,
          status: 'FROZEN',
          hasFrozenSubmission: true,
          isTesting: false,
        };
      } else {
        cells[problem.index] = preCell ?? createEmptyCell(problem.index);
      }
    }

    const row: BoardRow = {
      partyKey,
      party,
      rank: null,
      isOfficial: true,
      points: 0,
      penalty: 0,
      cells,
    };
    applyRowTotalsWithReconciliation(row, problems, contestType, authoritativeRowTotals);
    initialRows.push(row);
  }

  const decorated = rankAndDecorateBoard(initialRows, problems, contestType);
  const target = locateNextTarget(decorated.rows, problems, new Set());

  const initialSnapshot: ResolverSnapshot = {
    rows: decorated.rows,
    footerStats: decorated.footerStats,
    activePartyKey: target.activePartyKey,
    activeProblemIndex: target.activeProblemIndex,
    finalizedParties: target.finalizedParties,
    lastAction: null,
    isDone: target.isDone,
    revealedCount: 0,
    totalPendingCount,
  };

  return {
    contestId: contest.id,
    contest,
    contestType,
    problems,
    freezeStartSeconds,
    pendingFinalCells,
    authoritativeRowTotals,
    initialSnapshot,
  };
}

export function stepResolverForward(
  model: ResolverModel,
  current: ResolverSnapshot,
): ResolverSnapshot {
  if (current.isDone || !current.activePartyKey || !current.activeProblemIndex) {
    return current;
  }

  const targetPartyKey = current.activePartyKey;
  const targetProblemIndex = current.activeProblemIndex;

  const nextRows = current.rows.map(cloneBoardRow);
  const targetRow = nextRows.find((r) => r.partyKey === targetPartyKey);
  if (!targetRow) return current;

  const oldRank = targetRow.rank;
  const preCell = targetRow.cells[targetProblemIndex];
  const finalCell = model.pendingFinalCells[targetPartyKey]?.[targetProblemIndex];
  if (!preCell || !finalCell) return current;

  targetRow.cells[targetProblemIndex] = { ...finalCell };

  let outcome: CellHighlightKind;
  if (model.contestType === 'ICPC') {
    if (finalCell.isFullScore && finalCell.status === 'SOLVED') {
      outcome = 'AC';
    } else if (finalCell.rejectedAttemptCount > preCell.rejectedAttemptCount) {
      outcome = 'REJECTED';
    } else {
      outcome = 'UNCHANGED';
    }
  } else {
    if (finalCell.points > preCell.points + 1e-6) {
      outcome = finalCell.isFullScore ? 'AC' : 'POINTS';
    } else {
      outcome = 'UNCHANGED';
    }
  }

  applyRowTotalsWithReconciliation(
    targetRow,
    model.problems,
    model.contestType,
    model.authoritativeRowTotals,
  );
  const decorated = rankAndDecorateBoard(nextRows, model.problems, model.contestType);

  const updatedTargetRow = decorated.rows.find((r) => r.partyKey === targetPartyKey);
  const newRank = updatedTargetRow?.rank ?? oldRank;

  const finalizedSet = new Set(current.finalizedParties);
  const nextTarget = locateNextTarget(decorated.rows, model.problems, finalizedSet);

  return {
    rows: decorated.rows,
    footerStats: decorated.footerStats,
    activePartyKey: nextTarget.activePartyKey,
    activeProblemIndex: nextTarget.activeProblemIndex,
    finalizedParties: nextTarget.finalizedParties,
    lastAction: {
      partyKey: targetPartyKey,
      problemIndex: targetProblemIndex,
      outcome,
      oldRank,
      newRank,
    },
    isDone: nextTarget.isDone,
    revealedCount: current.revealedCount + 1,
    totalPendingCount: current.totalPendingCount,
  };
}

export interface ResolverRevealTransition {
  /** Snapshot with the cell flipped IN PLACE (same row order) before climbing. */
  previewSnapshot: ResolverSnapshot;
  /** Final sorted & re-ranked snapshot after climbing. */
  finalSnapshot: ResolverSnapshot;
  /** Party key of the revealed row. */
  partyKey: string;
  /** Number of table positions climbed upward (> 0 means rank jump occurred). */
  rowsClimbed: number;
}

/**
 * Compute BOTH the in-place reveal preview (same row order, cell flipped + totals updated)
 * AND the final sorted snapshot so the UI can choreograph:
 *   1) '?' cell flips to AC/points IN PLACE for a crisp beat
 *   2) Overtaken rows glide smoothly DOWN while the climbing row glides smoothly UP!
 */
export function previewResolverReveal(
  model: ResolverModel,
  current: ResolverSnapshot,
): ResolverRevealTransition | null {
  if (current.isDone || !current.activePartyKey || !current.activeProblemIndex) {
    return null;
  }

  const targetPartyKey = current.activePartyKey;
  const targetProblemIndex = current.activeProblemIndex;
  const oldIndex = current.rows.findIndex((r) => r.partyKey === targetPartyKey);
  if (oldIndex === -1) return null;

  const finalSnapshot = stepResolverForward(model, current);
  if (finalSnapshot === current) return null;

  const newIndex = finalSnapshot.rows.findIndex((r) => r.partyKey === targetPartyKey);
  const rowsClimbed = newIndex !== -1 ? Math.max(0, oldIndex - newIndex) : 0;

  if (rowsClimbed === 0) {
    return {
      previewSnapshot: finalSnapshot,
      finalSnapshot,
      partyKey: targetPartyKey,
      rowsClimbed: 0,
    };
  }

  // Build in-place preview keeping exact pre-climb row order while showing revealed cell & new totals
  const previewRows = current.rows.map(cloneBoardRow);
  const previewTarget = previewRows[oldIndex];
  const revealedRow = finalSnapshot.rows[newIndex];
  if (previewTarget && revealedRow) {
    previewTarget.cells[targetProblemIndex] = { ...revealedRow.cells[targetProblemIndex] };
    previewTarget.points = revealedRow.points;
    previewTarget.penalty = revealedRow.penalty;
  }

  const previewSnapshot: ResolverSnapshot = {
    ...current,
    rows: previewRows,
    footerStats: finalSnapshot.footerStats,
    activePartyKey: targetPartyKey,
    activeProblemIndex: null,
    lastAction: finalSnapshot.lastAction,
  };

  return {
    previewSnapshot,
    finalSnapshot,
    partyKey: targetPartyKey,
    rowsClimbed,
  };
}

export function shouldPauseAtTopN(
  snapshot: ResolverSnapshot,
  pauseAtTopNEnabled: boolean,
  topN: number,
): boolean {
  if (!pauseAtTopNEnabled || snapshot.isDone || !snapshot.activePartyKey || topN <= 0) {
    return false;
  }
  const activeIdx = snapshot.rows.findIndex((r) => r.partyKey === snapshot.activePartyKey);
  if (activeIdx === -1) return false;
  return activeIdx < topN;
}
