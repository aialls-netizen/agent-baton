import * as assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { estimateTokens, trimToTokenBudget } from '../tokens.js';
import { redactSensitiveText } from '../redact/secrets.js';

describe('tokens: estimateTokens & trimToTokenBudget', () => {
  it('returns 0 for empty input and scales monotonically with text length', () => {
    assert.equal(estimateTokens(''), 0);
    const short = estimateTokens('Fix webhook signature check');
    const medium = estimateTokens(
      'Fix webhook signature check across concurrent HTTP workers and add replay tests.',
    );
    const long = estimateTokens(
      'Fix webhook signature check across concurrent HTTP workers and add replay tests.\n'.repeat(
        8,
      ),
    );
    assert.ok(short > 0 && short < medium);
    assert.ok(medium < long);
  });

  it('handles code diffs and CJK characters accurately', () => {
    const code = 'export function add(a: number, b: number): number { return a + b; }';
    const cjk = 'セッション引き継ぎカプセルのトークン予算を検証する';
    assert.ok(estimateTokens(code) >= 12);
    assert.ok(estimateTokens(cjk) >= 20);
  });

  it('returns text unchanged when already within token budget', () => {
    const sample = '## Goal\nKeep concurrent HMAC verification isolated per request.';
    const budget = estimateTokens(sample) + 10;
    assert.equal(trimToTokenBudget(sample, budget), sample);
  });

  it('enforces strict token ceiling and closes open fenced code blocks', () => {
    const fenced = [
      '## Compact Diff',
      '```diff',
      ...Array.from(
        { length: 60 },
        (_, idx) => `+const line_${idx} = computeDigest(payload_${idx});`,
      ),
      '```',
    ].join('\n');

    for (const budget of [45, 80, 140, 220]) {
      const trimmed = trimToTokenBudget(fenced, budget);
      const actual = estimateTokens(trimmed);
      assert.ok(
        actual <= budget,
        `Expected trimmed tokens (${actual}) <= budget (${budget})`,
      );
      const fenceCount = trimmed
        .split('\n')
        .filter((l) => l.trimStart().startsWith('```')).length;
      assert.equal(
        fenceCount % 2,
        0,
        'Expected open Markdown code fence to be closed automatically',
      );
    }
  });

  it('handles tiny and zero budgets gracefully', () => {
    assert.equal(trimToTokenBudget('Hello world', 0), '');
    assert.equal(trimToTokenBudget('Hello world', -5), '');
    const tiny = trimToTokenBudget(
      'A very long single line without line breaks that repeats many technical words for budget testing',
      6,
    );
    assert.ok(estimateTokens(tiny) <= 6);
  });
});

describe('redact: redactSensitiveText', () => {
  it('redacts dynamically constructed cloud, LLM, VCS, billing, and chat credentials', () => {
    const awsKey = ['AK', 'IA', 'IOSFODNN7EXAMPLE'].join('');
    const openaiKey = ['s', 'k-', 'proj-DemoSecretKey1234567890abcdef'].join('');
    const anthropicKey = [
      's',
      'k-',
      'ant-api03-DemoAnthropicKey1234567890abcd',
    ].join('');
    const githubPat = ['gh', 'p_', 'DemoGitHubToken1234567890abcdef'].join('');
    const stripeKey = ['s', 'k_live_', 'DemoStripeSecret1234567890abcd'].join('');
    const slackToken = ['xo', 'xb-', '123456789012-abcdefghijklmnop'].join('');

    const raw = [
      `aws=${awsKey}`,
      `openai=${openaiKey}`,
      `anthropic=${anthropicKey}`,
      `gh=${githubPat}`,
      `stripe=${stripeKey}`,
      `slack=${slackToken}`,
    ].join('\n');

    const result = redactSensitiveText(raw);
    assert.ok(result.redactions >= 6);
    assert.ok(!result.text.includes(awsKey));
    assert.ok(!result.text.includes(openaiKey));
    assert.ok(!result.text.includes(anthropicKey));
    assert.ok(!result.text.includes(githubPat));
    assert.ok(!result.text.includes(stripeKey));
    assert.ok(!result.text.includes(slackToken));
    assert.ok(result.text.includes('[REDACTED:AWS_KEY]'));
    assert.ok(result.text.includes('[REDACTED:OPENAI_KEY]'));
    assert.ok(result.text.includes('[REDACTED:ANTHROPIC_KEY]'));
    assert.ok(result.text.includes('[REDACTED:GITHUB_TOKEN]'));
    assert.ok(result.text.includes('[REDACTED:STRIPE_KEY]'));
    assert.ok(result.text.includes('[REDACTED:SLACK_TOKEN]'));
  });

  it('redacts PEM private keys, Bearer headers, DB URL passwords, and inline secret assignments', () => {
    const pemHeader = ['-----BE', 'GIN RSA PRI', 'VATE KEY-----'].join('');
    const pemFooter = ['-----E', 'ND RSA PRI', 'VATE KEY-----'].join('');
    const pemBlock = `${pemHeader}\nMIIEpAIBAAKCAQEA7demoPayloadBase64Line==\n${pemFooter}`;
    const dbUrl = 'postgres://app_user:UltraSecretDbPass42@db.internal.local:5432/prod';
    const bearer = 'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.demoPayloadSig';
    const inlineAssign = 'api_key="myCustomInternalSecret98765" and tokenBudget = 1200';

    const combined = [pemBlock, dbUrl, bearer, inlineAssign].join('\n');
    const scrubbed = redactSensitiveText(combined);

    assert.ok(scrubbed.text.includes('[REDACTED:PRIVATE_KEY]'));
    assert.ok(!scrubbed.text.includes('MIIEpAIBAAKCAQEA7demoPayloadBase64Line'));
    assert.ok(
      scrubbed.text.includes(
        'postgres://app_user:[REDACTED:URL_PASSWORD]@db.internal.local:5432/prod',
      ),
    );
    assert.ok(!scrubbed.text.includes('UltraSecretDbPass42'));
    assert.ok(scrubbed.text.includes('Authorization: Bearer [REDACTED:BEARER_TOKEN]'));
    assert.ok(scrubbed.text.includes('api_key="[REDACTED:SECRET]"'));
    // Must not clobber unrelated identifiers like tokenBudget
    assert.ok(scrubbed.text.includes('tokenBudget = 1200'));
  });

  it('normalizes macOS and Linux workstation home paths to ~/', () => {
    const macHomePath = [
      '',
      ['U', 's', 'e', 'r', 's'].join(''),
      'dev_account',
      'projects',
      'service',
      'src',
      'index.ts',
    ].join('/');
    const linuxHomePath = [
      '',
      ['h', 'o', 'm', 'e'].join(''),
      'ci_runner',
      'work',
      'repo',
      'main.ts',
    ].join('/');
    const bareHome = ['', ['U', 's', 'e', 'r', 's'].join(''), 'dev_account'].join('/');

    const raw = `Stack trace at ${macHomePath}:42 and ${linuxHomePath}:10 (cwd ${bareHome})`;
    const res = redactSensitiveText(raw);

    assert.equal(res.redactions, 3);
    assert.ok(!res.text.includes('dev_account'));
    assert.ok(!res.text.includes('ci_runner'));
    assert.ok(res.text.includes('~/projects/service/src/index.ts:42'));
    assert.ok(res.text.includes('~/work/repo/main.ts:10'));
    assert.ok(res.text.includes('(cwd ~)'));
  });
});
