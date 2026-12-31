import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SKILL_INSTALL_TARGETS = [
  'claude',
  'codex',
  'antigravity',
  'cursor',
] as const;

export type SkillInstallTarget = (typeof SKILL_INSTALL_TARGETS)[number];

export interface InstallSkillOptions {
  target: SkillInstallTarget;
  cwd?: string;
  global?: boolean;
  homeDir?: string;
}

export interface InstallSkillResult {
  target: SkillInstallTarget;
  scope: 'workspace' | 'global';
  installedPath: string;
}

export function isSkillInstallTarget(
  value: string,
): value is SkillInstallTarget {
  return (SKILL_INSTALL_TARGETS as readonly string[]).includes(value);
}

const FALLBACK_SKILL_MD = `---
name: agent-baton
description: Preserve verified facts, architectural decisions, dead-ends, and git workspace state across Claude Code, OpenAI Codex, Antigravity, and Cursor sessions using local secret-redacted .baton/ handoff capsules.
---

# agent-baton Cross-Agent Session Relay Protocol

1. On session start: run \`npx agent-baton check\` and \`npx agent-baton resume\`.
2. During work: log discoveries with \`npx agent-baton log dead-end|fact|decision|todo "..."\`.
3. Before switching agents or resetting context: run \`npx agent-baton pack --goal "..." --next "..."\`.
`;

export function loadBundledSkillMarkdown(): string {
  const candidates = [
    fileURLToPath(
      new URL('../../skills/agent-baton/SKILL.md', import.meta.url),
    ),
    path.resolve(process.cwd(), 'skills/agent-baton/SKILL.md'),
  ];

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        return fs.readFileSync(candidate, 'utf8');
      }
    } catch {
      // Try next candidate
    }
  }

  return FALLBACK_SKILL_MD;
}

function formatCursorRuleContent(skillMarkdown: string): string {
  const strippedFrontmatter = skillMarkdown.replace(
    /^---[\s\S]*?---\s*/,
    '',
  );
  return [
    '---',
    'description: Cross-agent session handoff protocol using local .baton/ capsules (agent-baton)',
    'globs: ',
    'alwaysApply: false',
    '---',
    '',
    strippedFrontmatter.trim(),
    '',
  ].join('\n');
}

export function resolveSkillInstallPath(options: InstallSkillOptions): string {
  const baseRoot = options.global
    ? path.resolve(options.homeDir ?? os.homedir())
    : path.resolve(options.cwd ?? process.cwd());

  let relSegments: string[];
  switch (options.target) {
    case 'claude':
      relSegments = ['.claude', 'skills', 'agent-baton', 'SKILL.md'];
      break;
    case 'codex':
      relSegments = ['.codex', 'skills', 'agent-baton', 'SKILL.md'];
      break;
    case 'antigravity':
      relSegments = options.global
        ? ['.agents', 'skills', 'agent-baton', 'SKILL.md']
        : ['.agent', 'skills', 'agent-baton', 'SKILL.md'];
      break;
    case 'cursor':
      relSegments = options.global
        ? ['.cursor', 'skills', 'agent-baton', 'SKILL.md']
        : ['.cursor', 'rules', 'agent-baton.mdc'];
      break;
  }

  const resolved = path.resolve(baseRoot, ...relSegments);
  if (!resolved.startsWith(baseRoot + path.sep)) {
    throw new Error('Security violation: skill destination escaped target root.');
  }
  return resolved;
}

export function installSkill(
  options: InstallSkillOptions,
): InstallSkillResult {
  const destPath = resolveSkillInstallPath(options);
  const parentDir = path.dirname(destPath);
  fs.mkdirSync(parentDir, { recursive: true });

  const rawSkill = loadBundledSkillMarkdown();
  const content =
    options.target === 'cursor' && destPath.endsWith('.mdc')
      ? formatCursorRuleContent(rawSkill)
      : rawSkill;

  fs.writeFileSync(destPath, content, 'utf8');

  return {
    target: options.target,
    scope: options.global ? 'global' : 'workspace',
    installedPath: destPath,
  };
}
