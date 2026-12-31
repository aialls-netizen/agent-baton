import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type {
  BatonCapsule,
  CommitEntry,
  DirtyFileEntry,
  DriftCheckResult,
  DriftFileChange,
  GitSnapshot,
} from '../types.js';
import { estimateTokens, trimToTokenBudget } from '../tokens.js';
import { redactSensitiveText } from '../redact/secrets.js';
import { computeCapsuleChecksum } from '../store/storage.js';

export interface CollectGitSnapshotOptions {
  maxDiffTokens?: number;
  contextLines?: number;
}

const SKIP_BASENAMES = new Set([
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
  'bun.lockb',
  'Cargo.lock',
  'poetry.lock',
  'uv.lock',
  'Gemfile.lock',
  'composer.lock',
  'go.sum',
]);

const SKIP_EXTENSIONS = [
  '.min.js',
  '.min.css',
  '.map',
  '.snap',
  '.lock',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.pdf',
  '.woff',
  '.woff2',
  '.ttf',
  '.wasm',
  '.pyc',
];

const HEX_SHA_RE = /^[0-9a-f]{7,40}$/i;

function runGit(cwd: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      shell: false,
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 4 * 1024 * 1024,
    });
  } catch {
    return null;
  }
}

export function isInternalBatonPath(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  return normalized === '.baton' || normalized.startsWith('.baton/');
}

export function shouldSkipDiffFile(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (
    isInternalBatonPath(normalized) ||
    normalized.startsWith('dist/') ||
    normalized.startsWith('node_modules/')
  ) {
    return true;
  }
  const base = path.posix.basename(normalized);
  if (SKIP_BASENAMES.has(base)) {
    return true;
  }
  const lower = normalized.toLowerCase();
  return SKIP_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

function unquoteGitPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  return trimmed;
}

function parsePorcelainStatus(rawOutput: string): Array<{
  path: string;
  status: string;
  staged: boolean;
}> {
  const entries: Array<{ path: string; status: string; staged: boolean }> = [];
  const lines = rawOutput.replace(/\r\n/g, '\n').split('\n');

  for (const line of lines) {
    if (line.length < 4) {
      continue;
    }
    const xy = line.slice(0, 2);
    let targetPath = line.slice(3);
    if (
      (xy.includes('R') || xy.includes('C')) &&
      targetPath.includes(' -> ')
    ) {
      const parts = targetPath.split(' -> ');
      targetPath = parts[parts.length - 1] ?? targetPath;
    }
    const cleanPath = unquoteGitPath(targetPath);
    if (!cleanPath || isInternalBatonPath(cleanPath)) {
      continue;
    }
    const status = xy.trim() || 'M';
    const staged = xy[0] !== ' ' && xy[0] !== '?';
    entries.push({ path: cleanPath, status, staged });
  }

  return entries;
}

function parseNumstat(
  rawNumstat: string | null,
): Map<string, { additions: number; deletions: number }> {
  const stats = new Map<string, { additions: number; deletions: number }>();
  if (!rawNumstat) {
    return stats;
  }

  for (const line of rawNumstat.replace(/\r\n/g, '\n').split('\n')) {
    if (!line.trim()) {
      continue;
    }
    const parts = line.split('\t');
    const addRaw = parts[0];
    const delRaw = parts[1];
    let filePath = parts[2];
    if (addRaw === undefined || delRaw === undefined || !filePath) {
      continue;
    }
    // Handle rename syntax like src/{old.ts => new.ts} or old => new
    if (filePath.includes('=>')) {
      filePath = filePath
        .replace(/\{[^}]*=>\s*([^}]+)\}/g, '$1')
        .replace(/^.*=>\s*/, '')
        .trim();
    }
    filePath = unquoteGitPath(filePath);
    const additions = addRaw === '-' ? 0 : Number.parseInt(addRaw, 10) || 0;
    const deletions = delRaw === '-' ? 0 : Number.parseInt(delRaw, 10) || 0;
    const prev = stats.get(filePath);
    stats.set(filePath, {
      additions: (prev?.additions ?? 0) + additions,
      deletions: (prev?.deletions ?? 0) + deletions,
    });
  }

  return stats;
}

function countUntrackedLines(cwd: string, relPath: string): number {
  if (shouldSkipDiffFile(relPath)) {
    return 0;
  }
  try {
    const rootDir = path.resolve(cwd);
    const full = path.resolve(rootDir, relPath);
    if (!full.startsWith(rootDir + path.sep)) {
      return 0;
    }
    const stat = fs.lstatSync(full);
    if (!stat.isFile() || stat.size > 65536) {
      return 0;
    }
    const content = fs.readFileSync(full, 'utf8');
    if (content.includes('\0')) {
      return 0;
    }
    if (!content) {
      return 0;
    }
    const lines = content.split('\n');
    return content.endsWith('\n') ? lines.length - 1 : lines.length;
  } catch {
    return 0;
  }
}

function buildCompactDiff(
  rawDiff: string | null,
  maxDiffTokens: number,
): string {
  if (!rawDiff || maxDiffTokens <= 0) {
    return '';
  }

  const normalized = rawDiff.replace(/\r\n/g, '\n');
  const blocks = normalized.split(/^diff --git /m);
  const compactChunks: string[] = [];

  for (const block of blocks) {
    if (!block.trim()) {
      continue;
    }
    const blockLines = block.split('\n');
    const header = blockLines[0] ?? '';
    const bMatch = /\sb\/(.+)$/.exec(header);
    const targetFile = bMatch?.[1] ? unquoteGitPath(bMatch[1]) : '';
    if (targetFile && shouldSkipDiffFile(targetFile)) {
      continue;
    }

    const filteredLines: string[] = [`diff --git ${header}`];
    for (let i = 1; i < blockLines.length; i += 1) {
      const line = blockLines[i];
      if (line === undefined) {
        continue;
      }
      if (
        line.startsWith('index ') ||
        line.startsWith('old mode ') ||
        line.startsWith('new mode ')
      ) {
        continue;
      }
      filteredLines.push(line);
    }
    compactChunks.push(filteredLines.join('\n').trimEnd());
  }

  const combined = compactChunks.join('\n\n').trim();
  if (!combined) {
    return '';
  }

  const scrubbed = redactSensitiveText(combined).text;
  return trimToTokenBudget(scrubbed, maxDiffTokens, {
    preserveCodeFenceClosure: false,
  });
}

export function collectGitSnapshot(
  cwd: string,
  opts?: CollectGitSnapshotOptions,
): GitSnapshot {
  const inside = runGit(cwd, ['rev-parse', '--is-inside-work-tree'])?.trim();
  if (inside !== 'true') {
    return {
      isGitRepo: false,
      branch: 'none',
      headSha: 'none',
      headSubject: '',
      dirtyFiles: [],
      recentCommits: [],
      diffSummary: 'not a git repository',
      compactDiff: '',
    };
  }

  const maxDiffTokens = opts?.maxDiffTokens ?? 600;
  const contextLines = Math.max(0, Math.min(5, opts?.contextLines ?? 2));

  const symbolicBranch = runGit(cwd, [
    'symbolic-ref',
    '--quiet',
    '--short',
    'HEAD',
  ])?.trim();
  const abbrevBranch = runGit(cwd, [
    'rev-parse',
    '--abbrev-ref',
    'HEAD',
  ])?.trim();
  const branch =
    symbolicBranch ||
    (abbrevBranch && abbrevBranch !== 'HEAD' ? abbrevBranch : 'detached');

  const headFullSha =
    runGit(cwd, ['rev-parse', '--verify', 'HEAD'])?.trim() ?? undefined;
  const headSha = headFullSha
    ? (runGit(cwd, ['rev-parse', '--short=7', 'HEAD'])?.trim() ??
      headFullSha.slice(0, 7))
    : 'unborn';
  const rawHeadSubject = headFullSha
    ? (runGit(cwd, ['log', '-1', '--format=%s'])?.trim() ?? '')
    : '';
  const headSubject = redactSensitiveText(rawHeadSubject).text;

  const porcelain =
    runGit(cwd, ['status', '--porcelain=v1', '-uall']) ?? '';
  const parsedStatus = parsePorcelainStatus(porcelain);

  let numstatMap: Map<string, { additions: number; deletions: number }>;
  if (headFullSha) {
    numstatMap = parseNumstat(runGit(cwd, ['diff', '--numstat', 'HEAD', '--']));
  } else {
    const cached = runGit(cwd, ['diff', '--numstat', '--cached']) ?? '';
    const unstaged = runGit(cwd, ['diff', '--numstat']) ?? '';
    numstatMap = parseNumstat(`${cached}\n${unstaged}`);
  }

  const dirtyFiles: DirtyFileEntry[] = parsedStatus.map((entry) => {
    const stat = numstatMap.get(entry.path);
    const additions =
      stat?.additions ??
      (entry.status === '??' ? countUntrackedLines(cwd, entry.path) : 0);
    const deletions = stat?.deletions ?? 0;
    return {
      path: redactSensitiveText(entry.path).text,
      status: entry.status,
      staged: entry.staged,
      additions,
      deletions,
    };
  });

  const totalAdd = dirtyFiles.reduce((acc, f) => acc + f.additions, 0);
  const totalDel = dirtyFiles.reduce((acc, f) => acc + f.deletions, 0);
  const diffSummary =
    dirtyFiles.length === 0
      ? 'clean working tree'
      : `${dirtyFiles.length} dirty file${dirtyFiles.length === 1 ? '' : 's'} (+${totalAdd} / -${totalDel})`;

  const recentCommits: CommitEntry[] = [];
  if (headFullSha) {
    const rawLog = runGit(cwd, [
      'log',
      '-n',
      '5',
      '--format=%h%x09%s%x09%cI',
    ]);
    if (rawLog) {
      for (const line of rawLog.replace(/\r\n/g, '\n').split('\n')) {
        if (!line.trim()) {
          continue;
        }
        const [sha, subject, timestamp] = line.split('\t');
        if (sha && subject !== undefined) {
          recentCommits.push({
            sha: sha.trim(),
            subject: redactSensitiveText(subject.trim()).text,
            ...(timestamp ? { timestamp: timestamp.trim() } : {}),
          });
        }
      }
    }
  }

  let compactDiff = '';
  if (maxDiffTokens > 0) {
    const rawDiff = headFullSha
      ? runGit(cwd, [
          'diff',
          `--unified=${contextLines}`,
          '--no-color',
          'HEAD',
          '--',
        ])
      : runGit(cwd, [
          'diff',
          `--unified=${contextLines}`,
          '--no-color',
          '--cached',
          '--',
        ]);
    compactDiff = buildCompactDiff(rawDiff, maxDiffTokens);
  }

  return {
    isGitRepo: true,
    branch,
    headSha,
    ...(headFullSha ? { headFullSha } : {}),
    headSubject,
    dirtyFiles,
    recentCommits,
    diffSummary,
    compactDiff,
  };
}

/**
 * Extracts up to 6 concise top bullets/constraints (<250 tokens total)
 * from `AGENTS.md` or `CLAUDE.md` when present in `cwd`.
 */
export function extractProjectInvariants(cwd: string): string[] {
  const rootDir = path.resolve(cwd);
  const candidates = ['AGENTS.md', 'CLAUDE.md'];
  const bullets: string[] = [];
  let usedTokens = 0;
  const maxBullets = 6;
  const maxTotalTokens = 240;

  for (const filename of candidates) {
    if (bullets.length >= maxBullets) {
      break;
    }
    const candidatePath = path.resolve(rootDir, filename);
    if (!candidatePath.startsWith(rootDir + path.sep)) {
      continue;
    }
    if (!fs.existsSync(candidatePath)) {
      continue;
    }
    try {
      const stat = fs.lstatSync(candidatePath);
      if (!stat.isFile() || stat.isSymbolicLink()) {
        continue;
      }
      const raw = fs.readFileSync(candidatePath, 'utf8');
      let inFence = false;
      for (const rawLine of raw.replace(/\r\n/g, '\n').split('\n')) {
        const trimmed = rawLine.trim();
        if (trimmed.startsWith('```')) {
          inFence = !inFence;
          continue;
        }
        if (inFence || !trimmed) {
          continue;
        }
        const bulletMatch = /^(?:[-*]|\d+\.)\s+(.+)$/.exec(trimmed);
        if (!bulletMatch?.[1]) {
          continue;
        }
        const cleaned = redactSensitiveText(
          bulletMatch[1].replace(/\s+/g, ' ').trim(),
        ).text;
        if (cleaned.length < 6) {
          continue;
        }
        const concise =
          cleaned.length > 180 ? `${cleaned.slice(0, 177).trimEnd()}...` : cleaned;
        if (bullets.includes(concise)) {
          continue;
        }
        const itemTokens = estimateTokens(concise) + 2;
        if (usedTokens + itemTokens > maxTotalTokens) {
          break;
        }
        bullets.push(concise);
        usedTokens += itemTokens;
        if (bullets.length >= maxBullets) {
          break;
        }
      }
    } catch {
      // Ignore unreadable rule file
    }
  }

  return bullets;
}

/**
 * Compares live git HEAD, branch, dirty files, and capsule SHA-256 checksum
 * against the capsule's saved snapshot without executing any external verification commands.
 */
export function checkGitDrift(
  cwd: string,
  capsule: BatonCapsule,
): DriftCheckResult {
  const actualChecksum = computeCapsuleChecksum(capsule);
  const checksumValid = actualChecksum === capsule.checksum;
  const current = collectGitSnapshot(cwd, { maxDiffTokens: 0 });

  const branchChanged =
    capsule.git.isGitRepo &&
    current.isGitRepo &&
    capsule.git.branch !== current.branch;

  let headChanged = false;
  if (capsule.git.isGitRepo && current.isGitRepo) {
    if (capsule.git.headFullSha && current.headFullSha) {
      headChanged = capsule.git.headFullSha !== current.headFullSha;
    } else {
      headChanged =
        !current.headSha.startsWith(capsule.git.headSha) &&
        !capsule.git.headSha.startsWith(current.headSha);
    }
  }

  const commitsSincePack: CommitEntry[] = [];
  const savedShaRef = capsule.git.headFullSha ?? capsule.git.headSha;
  if (
    headChanged &&
    HEX_SHA_RE.test(savedShaRef) &&
    current.headSha !== 'unborn'
  ) {
    const rawRange = runGit(cwd, [
      'log',
      '--format=%h%x09%s%x09%cI',
      '-n',
      '10',
      `${savedShaRef}..HEAD`,
    ]);
    if (rawRange) {
      for (const line of rawRange.replace(/\r\n/g, '\n').split('\n')) {
        if (!line.trim()) {
          continue;
        }
        const [sha, subject, timestamp] = line.split('\t');
        if (sha && subject !== undefined) {
          commitsSincePack.push({
            sha: sha.trim(),
            subject: redactSensitiveText(subject.trim()).text,
            ...(timestamp ? { timestamp: timestamp.trim() } : {}),
          });
        }
      }
    }
  }

  const savedMap = new Map(
    capsule.git.dirtyFiles
      .filter((f) => !isInternalBatonPath(f.path))
      .map((f) => [f.path, f]),
  );
  const currentMap = new Map(
    current.dirtyFiles
      .filter((f) => !isInternalBatonPath(f.path))
      .map((f) => [f.path, f]),
  );

  const fileChanges: DriftFileChange[] = [];
  const allPaths = Array.from(
    new Set([...savedMap.keys(), ...currentMap.keys()]),
  ).sort();

  for (const filePath of allPaths) {
    const saved = savedMap.get(filePath);
    const live = currentMap.get(filePath);

    if (!saved && live) {
      fileChanges.push({
        path: filePath,
        change: 'added_dirty',
        after: `${live.status} (+${live.additions}/-${live.deletions})`,
      });
    } else if (saved && !live) {
      fileChanges.push({
        path: filePath,
        change: 'cleaned',
        before: `${saved.status} (+${saved.additions}/-${saved.deletions})`,
      });
    } else if (saved && live) {
      if (saved.status !== live.status) {
        fileChanges.push({
          path: filePath,
          change: 'status_changed',
          before: `${saved.status} (+${saved.additions}/-${saved.deletions})`,
          after: `${live.status} (+${live.additions}/-${live.deletions})`,
        });
      } else if (
        saved.additions !== live.additions ||
        saved.deletions !== live.deletions
      ) {
        fileChanges.push({
          path: filePath,
          change: 'stats_changed',
          before: `+${saved.additions}/-${saved.deletions}`,
          after: `+${live.additions}/-${live.deletions}`,
        });
      }
    }
  }

  const hasDrift =
    !checksumValid ||
    branchChanged ||
    headChanged ||
    fileChanges.length > 0;

  const reasons: string[] = [];
  if (!checksumValid) {
    reasons.push('capsule SHA-256 checksum mismatch');
  }
  if (branchChanged) {
    reasons.push(`branch switched (${capsule.git.branch} -> ${current.branch})`);
  }
  if (headChanged) {
    reasons.push(
      `HEAD moved (${capsule.git.headSha} -> ${current.headSha}${commitsSincePack.length > 0 ? `, +${commitsSincePack.length} commit${commitsSincePack.length === 1 ? '' : 's'}` : ''})`,
    );
  }
  if (fileChanges.length > 0) {
    reasons.push(
      `${fileChanges.length} dirty file change${fileChanges.length === 1 ? '' : 's'}`,
    );
  }

  const summary = hasDrift
    ? `Workspace drift detected since Hop #${capsule.hopNumber}: ${reasons.join('; ')}.`
    : `Workspace matches Hop #${capsule.hopNumber} (${capsule.git.branch}@${capsule.git.headSha}) with valid SHA-256 checksum.`;

  return {
    capsuleId: capsule.id,
    hopNumber: capsule.hopNumber,
    checkedAt: new Date().toISOString(),
    checksumValid,
    expectedChecksum: capsule.checksum,
    actualChecksum,
    hasDrift,
    branchChanged,
    savedBranch: capsule.git.branch,
    currentBranch: current.branch,
    headChanged,
    savedHeadSha: capsule.git.headSha,
    currentHeadSha: current.headSha,
    commitsSincePack,
    fileChanges,
    summary,
  };
}
