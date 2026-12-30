import type { CellHighlightKind, ScoreboardSnapshot } from '../types/scoreboard';
import { makeCellKey } from './zeroLeakGuard';

/**
 * Compare previous and next ScoreboardSnapshot to identify cells that JUST scored
 * (new AC in ICPC or score increase in IOI) so the UI triggers a crisp flash highlight.
 * Never flashes cells during frozen views, unfreeze transitions, or on initial load.
 */
export function detectNewlyScoredCells(
  prev: ScoreboardSnapshot | null,
  next: ScoreboardSnapshot,
): Map<string, CellHighlightKind> {
  const highlights = new Map<string, CellHighlightKind>();
  if (!prev || prev.contest.id !== next.contest.id) {
    return highlights;
  }

  // Prevent unfreeze flash storms or accidental flashes while frozen
  if (prev.isFrozenView || next.isFrozenView) {
    return highlights;
  }

  const prevRowMap = new Map(prev.rows.map((r) => [r.partyKey, r]));

  for (const nextRow of next.rows) {
    const prevRow = prevRowMap.get(nextRow.partyKey);
    if (!prevRow) continue;

    for (const problem of next.problems) {
      const nextCell = nextRow.cells[problem.index];
      const prevCell = prevRow.cells[problem.index];
      if (!nextCell || !prevCell) continue;

      if (
        prevCell.status === 'FROZEN' ||
        nextCell.status === 'FROZEN' ||
        nextCell.status === 'TESTING'
      ) {
        continue;
      }

      if (next.contestType === 'ICPC') {
        if (!prevCell.isFullScore && nextCell.isFullScore && nextCell.status === 'SOLVED') {
          highlights.set(makeCellKey(nextRow.partyKey, problem.index), 'AC');
        }
      } else {
        if (nextCell.points > prevCell.points + 1e-6) {
          highlights.set(
            makeCellKey(nextRow.partyKey, problem.index),
            nextCell.isFullScore ? 'AC' : 'POINTS',
          );
        }
      }
    }
  }

  return highlights;
}
