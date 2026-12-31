import type { BatonCapsule } from '../types.js';
import { estimateTokens } from '../tokens.js';
import { redactSensitiveText } from '../redact/secrets.js';
import { formatCapsuleMarkdown } from '../capsule/format.js';
import { computeCapsuleChecksum } from '../store/storage.js';

function finalizeDemoCapsule(
  draft: Omit<BatonCapsule, 'checksum' | 'metrics'> & {
    tokenBudget: number;
    rawInputTokens: number;
    secretsRedacted: number;
    redactedCategories: string[];
  },
): BatonCapsule {
  const placeholder: BatonCapsule = {
    schemaVersion: draft.schemaVersion,
    id: draft.id,
    parentId: draft.parentId,
    hopNumber: draft.hopNumber,
    createdAt: draft.createdAt,
    fromAgent: draft.fromAgent,
    toAgent: draft.toAgent,
    ...(draft.handoffReason ? { handoffReason: draft.handoffReason } : {}),
    goal: draft.goal,
    nextStep: draft.nextStep,
    verifyCommand: draft.verifyCommand,
    facts: draft.facts,
    decisions: draft.decisions,
    deadEnds: draft.deadEnds,
    todos: draft.todos,
    projectInvariants: draft.projectInvariants,
    transcriptHighlights: draft.transcriptHighlights,
    git: draft.git,
    metrics: {
      tokenBudget: draft.tokenBudget,
      rawInputTokens: draft.rawInputTokens,
      capsuleTokens: 0,
      compressionPercent: 0,
      secretsRedacted: draft.secretsRedacted,
      redactedCategories: draft.redactedCategories,
      filesTouched: draft.git.dirtyFiles.length,
      deadEndsPreserved: draft.deadEnds.length,
    },
    checksum: '',
  };

  const md = formatCapsuleMarkdown(placeholder);
  const capsuleTokens = estimateTokens(md);
  const compressionPercent = Number(
    (
      ((draft.rawInputTokens - capsuleTokens) / draft.rawInputTokens) *
      100
    ).toFixed(1),
  );

  placeholder.metrics.capsuleTokens = capsuleTokens;
  placeholder.metrics.compressionPercent = compressionPercent;
  placeholder.checksum = computeCapsuleChecksum(placeholder);
  return placeholder;
}

/**
 * Built-in 3-hop cross-agent relay chain demonstrating realistic rate-limit handoff,
 * dead-end preservation, dynamic secret scrubbing, and token compression.
 */
export function getDemoRelayChain(): BatonCapsule[] {
  // Construct synthetic credentials dynamically at runtime and scrub through redactSensitiveText
  const syntheticWebhookSecret = [
    'wh',
    'sec_',
    'DemoSigningSecret9876543210abcdef',
  ].join('');
  const syntheticVcsToken = [
    'gh',
    'p_',
    'DemoRelayToken1234567890abcdefghij',
  ].join('');

  const rawHighlight1 = redactSensitiveText(
    `Prompt: Reproduce intermittent 401 HMAC signature failures on burst traffic using WEBHOOK_SECRET=${syntheticWebhookSecret}`,
  );
  const rawHighlight2 = redactSensitiveText(
    `Error: Replay harness push failed with 429 rate_limit_exceeded (auth header token ${syntheticVcsToken}) after 48,600 context tokens`,
  );

  const hop1Redactions = rawHighlight1.redactions + rawHighlight2.redactions;
  const hop1Categories = Array.from(
    new Set([...rawHighlight1.categories, ...rawHighlight2.categories]),
  );

  const hop1 = finalizeDemoCapsule({
    schemaVersion: '1.0',
    id: 'hop-001-7f3a9c12',
    parentId: null,
    hopNumber: 1,
    createdAt: '2026-05-14T09:18:42.000Z',
    fromAgent: 'claude',
    toAgent: 'codex',
    handoffReason: 'rate_limit',
    goal: 'Eliminate intermittent 401 HMAC signature failures during concurrent webhook bursts without weakening replay protection.',
    nextStep:
      'Refactor src/webhooks/nonce-store.ts to commit nonce reservation atomically AFTER per-request HMAC digest verification succeeds, then add burst concurrency tests.',
    verifyCommand: 'npm test -- src/test/webhooks-concurrency.test.ts',
    facts: [
      'Reproduced under 32-worker parallel burst: shared module-level scratch buffer in src/webhooks/verify.ts corrupts HMAC-SHA256 digests when chunked TCP streams interleave.',
      'src/webhooks/nonce-store.ts currently writes delivery nonces to the TTL map before raw body stream completion, causing valid retries on connection reset to fail with 401.',
    ],
    decisions: [
      'Keep strict 300-second timestamp tolerance and switch to per-request crypto.createHmac instances paired with post-digest atomic compare-and-set nonce reservation.',
    ],
    deadEnds: [
      'DO NOT re-serialize parsed JSON via JSON.stringify(req.body) for signature checks — key ordering and whitespace drift invalidate legitimate nested webhook signatures.',
      'DO NOT widen clock-skew window from 300s to 900s — parallel bursts still fail within 12ms and widening degrades replay defense.',
    ],
    todos: [
      'Finish atomic compareAndReserveNonce(id, ttlMs) in src/webhooks/nonce-store.ts',
      'Add 6 parallel burst + replay boundary tests in src/test/webhooks-concurrency.test.ts',
    ],
    projectInvariants: [
      'Zero runtime npm dependencies — use node:crypto timingSafeEqual and built-in primitives only.',
      'Never log raw webhook signing keys or delivery bearer headers in error payloads.',
      'All signature comparisons must remain constant-time with explicit buffer length checks.',
    ],
    transcriptHighlights: [
      rawHighlight1.text,
      rawHighlight2.text,
      'Takeaway: Isolated per-request HMAC creation in verify.ts; hit Claude session rate limit right before finalizing atomic nonce reservation.',
    ],
    git: {
      isGitRepo: true,
      branch: 'fix/webhook-hmac-race',
      headSha: 'a41d9e2',
      headFullSha: 'a41d9e28c0b34f91e77c1209ab834510f891cc21',
      headSubject: 'repro: add 32-worker parallel webhook burst harness',
      dirtyFiles: [
        {
          path: 'src/webhooks/verify.ts',
          status: 'M',
          staged: false,
          additions: 24,
          deletions: 15,
        },
        {
          path: 'src/webhooks/nonce-store.ts',
          status: 'M',
          staged: false,
          additions: 11,
          deletions: 6,
        },
      ],
      recentCommits: [
        {
          sha: 'a41d9e2',
          subject: 'repro: add 32-worker parallel webhook burst harness',
        },
        {
          sha: '6c90b14',
          subject: 'feat(webhooks): enforce 300s timestamp replay window',
        },
        {
          sha: '19e4f08',
          subject: 'refactor(http): stream raw request chunks without buffering middleware',
        },
      ],
      diffSummary: '2 dirty files (+35 / -21)',
      compactDiff: [
        'diff --git a/src/webhooks/verify.ts b/src/webhooks/verify.ts',
        '--- a/src/webhooks/verify.ts',
        '+++ b/src/webhooks/verify.ts',
        '@@ -14,15 +14,22 @@ export async function verifyWebhookRequest(req: IncomingMessage, secret: Buffer)',
        '-const sharedDigestScratch = Buffer.allocUnsafe(32);',
        '-export function computeSignature(chunks: Buffer[], secret: Buffer): Buffer {',
        '-  const hmac = createHmac("sha256", secret);',
        '-  for (const chunk of chunks) hmac.update(chunk);',
        '-  sharedDigestScratch.set(hmac.digest());',
        '-  return sharedDigestScratch;',
        '+export function computeSignature(rawBody: Buffer, secret: Buffer): Buffer {',
        '+  return createHmac("sha256", secret).update(rawBody).digest();',
        ' }',
        '@@ -34,8 +41,10 @@ export async function verifyWebhookRequest(req: IncomingMessage, secret: Buffer)',
        '-  if (!nonceStore.markSeen(deliveryId, 300_000)) {',
        '-    return { ok: false, reason: "replay_detected" };',
        '-  }',
        '   const rawBody = await readRawBodyWithLimit(req, 1_048_576);',
        '   const actual = computeSignature(rawBody, secret);',
        '+  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {',
        '+    return { ok: false, reason: "signature_mismatch" };',
        '+  }',
        '+  // NEXT: atomic compareAndReserveNonce(deliveryId, 300_000) after digest match',
      ].join('\n'),
    },
    tokenBudget: 1200,
    rawInputTokens: 48600,
    secretsRedacted: hop1Redactions,
    redactedCategories: hop1Categories,
  });

  const hop2 = finalizeDemoCapsule({
    schemaVersion: '1.0',
    id: 'hop-002-4b8e2d90',
    parentId: hop1.id,
    hopNumber: 2,
    createdAt: '2026-05-14T09:31:15.000Z',
    fromAgent: 'codex',
    toAgent: 'antigravity',
    handoffReason: 'specialist_review',
    goal: hop1.goal,
    nextStep:
      'Audit constant-time buffer bounds, update docs/webhooks-security.md with atomic replay semantics, and run final release verification.',
    verifyCommand: 'npm run typecheck && npm test',
    facts: [
      ...hop1.facts,
      'Implemented atomic compareAndReserveNonce(deliveryId, nowMs, 300_000) with deterministic TTL eviction in src/webhooks/nonce-store.ts.',
      'Added 6 concurrency & replay-boundary tests (64 parallel workers, duplicate delivery race, truncated stream retry, clock-skew edge) — 50/50 runs green.',
    ],
    decisions: [
      ...hop1.decisions,
      'Cap nonce store capacity at 50,000 active IDs with oldest-expiry pruning to bound memory under adversarial traffic spikes.',
    ],
    deadEnds: [...hop1.deadEnds],
    todos: [
      'Document post-verification nonce reservation order in docs/webhooks-security.md',
      'Verify final git diff and release checklist',
    ],
    projectInvariants: [...hop1.projectInvariants],
    transcriptHighlights: [
      'Prompt: Resume from .baton/latest.md (Hop #1) and complete atomic nonce reservation + 6 concurrency tests without repeating Dead-Ends.',
      'Takeaway: Skipped both Dead-Ends immediately; implemented compareAndReserveNonce and verified 6/6 concurrency tests passing in 140ms.',
    ],
    git: {
      isGitRepo: true,
      branch: 'fix/webhook-hmac-race',
      headSha: 'c83f10b',
      headFullSha: 'c83f10b72d11a0843c92be0512a7e4490d113a72',
      headSubject: 'fix(webhooks): isolate per-request HMAC and atomic post-verify nonce lock',
      dirtyFiles: [
        {
          path: 'src/test/webhooks-concurrency.test.ts',
          status: 'A',
          staged: true,
          additions: 118,
          deletions: 0,
        },
        {
          path: 'src/webhooks/nonce-store.ts',
          status: 'M',
          staged: true,
          additions: 39,
          deletions: 8,
        },
      ],
      recentCommits: [
        {
          sha: 'c83f10b',
          subject: 'fix(webhooks): isolate per-request HMAC and atomic post-verify nonce lock',
        },
        ...hop1.git.recentCommits.slice(0, 2),
      ],
      diffSummary: '2 dirty files (+157 / -8)',
      compactDiff: [
        'diff --git a/src/webhooks/nonce-store.ts b/src/webhooks/nonce-store.ts',
        '--- a/src/webhooks/nonce-store.ts',
        '+++ b/src/webhooks/nonce-store.ts',
        '@@ -18,9 +18,21 @@ export class NonceReplayStore {',
        '+  compareAndReserveNonce(deliveryId: string, ttlMs = 300_000, now = Date.now()): boolean {',
        '+    this.evictExpired(now);',
        '+    const expiry = this.entries.get(deliveryId);',
        '+    if (expiry !== undefined && expiry > now) {',
        '+      return false;',
        '+    }',
        '+    this.entries.set(deliveryId, now + ttlMs);',
        '+    return true;',
        '+  }',
      ].join('\n'),
    },
    tokenBudget: 1200,
    rawInputTokens: 31400,
    secretsRedacted: 0,
    redactedCategories: [],
  });

  const hop3 = finalizeDemoCapsule({
    schemaVersion: '1.0',
    id: 'hop-003-9d1c5e44',
    parentId: hop2.id,
    hopNumber: 3,
    createdAt: '2026-05-14T09:42:08.000Z',
    fromAgent: 'antigravity',
    toAgent: 'claude',
    handoffReason: 'merge_ready',
    goal: hop1.goal,
    nextStep:
      'Branch fix/webhook-hmac-race is verified, clean, and ready to merge into main.',
    verifyCommand: 'npm run typecheck && npm test',
    facts: [
      ...hop2.facts,
      'Verified timingSafeEqual buffer length guard against malformed hex headers and documented replay guarantees in docs/webhooks-security.md.',
      'Full typecheck and 42/42 unit + concurrency tests pass with clean working tree.',
    ],
    decisions: [...hop2.decisions],
    deadEnds: [...hop1.deadEnds],
    todos: [],
    projectInvariants: [...hop1.projectInvariants],
    transcriptHighlights: [
      'Prompt: Perform final security review on Hop #2 diff, update docs/webhooks-security.md, and confirm merge readiness.',
      'Takeaway: Confirmed zero timing leaks, zero secret exposure, and 100% passing suite. Ready to merge.',
    ],
    git: {
      isGitRepo: true,
      branch: 'fix/webhook-hmac-race',
      headSha: 'f09e6a1',
      headFullSha: 'f09e6a149b8201dd74ac2190fe3847120ab44219',
      headSubject: 'docs(webhooks): document post-digest atomic nonce replay window',
      dirtyFiles: [],
      recentCommits: [
        {
          sha: 'f09e6a1',
          subject: 'docs(webhooks): document post-digest atomic nonce replay window',
        },
        {
          sha: 'e12b7c4',
          subject: 'test(webhooks): add 64-worker concurrent burst & malformed hex suite',
        },
        ...hop2.git.recentCommits.slice(0, 2),
      ],
      diffSummary: 'clean working tree',
      compactDiff: '',
    },
    tokenBudget: 1200,
    rawInputTokens: 22400,
    secretsRedacted: 0,
    redactedCategories: [],
  });

  return [hop1, hop2, hop3];
}
