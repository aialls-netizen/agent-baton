export const PACKAGE_VERSION = '0.1.0';

export const AGENT_TARGETS = [
  'claude',
  'codex',
  'antigravity',
  'cursor',
  'windsurf',
  'generic',
] as const;

export type AgentTarget = (typeof AGENT_TARGETS)[number];

export const JOURNAL_KINDS = ['fact', 'decision', 'dead_end', 'todo'] as const;

export type JournalKind = (typeof JOURNAL_KINDS)[number];

export interface JournalEntry {
  id: string;
  timestamp: string;
  kind: JournalKind;
  message: string;
  agent?: string;
}

export interface DirtyFileEntry {
  path: string;
  status: string;
  staged: boolean;
  additions: number;
  deletions: number;
}

export interface CommitEntry {
  sha: string;
  subject: string;
  timestamp?: string;
}

export interface GitSnapshot {
  isGitRepo: boolean;
  branch: string;
  headSha: string;
  headFullSha?: string;
  headSubject: string;
  dirtyFiles: DirtyFileEntry[];
  recentCommits: CommitEntry[];
  diffSummary: string;
  compactDiff: string;
}

export interface CapsuleMetrics {
  tokenBudget: number;
  rawInputTokens: number;
  capsuleTokens: number;
  compressionPercent: number;
  secretsRedacted: number;
  redactedCategories: string[];
  filesTouched: number;
  deadEndsPreserved: number;
}

export interface BatonCapsule {
  schemaVersion: '1.0';
  id: string;
  parentId: string | null;
  hopNumber: number;
  createdAt: string;
  fromAgent: AgentTarget;
  toAgent: AgentTarget;
  handoffReason?: string;
  goal: string;
  nextStep: string;
  verifyCommand: string | null;
  facts: string[];
  decisions: string[];
  deadEnds: string[];
  todos: string[];
  projectInvariants: string[];
  transcriptHighlights: string[];
  git: GitSnapshot;
  metrics: CapsuleMetrics;
  checksum: string;
}

export interface DriftFileChange {
  path: string;
  change: 'added_dirty' | 'cleaned' | 'status_changed' | 'stats_changed';
  before?: string;
  after?: string;
}

export interface DriftCheckResult {
  capsuleId: string;
  hopNumber: number;
  checkedAt: string;
  checksumValid: boolean;
  expectedChecksum: string;
  actualChecksum: string;
  hasDrift: boolean;
  branchChanged: boolean;
  savedBranch: string;
  currentBranch: string;
  headChanged: boolean;
  savedHeadSha: string;
  currentHeadSha: string;
  commitsSincePack: CommitEntry[];
  fileChanges: DriftFileChange[];
  summary: string;
}

export function isAgentTarget(value: string): value is AgentTarget {
  return (AGENT_TARGETS as readonly string[]).includes(value);
}

export function parseJournalKind(value: string): JournalKind | null {
  const normalized = value.trim().toLowerCase().replace(/-/g, '_');
  if ((JOURNAL_KINDS as readonly string[]).includes(normalized)) {
    return normalized as JournalKind;
  }
  return null;
}
