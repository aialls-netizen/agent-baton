import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type {
  AgentTarget,
  BatonCapsule,
  GitSnapshot,
} from '../types.js';
import { estimateTokens, trimToTokenBudget } from '../tokens.js';
import { redactSensitiveText } from '../redact/secrets.js';
import {
  collectGitSnapshot,
  extractProjectInvariants,
} from '../git/snapshot.js';
import { extractTranscriptReport } from '../transcripts/extract.js';
import {
  clearJournal,
  computeCapsuleChecksum,
  loadLatestCapsule,
  readJournal,
  saveCapsule,
} from '../store/storage.js';
import { formatCapsuleMarkdown } from './format.js';

export interface PackCapsuleOptions {
  cwd?: string;
  goal?: string;
  nextStep?: string;
  verifyCommand?: string | null;
  fromAgent?: AgentTarget;
  toAgent?: AgentTarget;
  handoffReason?: string;
  facts?: string[];
  decisions?: string[];
  deadEnds?: string[];
  todos?: string[];
  transcriptPath?: string;
  budget?: number;
  clearJournal?: boolean;
  save?: boolean;
  now?: Date;
}

const PRE_REDACTED_MARKER_RE = /\[REDACTED:[A-Z_]+\]/g;

function countRedactionMarkers(text: string): number {
  if (!text) {
    return 0;
  }
  const matches = text.match(PRE_REDACTED_MARKER_RE);
  return matches ? matches.length : 0;
}

function deduplicateStrings(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of items) {
    const cleaned = raw.replace(/\s+/g, ' ').trim();
    if (!cleaned || seen.has(cleaned)) {
      continue;
    }
    seen.add(cleaned);
    result.push(cleaned);
  }
  return result;
}

function detectSuggestedVerifyCommand(cwd: string): string | null {
  try {
    const pkgPath = path.resolve(cwd, 'package.json');
    if (!fs.existsSync(pkgPath)) {
      return null;
    }
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
      scripts?: Record<string, string>;
    };
    const testScript = pkg.scripts?.['test'];
    if (
      typeof testScript === 'string' &&
      testScript.trim() &&
      !testScript.includes('no test specified')
    ) {
      return 'npm test';
    }
  } catch {
    // Ignore unreadable package.json
  }
  return null;
}

function cloneGitSnapshot(git: GitSnapshot): GitSnapshot {
  return {
    ...git,
    dirtyFiles: git.dirtyFiles.map((f) => ({ ...f })),
    recentCommits: git.recentCommits.map((c) => ({ ...c })),
  };
}

export function packCapsule(options: PackCapsuleOptions = {}): BatonCapsule {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const budget = Math.max(160, Math.floor(options.budget ?? 1200));
  const createdAt = (options.now ?? new Date()).toISOString();

  const previous = loadLatestCapsule(cwd);
  const hopNumber = previous ? previous.hopNumber + 1 : 1;
  const parentId = previous ? previous.id : null;
  const id = `hop-${String(hopNumber).padStart(3, '0')}-${crypto.randomBytes(4).toString('hex')}`;

  let secretsRedacted = 0;
  const categorySet = new Set<string>();

  const scrub = (value: string): string => {
    const res = redactSensitiveText(value);
    secretsRedacted += res.redactions;
    for (const cat of res.categories) {
      categorySet.add(cat);
    }
    return res.text;
  };

  const journal = readJournal(cwd);
  for (const entry of journal) {
    const markers = countRedactionMarkers(entry.message);
    if (markers > 0) {
      secretsRedacted += markers;
      categorySet.add('journal_redacted');
    }
  }

  const rawGit = collectGitSnapshot(cwd, {
    maxDiffTokens: Math.max(budget * 3, 3000),
  });
  const gitMarkers =
    countRedactionMarkers(rawGit.compactDiff) +
    countRedactionMarkers(rawGit.headSubject) +
    rawGit.recentCommits.reduce(
      (sum, c) => sum + countRedactionMarkers(c.subject),
      0,
    );
  if (gitMarkers > 0) {
    secretsRedacted += gitMarkers;
    categorySet.add('git_diff_redacted');
  }

  const rawInvariants = extractProjectInvariants(cwd);
  for (const inv of rawInvariants) {
    const markers = countRedactionMarkers(inv);
    if (markers > 0) {
      secretsRedacted += markers;
      categorySet.add('invariant_redacted');
    }
  }

  let transcriptHighlights: string[] = [];
  let rawTranscriptTokens = 0;
  if (options.transcriptPath) {
    const resolvedTranscript = path.resolve(cwd, options.transcriptPath);
    if (!fs.existsSync(resolvedTranscript)) {
      throw new Error(`Transcript file not found: ${options.transcriptPath}`);
    }
    const report = extractTranscriptReport(resolvedTranscript, 8);
    transcriptHighlights = report.highlights;
    rawTranscriptTokens = report.rawTokens;
    secretsRedacted += report.redactions;
    for (const cat of report.redactedCategories) {
      categorySet.add(cat);
    }
  }

  const mergedFacts = deduplicateStrings([
    ...journal.filter((e) => e.kind === 'fact').map((e) => e.message),
    ...(options.facts ?? []).map((f) => scrub(f)),
  ]);

  const mergedDecisions = deduplicateStrings([
    ...journal.filter((e) => e.kind === 'decision').map((e) => e.message),
    ...(options.decisions ?? []).map((d) => scrub(d)),
  ]);

  const mergedDeadEnds = deduplicateStrings([
    ...journal.filter((e) => e.kind === 'dead_end').map((e) => e.message),
    ...(options.deadEnds ?? []).map((d) => scrub(d)),
  ]);

  const mergedTodos = deduplicateStrings([
    ...journal.filter((e) => e.kind === 'todo').map((e) => e.message),
    ...(options.todos ?? []).map((t) => scrub(t)),
  ]);

  const inferredGoal =
    options.goal?.trim()
      ? scrub(options.goal.trim())
      : previous?.goal
        ? previous.goal
        : rawGit.headSubject
          ? `Continue work on ${rawGit.branch}: ${rawGit.headSubject}`
          : `Complete active engineering task in workspace`;

  const inferredNextStep =
    options.nextStep?.trim()
      ? scrub(options.nextStep.trim())
      : mergedTodos[0]
        ? mergedTodos[0]
        : 'Inspect touched files, respect all Dead-Ends, and implement the next logical step.';

  const resolvedVerifyCommand =
    options.verifyCommand === null
      ? null
      : options.verifyCommand !== undefined
        ? options.verifyCommand.trim()
          ? scrub(options.verifyCommand.trim())
          : null
        : (previous?.verifyCommand ?? detectSuggestedVerifyCommand(cwd));

  const fromAgent: AgentTarget = options.fromAgent ?? 'generic';
  const toAgent: AgentTarget = options.toAgent ?? 'generic';
  const handoffReason = options.handoffReason?.trim()
    ? scrub(options.handoffReason.trim())
    : undefined;

  // Measure raw uncompressed input volume across git diff/status/log, journal, invariants, transcript, and overrides
  const rawContextPieces = [
    inferredGoal,
    inferredNextStep,
    resolvedVerifyCommand ?? '',
    ...mergedDeadEnds,
    ...mergedFacts,
    ...mergedDecisions,
    ...mergedTodos,
    ...rawInvariants,
    rawGit.diffSummary,
    rawGit.compactDiff,
    ...rawGit.dirtyFiles.map((f) => `${f.status} ${f.path}`),
    ...rawGit.recentCommits.map((c) => `${c.sha} ${c.subject}`),
    ...journal.map((j) => `${j.timestamp} ${j.kind} ${j.message}`),
  ];
  const measuredRawTokens =
    estimateTokens(rawContextPieces.join('\n')) + rawTranscriptTokens;

  // Build mutable candidate and run strict Priority-Tiered Token Budget Allocator:
  // Priority 1: Goal & Next Step
  // Priority 2: Dead-Ends
  // Priority 3: Verified Facts, Decisions, Todos
  // Priority 4: Verify Command & Touched Files / Commits
  // Priority 5: Project Invariants & Transcript Highlights
  // Priority 6: Compact Diff Hunks
  const candidate: BatonCapsule = {
    schemaVersion: '1.0',
    id,
    parentId,
    hopNumber,
    createdAt,
    fromAgent,
    toAgent,
    ...(handoffReason ? { handoffReason } : {}),
    goal: inferredGoal,
    nextStep: inferredNextStep,
    verifyCommand: resolvedVerifyCommand,
    facts: [...mergedFacts],
    decisions: [...mergedDecisions],
    deadEnds: [...mergedDeadEnds],
    todos: [...mergedTodos],
    projectInvariants: [...rawInvariants],
    transcriptHighlights: [...transcriptHighlights],
    git: cloneGitSnapshot(rawGit),
    metrics: {
      tokenBudget: budget,
      rawInputTokens: measuredRawTokens,
      capsuleTokens: 0,
      compressionPercent: 0,
      secretsRedacted,
      redactedCategories: Array.from(categorySet),
      filesTouched: rawGit.dirtyFiles.length,
      deadEndsPreserved: mergedDeadEnds.length,
    },
    checksum: '',
  };

  fitCapsuleToBudget(candidate, budget);

  const finalMarkdown = formatCapsuleMarkdown(candidate);
  const capsuleTokens = estimateTokens(finalMarkdown);
  const rawInputTokens = Math.max(capsuleTokens, measuredRawTokens);
  const compressionPercent =
    rawInputTokens > capsuleTokens
      ? Number(
          (((rawInputTokens - capsuleTokens) / rawInputTokens) * 100).toFixed(
            1,
          ),
        )
      : 0;

  candidate.metrics = {
    tokenBudget: budget,
    rawInputTokens,
    capsuleTokens,
    compressionPercent,
    secretsRedacted,
    redactedCategories: Array.from(categorySet),
    filesTouched: rawGit.dirtyFiles.length,
    deadEndsPreserved: candidate.deadEnds.length,
  };
  candidate.checksum = computeCapsuleChecksum(candidate);

  if (options.save !== false) {
    saveCapsule(cwd, candidate, formatCapsuleMarkdown(candidate));
  }

  if (options.clearJournal) {
    clearJournal(cwd);
  }

  return candidate;
}

function fitCapsuleToBudget(capsule: BatonCapsule, budget: number): void {
  const measure = (): number => estimateTokens(formatCapsuleMarkdown(capsule));

  let currentTokens = measure();
  if (currentTokens <= budget) {
    return;
  }

  // Tier 6: Trim or drop compact diff hunks first
  if (capsule.git.compactDiff) {
    const diffTokens = estimateTokens(capsule.git.compactDiff);
    const excess = currentTokens - budget;
    const targetDiffBudget = diffTokens - excess - 12;
    if (targetDiffBudget >= 35) {
      capsule.git.compactDiff = trimToTokenBudget(
        capsule.git.compactDiff,
        targetDiffBudget,
        { preserveCodeFenceClosure: false },
      );
    } else {
      capsule.git.compactDiff = '';
    }
    currentTokens = measure();
    if (currentTokens <= budget) {
      return;
    }
    capsule.git.compactDiff = '';
    currentTokens = measure();
    if (currentTokens <= budget) {
      return;
    }
  }

  // Tier 5: Drop transcript highlights, then project invariants
  while (capsule.transcriptHighlights.length > 0 && currentTokens > budget) {
    capsule.transcriptHighlights.pop();
    currentTokens = measure();
  }
  if (currentTokens <= budget) {
    return;
  }

  while (capsule.projectInvariants.length > 0 && currentTokens > budget) {
    capsule.projectInvariants.pop();
    currentTokens = measure();
  }
  if (currentTokens <= budget) {
    return;
  }

  // Tier 4: Trim recent commits, dirty files list, and verifyCommand
  while (capsule.git.recentCommits.length > 0 && currentTokens > budget) {
    capsule.git.recentCommits.pop();
    currentTokens = measure();
  }
  if (currentTokens <= budget) {
    return;
  }

  while (capsule.git.dirtyFiles.length > 2 && currentTokens > budget) {
    capsule.git.dirtyFiles.pop();
    currentTokens = measure();
  }
  if (currentTokens <= budget) {
    return;
  }

  if (capsule.git.dirtyFiles.length > 0 && currentTokens > budget) {
    capsule.git.dirtyFiles = [];
    currentTokens = measure();
  }
  if (currentTokens <= budget) {
    return;
  }

  if (capsule.verifyCommand && currentTokens > budget) {
    capsule.verifyCommand = null;
    currentTokens = measure();
  }
  if (currentTokens <= budget) {
    return;
  }

  // Tier 3: Trim todos, decisions, then facts
  while (capsule.todos.length > 0 && currentTokens > budget) {
    capsule.todos.pop();
    currentTokens = measure();
  }
  if (currentTokens <= budget) {
    return;
  }

  while (capsule.decisions.length > 0 && currentTokens > budget) {
    capsule.decisions.pop();
    currentTokens = measure();
  }
  if (currentTokens <= budget) {
    return;
  }

  while (capsule.facts.length > 0 && currentTokens > budget) {
    capsule.facts.pop();
    currentTokens = measure();
  }
  if (currentTokens <= budget) {
    return;
  }

  // Tier 2: Preserve at least top dead-ends, trimming individual length before dropping
  if (capsule.deadEnds.length > 0 && currentTokens > budget) {
    capsule.deadEnds = capsule.deadEnds.map((de) =>
      trimToTokenBudget(de, 28, { suffix: '...' }),
    );
    currentTokens = measure();
  }
  while (capsule.deadEnds.length > 1 && currentTokens > budget) {
    capsule.deadEnds.pop();
    currentTokens = measure();
  }
  if (currentTokens <= budget) {
    return;
  }

  // Tier 1: Ultra-tight budget fallback — trim nextStep and goal while keeping structure valid
  capsule.nextStep = trimToTokenBudget(
    capsule.nextStep,
    Math.max(15, Math.floor(budget * 0.25)),
    { suffix: '...' },
  );
  capsule.goal = trimToTokenBudget(
    capsule.goal,
    Math.max(15, Math.floor(budget * 0.25)),
    { suffix: '...' },
  );
}
