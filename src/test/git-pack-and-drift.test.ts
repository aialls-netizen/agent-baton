import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import {
  checkGitDrift,
  collectGitSnapshot,
  extractProjectInvariants,
} from '../git/snapshot.js';
import { packCapsule } from '../capsule/pack.js';
import { formatCapsuleMarkdown } from '../capsule/format.js';
import { appendJournalEntry, loadLatestCapsule } from '../store/storage.js';
import { estimateTokens } from '../tokens.js';

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    shell: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function withTempGitRepo(fn: (repoDir: string) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'baton-git-test-'));
  try {
    git(dir, ['init', '-b', 'main']);
    git(dir, ['config', 'user.name', 'baton-test']);
    git(dir, ['config', 'user.email', 'baton-test@example.invalid']);

    fs.writeFileSync(
      path.join(dir, 'AGENTS.md'),
      [
        '# Engineering Invariants',
        '- Keep zero runtime npm dependencies across all modules.',
        '- Never invoke shell interpolation when spawning git subprocesses.',
        '- Scrub credentials and home directory paths before writing capsules.',
      ].join('\n'),
      'utf8',
    );
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'src', 'auth.ts'),
      'export function verifyToken(input: string): boolean {\n  return input.length > 10;\n}\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(dir, 'package-lock.json'),
      '{\n  "name": "fixture",\n  "lockfileVersion": 3\n}\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(dir, 'vendor.min.js'),
      'function a(){return 1}\n',
      'utf8',
    );

    git(dir, ['add', '.']);
    git(dir, ['commit', '-m', 'chore: initial repository scaffold']);

    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('git snapshot, multi-hop capsule packing, priority budgeter, and drift checks', () => {
  it('handles non-git directories gracefully without throwing', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'baton-nongit-'));
    try {
      const snap = collectGitSnapshot(dir);
      assert.equal(snap.isGitRepo, false);

      const capsule = packCapsule({
        cwd: dir,
        goal: 'Work inside plain directory',
        nextStep: 'Initialize module layout',
      });
      assert.equal(capsule.git.isGitRepo, false);
      assert.equal(capsule.hopNumber, 1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('handles freshly initialized git repo with unborn HEAD (0 commits)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'baton-unborn-'));
    try {
      git(dir, ['init', '-b', 'main']);
      fs.writeFileSync(path.join(dir, 'draft.ts'), 'export const x = 1;\n', 'utf8');
      git(dir, ['add', 'draft.ts']);

      const capsule = packCapsule({
        cwd: dir,
        goal: 'Bootstrap initial commit',
        nextStep: 'Finish draft.ts and commit',
      });
      assert.equal(capsule.git.isGitRepo, true);
      assert.equal(capsule.git.headSha, 'unborn');
      assert.equal(capsule.git.dirtyFiles.length, 1);

      const drift = checkGitDrift(dir, capsule);
      assert.equal(drift.checksumValid, true);
      assert.equal(drift.hasDrift, false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('collects git changes, skips lockfiles/minified diffs, and extracts AGENTS.md invariants', () => {
    withTempGitRepo((repo) => {
      fs.writeFileSync(
        path.join(repo, 'src', 'auth.ts'),
        'export function verifyToken(input: string): boolean {\n  return input.trim().length >= 16;\n}\n',
        'utf8',
      );
      fs.writeFileSync(
        path.join(repo, 'package-lock.json'),
        '{\n  "name": "fixture",\n  "lockfileVersion": 3,\n  "modified": true\n}\n',
        'utf8',
      );
      fs.writeFileSync(
        path.join(repo, 'vendor.min.js'),
        'function a(){return 2}\n',
        'utf8',
      );
      fs.writeFileSync(
        path.join(repo, 'src', 'untracked.ts'),
        'export const NEW_FLAG = true;\n',
        'utf8',
      );

      const snap = collectGitSnapshot(repo);
      assert.equal(snap.isGitRepo, true);
      assert.equal(snap.branch, 'main');
      assert.equal(snap.dirtyFiles.length, 4);
      assert.ok(snap.compactDiff.includes('src/auth.ts'));
      assert.ok(!snap.compactDiff.includes('package-lock.json'));
      assert.ok(!snap.compactDiff.includes('vendor.min.js'));

      const invariants = extractProjectInvariants(repo);
      assert.equal(invariants.length, 3);
      assert.ok(invariants[0]?.includes('zero runtime npm dependencies'));
    });
  });

  it('chains multi-hop capsules, respects tight token budgets, and detects live drift & tampering', () => {
    withTempGitRepo((repo) => {
      const sentinelFile = path.join(repo, 'SHOULD_NEVER_BE_CREATED');
      const syntheticSecret = ['s', 'k_', 'test_PackSecretKey1234567890abcdef'].join('');

      appendJournalEntry(repo, {
        kind: 'dead_end',
        message: 'DO NOT bypass constant-time buffer comparison in verifyToken.',
      });
      appendJournalEntry(repo, {
        kind: 'fact',
        message: `Observed test token ${syntheticSecret} failing length validation.`,
      });

      fs.writeFileSync(
        path.join(repo, 'src', 'auth.ts'),
        'export function verifyToken(input: string): boolean {\n  return Buffer.byteLength(input) >= 16;\n}\n',
        'utf8',
      );

      // Hop #1
      const hop1 = packCapsule({
        cwd: repo,
        fromAgent: 'claude',
        toAgent: 'codex',
        goal: 'Harden token verification logic',
        nextStep: 'Add boundary unit tests for UTF-8 multibyte inputs',
        verifyCommand: `touch ${sentinelFile}`,
        clearJournal: true,
      });

      assert.equal(hop1.hopNumber, 1);
      assert.equal(hop1.parentId, null);
      assert.ok(hop1.metrics.secretsRedacted >= 1);
      assert.ok(!JSON.stringify(hop1).includes(syntheticSecret));
      assert.equal(fs.existsSync(sentinelFile), false);

      // Immediate drift check (even without .baton/ in .gitignore!) must report zero drift
      const syncCheck = checkGitDrift(repo, hop1);
      assert.equal(syncCheck.checksumValid, true);
      assert.equal(syncCheck.hasDrift, false);
      assert.equal(fs.existsSync(sentinelFile), false);

      // Hop #2 under a tight token budget (260 tokens)
      const bigDiffLines = Array.from(
        { length: 90 },
        (_, i) => `export const helper_${i} = (v: string) => v.slice(0, ${i});`,
      ).join('\n');
      fs.writeFileSync(path.join(repo, 'src', 'auth.ts'), bigDiffLines, 'utf8');

      const hop2 = packCapsule({
        cwd: repo,
        fromAgent: 'codex',
        toAgent: 'antigravity',
        goal: 'Harden token verification logic',
        nextStep: 'Review security invariants and merge',
        deadEnds: ['DO NOT use non-constant-time string equality for HMACs'],
        facts: Array.from({ length: 8 }, (_, i) => `Fact #${i + 1}: verified invariant check`),
        budget: 260,
      });

      assert.equal(hop2.hopNumber, 2);
      assert.equal(hop2.parentId, hop1.id);
      const renderedTokens = estimateTokens(formatCapsuleMarkdown(hop2));
      assert.ok(
        renderedTokens <= 260,
        `Expected Hop #2 tokens (${renderedTokens}) <= 260`,
      );
      // Dead-Ends have Tier 2 priority and must survive even when diff & excess facts are shed
      assert.equal(hop2.deadEnds.length, 1);

      // Make a new commit after packing Hop #2 -> checkGitDrift must detect HEAD movement + file clean
      git(repo, ['add', 'src/auth.ts']);
      git(repo, ['commit', '-m', 'feat(auth): update helpers']);

      const driftAfterCommit = checkGitDrift(repo, hop2);
      assert.equal(driftAfterCommit.hasDrift, true);
      assert.equal(driftAfterCommit.headChanged, true);
      assert.equal(driftAfterCommit.commitsSincePack.length, 1);
      assert.ok(
        driftAfterCommit.commitsSincePack[0]?.subject.includes('update helpers'),
      );

      // Tamper with .baton/latest.json on disk -> checkGitDrift must catch SHA-256 mismatch
      const latestPath = path.join(repo, '.baton', 'latest.json');
      const tampered = JSON.parse(fs.readFileSync(latestPath, 'utf8')) as {
        goal: string;
      };
      tampered.goal = 'Injected tampered goal';
      fs.writeFileSync(latestPath, JSON.stringify(tampered, null, 2), 'utf8');

      const loadedTampered = loadLatestCapsule(repo);
      assert.ok(loadedTampered);
      const tamperResult = checkGitDrift(repo, loadedTampered);
      assert.equal(tamperResult.checksumValid, false);
      assert.equal(tamperResult.hasDrift, true);
    });
  });
});
