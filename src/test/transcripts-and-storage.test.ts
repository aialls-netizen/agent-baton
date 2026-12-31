import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import {
  extractTranscriptHighlights,
  extractTranscriptReport,
} from '../transcripts/extract.js';
import {
  appendJournalEntry,
  clearJournal,
  computeCapsuleChecksum,
  listCapsules,
  loadCapsuleById,
  loadLatestCapsule,
  readJournal,
  saveCapsule,
  validateSafeId,
} from '../store/storage.js';
import { getDemoRelayChain } from '../demo/fixtures.js';

function withTempDir(fn: (dir: string) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'baton-test-store-'));
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('transcripts: JSONL and Markdown highlight extraction with scrubbing', () => {
  it('extracts prompts, errors, and takeaways from Claude/Codex JSONL while scrubbing secrets', () => {
    withTempDir((dir) => {
      const syntheticToken = ['gh', 'p_', 'TranscriptLeakToken1234567890abcd'].join('');
      const syntheticPath = [
        '',
        ['U', 's', 'e', 'r', 's'].join(''),
        'engineer1',
        'repo',
        'server.ts',
      ].join('/');

      const jsonlLines = [
        JSON.stringify({
          type: 'user',
          message: {
            role: 'user',
            content: `Fix intermittent 401 failure in ${syntheticPath}`,
          },
        }),
        JSON.stringify({
          type: 'assistant',
          message: {
            role: 'assistant',
            content: [
              {
                type: 'tool_result',
                is_error: true,
                content: `Error: upstream push rejected token ${syntheticToken} with status 429`,
              },
            ],
          },
        }),
        JSON.stringify({
          role: 'assistant',
          content:
            'Root cause identified: shared digest buffer across async stream handlers.',
        }),
      ];

      const logPath = path.join(dir, 'session.jsonl');
      fs.writeFileSync(logPath, `${jsonlLines.join('\n')}\n`, 'utf8');

      const report = extractTranscriptReport(logPath, 6);
      assert.equal(report.highlights.length, 3);
      assert.ok(report.redactions >= 2);
      const joined = report.highlights.join('\n');
      assert.ok(!joined.includes(syntheticToken));
      assert.ok(!joined.includes('engineer1'));
      assert.ok(joined.includes('~/repo/server.ts'));
      assert.ok(joined.includes('[REDACTED:GITHUB_TOKEN]'));
      assert.ok(report.highlights.some((h) => h.startsWith('Prompt:')));
      assert.ok(report.highlights.some((h) => h.startsWith('Error:')));
      assert.ok(report.highlights.some((h) => h.startsWith('Takeaway:')));
    });
  });

  it('extracts highlights from plain Markdown session logs', () => {
    withTempDir((dir) => {
      const secretKey = ['s', 'k-', 'proj-MarkdownSecretKey1234567890abcd'].join('');
      const mdContent = [
        '# Session Notes',
        'User: Investigate memory spike in worker pool',
        `Error: Worker crashed with API key ${secretKey} on retry`,
        'Decision: Bound queue depth to 1,024 in-flight jobs',
      ].join('\n');

      const mdPath = path.join(dir, 'notes.md');
      fs.writeFileSync(mdPath, mdContent, 'utf8');

      const highlights = extractTranscriptHighlights(mdPath, 5);
      assert.equal(highlights.length, 3);
      assert.ok(!highlights.join('\n').includes(secretKey));
      assert.ok(highlights.join('\n').includes('[REDACTED:OPENAI_KEY]'));
    });
  });
});

describe('storage: journal persistence, path containment, and checksum integrity', () => {
  it('persists scrubbed journal entries and supports clearing', () => {
    withTempDir((dir) => {
      const rawKey = ['wh', 'sec_', 'JournalSecretKey1234567890abcdef'].join('');
      const entry = appendJournalEntry(dir, {
        kind: 'dead_end',
        message: `Do not hardcode ${rawKey} in fixture config`,
        agent: 'claude',
      });

      assert.ok(!entry.message.includes(rawKey));
      assert.ok(entry.message.includes('[REDACTED:STRIPE_KEY]'));

      const rawDisk = fs.readFileSync(
        path.join(dir, '.baton', 'journal.jsonl'),
        'utf8',
      );
      assert.ok(!rawDisk.includes(rawKey));

      const entries = readJournal(dir);
      assert.equal(entries.length, 1);
      assert.equal(entries[0]?.kind, 'dead_end');

      clearJournal(dir);
      assert.deepEqual(readJournal(dir), []);
    });
  });

  it('rejects path traversal IDs and symlinked .baton directories', () => {
    for (const unsafeId of [
      '../escape',
      '../../etc/passwd',
      'nested/id',
      'nested\\id',
      '.hidden',
      '',
    ]) {
      assert.throws(() => validateSafeId(unsafeId), /Invalid capsule identifier/);
    }

    withTempDir((dir) => {
      assert.throws(
        () => loadCapsuleById(dir, '../outside'),
        /Invalid capsule identifier/,
      );

      // Symlink escape guard
      const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baton-outside-'));
      try {
        const symlinkBaton = path.join(dir, '.baton');
        fs.symlinkSync(outsideDir, symlinkBaton);

        assert.throws(
          () =>
            appendJournalEntry(dir, {
              kind: 'fact',
              message: 'Should refuse symlinked .baton',
            }),
          /Security violation: refusing to follow symbolic link/,
        );
      } finally {
        fs.rmSync(outsideDir, { recursive: true, force: true });
      }
    });
  });

  it('saves, lists, and verifies deterministic SHA-256 capsule checksums', () => {
    withTempDir((dir) => {
      const chain = getDemoRelayChain();
      for (const cap of chain) {
        assert.equal(computeCapsuleChecksum(cap), cap.checksum);
        saveCapsule(dir, cap);
      }

      const latest = loadLatestCapsule(dir);
      assert.equal(latest?.id, chain[2]?.id);

      const hop1 = loadCapsuleById(dir, chain[0]!.id);
      assert.equal(hop1?.hopNumber, 1);

      const listed = listCapsules(dir);
      assert.equal(listed.length, 3);
      assert.deepEqual(
        listed.map((c) => c.hopNumber),
        [1, 2, 3],
      );
    });
  });
});
