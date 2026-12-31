import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { BatonCapsule, JournalEntry, JournalKind } from '../types.js';
import { redactSensitiveText } from '../redact/secrets.js';
import { formatCapsuleMarkdown } from '../capsule/format.js';

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export interface AppendJournalInput {
  kind: JournalKind;
  message: string;
  agent?: string;
  timestamp?: string;
}

export interface SavedCapsulePaths {
  capsulePath: string;
  latestJsonPath: string;
  latestMdPath: string;
}

export function validateSafeId(id: string): string {
  if (!id || !SAFE_ID_RE.test(id) || id.includes('..')) {
    throw new Error(
      `Invalid capsule identifier "${id}": path traversal and unsafe characters are forbidden.`,
    );
  }
  return id;
}

function assertNotSymlink(targetPath: string): void {
  if (fs.existsSync(targetPath)) {
    const stat = fs.lstatSync(targetPath);
    if (stat.isSymbolicLink()) {
      throw new Error(
        `Security violation: refusing to follow symbolic link inside .baton store (${path.basename(targetPath)}).`,
      );
    }
  }
}

function resolveStoreLayout(
  cwd: string,
  createIfMissing: boolean,
): {
  rootDir: string;
  batonDir: string;
  runsDir: string;
} {
  const rootDir = path.resolve(cwd);
  const batonDir = path.resolve(rootDir, '.baton');
  if (!batonDir.startsWith(rootDir + path.sep)) {
    throw new Error('Security violation: .baton path escaped workspace root.');
  }

  assertNotSymlink(batonDir);
  if (createIfMissing && !fs.existsSync(batonDir)) {
    fs.mkdirSync(batonDir, { recursive: true, mode: 0o700 });
  }

  const runsDir = path.resolve(batonDir, 'runs');
  if (!runsDir.startsWith(batonDir + path.sep)) {
    throw new Error('Security violation: runs path escaped .baton root.');
  }

  if (fs.existsSync(batonDir)) {
    assertNotSymlink(runsDir);
    if (createIfMissing && !fs.existsSync(runsDir)) {
      fs.mkdirSync(runsDir, { recursive: true, mode: 0o700 });
    }
  }

  return { rootDir, batonDir, runsDir };
}

function resolveContainedFile(baseDir: string, fileName: string): string {
  if (
    !fileName ||
    fileName.includes('/') ||
    fileName.includes('\\') ||
    fileName.includes('\0') ||
    fileName === '.' ||
    fileName === '..' ||
    fileName.includes('..')
  ) {
    throw new Error(`Security violation: unsafe filename "${fileName}".`);
  }

  const resolved = path.resolve(baseDir, fileName);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error(
      `Security violation: resolved path escaped containment directory.`,
    );
  }
  assertNotSymlink(resolved);
  return resolved;
}

function writeFileAtomic(targetPath: string, content: string): void {
  const dir = path.dirname(targetPath);
  const base = path.basename(targetPath);
  const nonce = crypto.randomBytes(4).toString('hex');
  const tempPath = resolveContainedFile(
    dir,
    `.tmp-${base}-${process.pid}-${nonce}`,
  );
  fs.writeFileSync(tempPath, content, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tempPath, targetPath);
}

function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  const record = value as Record<string, unknown>;
  const sortedKeys = Object.keys(record)
    .filter((k) => record[k] !== undefined)
    .sort();
  const out: Record<string, unknown> = {};
  for (const key of sortedKeys) {
    out[key] = canonicalizeValue(record[key]);
  }
  return out;
}

/**
 * Computes deterministic SHA-256 hex digest over canonical capsule fields (excluding `checksum`).
 */
export function computeCapsuleChecksum(
  capsule: Omit<BatonCapsule, 'checksum'> | BatonCapsule,
): string {
  const copy: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(capsule)) {
    if (key !== 'checksum' && val !== undefined) {
      copy[key] = val;
    }
  }
  const canonicalJson = JSON.stringify(canonicalizeValue(copy));
  return crypto
    .createHash('sha256')
    .update(canonicalJson, 'utf8')
    .digest('hex');
}

export function appendJournalEntry(
  cwd: string,
  input: AppendJournalInput,
): JournalEntry {
  const trimmed = input.message.trim();
  if (!trimmed) {
    throw new Error('Journal entry message cannot be empty.');
  }

  const { batonDir } = resolveStoreLayout(cwd, true);
  const journalPath = resolveContainedFile(batonDir, 'journal.jsonl');

  const scrubbedMessage = redactSensitiveText(trimmed).text;
  const scrubbedAgent = input.agent
    ? redactSensitiveText(input.agent.trim()).text
    : undefined;

  const entry: JournalEntry = {
    id: `jrn-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`,
    timestamp: input.timestamp ?? new Date().toISOString(),
    kind: input.kind,
    message: scrubbedMessage,
    ...(scrubbedAgent ? { agent: scrubbedAgent } : {}),
  };

  fs.appendFileSync(journalPath, `${JSON.stringify(entry)}\n`, {
    encoding: 'utf8',
    mode: 0o600,
  });

  return entry;
}

export function readJournal(cwd: string): JournalEntry[] {
  const { batonDir } = resolveStoreLayout(cwd, false);
  if (!fs.existsSync(batonDir)) {
    return [];
  }
  const journalPath = resolveContainedFile(batonDir, 'journal.jsonl');
  if (!fs.existsSync(journalPath)) {
    return [];
  }

  const raw = fs.readFileSync(journalPath, 'utf8');
  const entries: JournalEntry[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    try {
      const parsed = JSON.parse(trimmed) as Partial<JournalEntry>;
      if (
        typeof parsed.id === 'string' &&
        typeof parsed.timestamp === 'string' &&
        typeof parsed.kind === 'string' &&
        typeof parsed.message === 'string'
      ) {
        entries.push({
          id: parsed.id,
          timestamp: parsed.timestamp,
          kind: parsed.kind,
          message: parsed.message,
          ...(typeof parsed.agent === 'string' ? { agent: parsed.agent } : {}),
        });
      }
    } catch {
      // Skip malformed partial lines
    }
  }
  return entries;
}

export function clearJournal(cwd: string): void {
  const { batonDir } = resolveStoreLayout(cwd, false);
  if (!fs.existsSync(batonDir)) {
    return;
  }
  const journalPath = resolveContainedFile(batonDir, 'journal.jsonl');
  if (fs.existsSync(journalPath)) {
    fs.unlinkSync(journalPath);
  }
}

export function saveCapsule(
  cwd: string,
  capsule: BatonCapsule,
  markdown?: string,
): SavedCapsulePaths {
  const safeId = validateSafeId(capsule.id);
  const { batonDir, runsDir } = resolveStoreLayout(cwd, true);

  const capsulePath = resolveContainedFile(runsDir, `${safeId}.json`);
  const latestJsonPath = resolveContainedFile(batonDir, 'latest.json');
  const latestMdPath = resolveContainedFile(batonDir, 'latest.md');

  const serialized = `${JSON.stringify(capsule, null, 2)}\n`;
  const md = markdown ?? formatCapsuleMarkdown(capsule);

  writeFileAtomic(capsulePath, serialized);
  writeFileAtomic(latestJsonPath, serialized);
  writeFileAtomic(latestMdPath, md);

  return { capsulePath, latestJsonPath, latestMdPath };
}

export function loadLatestCapsule(cwd: string): BatonCapsule | null {
  const { batonDir } = resolveStoreLayout(cwd, false);
  if (!fs.existsSync(batonDir)) {
    return null;
  }
  const latestJsonPath = resolveContainedFile(batonDir, 'latest.json');
  if (!fs.existsSync(latestJsonPath)) {
    return null;
  }
  const content = fs.readFileSync(latestJsonPath, 'utf8');
  return JSON.parse(content) as BatonCapsule;
}

export function loadCapsuleById(cwd: string, id: string): BatonCapsule | null {
  const safeId = validateSafeId(id);
  const { runsDir } = resolveStoreLayout(cwd, false);
  if (!fs.existsSync(runsDir)) {
    return null;
  }
  const capsulePath = resolveContainedFile(runsDir, `${safeId}.json`);
  if (!fs.existsSync(capsulePath)) {
    return null;
  }
  const content = fs.readFileSync(capsulePath, 'utf8');
  return JSON.parse(content) as BatonCapsule;
}

export function listCapsules(cwd: string): BatonCapsule[] {
  const { runsDir } = resolveStoreLayout(cwd, false);
  if (!fs.existsSync(runsDir)) {
    return [];
  }

  const files = fs
    .readdirSync(runsDir)
    .filter((f) => f.endsWith('.json') && !f.startsWith('.tmp-'));

  const capsules: BatonCapsule[] = [];
  for (const file of files) {
    const filePath = resolveContainedFile(runsDir, file);
    try {
      const parsed = JSON.parse(
        fs.readFileSync(filePath, 'utf8'),
      ) as BatonCapsule;
      if (parsed && typeof parsed.id === 'string') {
        capsules.push(parsed);
      }
    } catch {
      // Skip malformed files
    }
  }

  capsules.sort((a, b) => {
    if (a.hopNumber !== b.hopNumber) {
      return a.hopNumber - b.hopNumber;
    }
    return a.createdAt.localeCompare(b.createdAt);
  });

  return capsules;
}
