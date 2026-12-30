import type { CfContest, CfParty, CfProblem } from './cfApi';

export type ContestRole = 'MANAGER' | 'VIEWER';
export type SupportedContestType = 'ICPC' | 'IOI';

export type CellVisualStatus =
  | 'EMPTY'
  | 'SOLVED'
  | 'PARTIAL'
  | 'REJECTED'
  | 'TESTING'
  | 'FROZEN';

export type CellHighlightKind = 'AC' | 'POINTS' | 'REJECTED' | 'UNCHANGED';

export interface BoardCell {
  problemIndex: string;
  status: CellVisualStatus;
  /** ICPC: 1 if AC else 0. IOI: highest achieved float score (rounded 4dp). */
  points: number;
  /** ICPC problem penalty in minutes (only when solved); 0 for IOI. */
  penalty: number;
  /** Number of penalized rejected attempts before AC (or current count if unsolved). */
  rejectedAttemptCount: number;
  /** Best/AC submission relative time in seconds. */
  bestSubmissionTimeSeconds?: number;
  /** Earliest submission ID achieving bestSubmissionTimeSeconds (when built from submissions). */
  bestSubmissionId?: number;
  isFirstToSolve: boolean;
  isFullScore: boolean;
  hasFrozenSubmission: boolean;
  /** True only when live (not frozen) and latest attempt is TESTING/SUBMITTED. */
  isTesting: boolean;
}

export interface BoardRow {
  partyKey: string;
  party: CfParty;
  rank: number | null;
  isOfficial: boolean;
  /** ICPC: solved count. IOI: sum of problem points. */
  points: number;
  /** ICPC: total penalty minutes. IOI: 0. */
  penalty: number;
  cells: Record<string, BoardCell>;
}

export interface ProblemFooterStat {
  index: string;
  accepted: number;
  tried: number;
}

export interface ScoreboardSnapshot {
  contest: CfContest;
  contestType: SupportedContestType;
  problems: CfProblem[];
  rows: BoardRow[];
  footerStats: ProblemFooterStat[];
  isFrozenView: boolean;
  freezeStartSeconds: number | null;
  hasFreezeConfig: boolean;
}

export interface ResolverLastAction {
  partyKey: string;
  problemIndex: string;
  outcome: CellHighlightKind;
  oldRank: number | null;
  newRank: number | null;
}

export interface ResolverSnapshot {
  rows: BoardRow[];
  footerStats: ProblemFooterStat[];
  activePartyKey: string | null;
  activeProblemIndex: string | null;
  finalizedParties: string[];
  lastAction: ResolverLastAction | null;
  isDone: boolean;
  revealedCount: number;
  totalPendingCount: number;
}

export interface CfCredentials {
  apiKey: string;
  apiSecret: string;
}

export interface ContestRef {
  contestId: number;
  groupCode?: string;
}

export interface RecentContest extends ContestRef {
  name: string;
  type: SupportedContestType;
  lastOpenedAt: number;
}

export type ThemeMode = 'light' | 'dark';

export interface AppSettings {
  showUnofficial: boolean;
  theme: ThemeMode;
}

export type ConnectionHealth = 'idle' | 'connecting' | 'live' | 'retrying' | 'stopped';
