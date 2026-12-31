import type {
  AgentTarget,
  BatonCapsule,
  DriftCheckResult,
} from '../types.js';
import { trimToTokenBudget } from '../tokens.js';

export interface AgentLaunchHint {
  agent: AgentTarget;
  displayName: string;
  cliHint: string;
  framing: string;
}

const LAUNCH_HINTS: Record<AgentTarget, AgentLaunchHint> = {
  claude: {
    agent: 'claude',
    displayName: 'Claude Code',
    cliHint:
      'claude "Read .baton/latest.md and continue from Immediate Next Step"',
    framing:
      'You are resuming a structured session baton in Claude Code. Rely on Verified Facts, never repeat listed Dead-Ends, and execute Immediate Next Step.',
  },
  codex: {
    agent: 'codex',
    displayName: 'OpenAI Codex',
    cliHint:
      'codex "Read .baton/latest.md and execute Immediate Next Step"',
    framing:
      'You are resuming a structured session baton in OpenAI Codex. Treat Verified Facts as verified ground truth, skip all Dead-Ends, and execute Immediate Next Step.',
  },
  antigravity: {
    agent: 'antigravity',
    displayName: 'Antigravity',
    cliHint:
      'Paste or attach .baton/latest.md in Antigravity to continue from Immediate Next Step',
    framing:
      'You are resuming a structured session baton in Antigravity. Preserve Locked-In Decisions, avoid all Dead-Ends, and complete Immediate Next Step.',
  },
  cursor: {
    agent: 'cursor',
    displayName: 'Cursor Agent',
    cliHint:
      'Reference @.baton/latest.md in Cursor Composer (Agent mode) and continue',
    framing:
      'You are resuming a structured session baton in Cursor Agent mode. Respect Project Invariants, do not revisit Dead-Ends, and carry out Immediate Next Step.',
  },
  windsurf: {
    agent: 'windsurf',
    displayName: 'Windsurf Cascade',
    cliHint:
      'Reference @.baton/latest.md in Windsurf Cascade and execute Immediate Next Step',
    framing:
      'You are resuming a structured session baton in Windsurf Cascade. Follow Verified Facts, skip Dead-Ends, and proceed with Immediate Next Step.',
  },
  generic: {
    agent: 'generic',
    displayName: 'Coding Agent',
    cliHint: 'npx agent-baton resume --copy',
    framing:
      'You are picking up an in-progress engineering relay baton. Do not repeat Dead-Ends, build directly on Verified Facts, and execute Immediate Next Step.',
  },
};

export function getAgentLaunchHint(targetAgent: AgentTarget): AgentLaunchHint {
  return LAUNCH_HINTS[targetAgent];
}

export function formatCapsuleMarkdown(capsule: BatonCapsule): string {
  const lines: string[] = [];
  const parentMeta = capsule.parentId ? ` | Parent: \`${capsule.parentId}\`` : '';
  const gitMeta = capsule.git.isGitRepo
    ? `${capsule.git.branch}@${capsule.git.headSha}`
    : 'non-git';

  lines.push(
    `# Baton Handoff Capsule — Hop #${capsule.hopNumber} (${capsule.fromAgent} -> ${capsule.toAgent})`,
  );
  lines.push(
    `ID: \`${capsule.id}\`${parentMeta} | Git: \`${gitMeta}\` | Created: \`${capsule.createdAt}\``,
  );
  lines.push('');

  lines.push('## Goal');
  lines.push(capsule.goal);
  lines.push('');

  lines.push('## Immediate Next Step');
  lines.push(capsule.nextStep);
  lines.push('');

  if (capsule.deadEnds.length > 0) {
    lines.push('## Do NOT Repeat (Dead-Ends)');
    for (const item of capsule.deadEnds) {
      lines.push(`- [DEAD-END] ${item}`);
    }
    lines.push('');
  }

  if (capsule.facts.length > 0) {
    lines.push('## Verified Facts');
    for (const item of capsule.facts) {
      lines.push(`- ${item}`);
    }
    lines.push('');
  }

  if (capsule.decisions.length > 0) {
    lines.push('## Decisions Locked In');
    for (const item of capsule.decisions) {
      lines.push(`- ${item}`);
    }
    lines.push('');
  }

  if (capsule.todos.length > 0) {
    lines.push('## Open Todos');
    for (const item of capsule.todos) {
      lines.push(`- [ ] ${item}`);
    }
    lines.push('');
  }

  if (capsule.verifyCommand) {
    lines.push('## Suggested Verification Command (Inspect Before Running)');
    lines.push('```sh');
    lines.push(capsule.verifyCommand);
    lines.push('```');
    lines.push('');
  }

  if (capsule.git.isGitRepo) {
    lines.push('## Workspace & Touched Files');
    const subjectSuffix = capsule.git.headSubject
      ? ` — ${capsule.git.headSubject}`
      : '';
    lines.push(
      `- Branch: \`${capsule.git.branch}\` (\`${capsule.git.headSha}\`${subjectSuffix})`,
    );
    if (capsule.git.dirtyFiles.length === 0) {
      lines.push('- Working tree: clean');
    } else {
      lines.push(`- Summary: ${capsule.git.diffSummary}`);
      for (const df of capsule.git.dirtyFiles) {
        lines.push(
          `  - \`[${df.status}] ${df.path}\` (+${df.additions} / -${df.deletions})`,
        );
      }
    }
    if (capsule.git.recentCommits.length > 0) {
      lines.push('- Recent commits:');
      for (const c of capsule.git.recentCommits) {
        lines.push(`  - \`${c.sha}\` ${c.subject}`);
      }
    }
    lines.push('');
  }

  if (capsule.projectInvariants.length > 0) {
    lines.push('## Project Invariants');
    for (const inv of capsule.projectInvariants) {
      lines.push(`- ${inv}`);
    }
    lines.push('');
  }

  if (capsule.transcriptHighlights.length > 0) {
    lines.push('## Session Transcript Highlights');
    for (const hl of capsule.transcriptHighlights) {
      lines.push(`- ${hl}`);
    }
    lines.push('');
  }

  if (capsule.git.compactDiff) {
    lines.push('## Compact Diff Hunks');
    lines.push('```diff');
    lines.push(capsule.git.compactDiff);
    lines.push('```');
    lines.push('');
  }

  return lines.join('\n').trimEnd() + '\n';
}

export function formatResumePrompt(
  capsule: BatonCapsule,
  targetAgent: AgentTarget = capsule.toAgent,
  drift?: DriftCheckResult,
  budget?: number,
): string {
  const hint = getAgentLaunchHint(targetAgent);
  const sections: string[] = [];

  sections.push(`<!-- agent-baton resume target: ${hint.agent} -->`);
  sections.push(hint.framing);
  sections.push('');

  if (drift && (drift.hasDrift || !drift.checksumValid)) {
    sections.push('## Live Workspace Drift Alert');
    if (!drift.checksumValid) {
      sections.push(
        `- WARNING: Capsule checksum mismatch (expected \`${drift.expectedChecksum.slice(0, 12)}\`, got \`${drift.actualChecksum.slice(0, 12)}\`). Inspect capsule contents carefully.`,
      );
    }
    if (drift.branchChanged) {
      sections.push(
        `- Branch changed since pack: \`${drift.savedBranch}\` -> \`${drift.currentBranch}\``,
      );
    }
    if (drift.headChanged) {
      sections.push(
        `- HEAD moved since pack: \`${drift.savedHeadSha}\` -> \`${drift.currentHeadSha}\``,
      );
    }
    for (const commit of drift.commitsSincePack) {
      sections.push(`  - New commit: \`${commit.sha}\` ${commit.subject}`);
    }
    for (const fc of drift.fileChanges) {
      const detail =
        fc.before || fc.after
          ? ` (${fc.before ?? 'clean'} -> ${fc.after ?? 'clean'})`
          : '';
      sections.push(`- File drift [${fc.change}]: \`${fc.path}\`${detail}`);
    }
    sections.push('');
  }

  sections.push(formatCapsuleMarkdown(capsule).trimEnd());
  sections.push('');
  sections.push('---');
  sections.push(`Launch hint (${hint.displayName}): \`${hint.cliHint}\``);

  const full = sections.join('\n') + '\n';
  if (budget !== undefined && budget > 0) {
    return trimToTokenBudget(full, budget);
  }
  return full;
}
