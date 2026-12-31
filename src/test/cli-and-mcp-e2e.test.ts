import * as assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PACKAGE_VERSION } from '../types.js';
import { processMcpJsonRpcLine } from '../mcp/server.js';

const CLI_PATH = fileURLToPath(new URL('../cli.js', import.meta.url));

function runCliProcess(
  args: string[],
  cwd: string,
): { stdout: string; status: number } {
  try {
    const stdout = execFileSync(process.execPath, [CLI_PATH, ...args], {
      cwd,
      encoding: 'utf8',
      shell: false,
      env: { ...process.env, NO_COLOR: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { stdout, status: 0 };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return {
      stdout: `${e.stdout ?? ''}${e.stderr ?? ''}`,
      status: e.status ?? 1,
    };
  }
}

function initTempGitRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'baton-e2e-'));
  execFileSync('git', ['init', '-b', 'feat/relay-e2e'], {
    cwd: dir,
    shell: false,
    stdio: 'ignore',
  });
  execFileSync('git', ['config', 'user.name', 'e2e-bot'], {
    cwd: dir,
    shell: false,
    stdio: 'ignore',
  });
  execFileSync('git', ['config', 'user.email', 'e2e-bot@example.invalid'], {
    cwd: dir,
    shell: false,
    stdio: 'ignore',
  });
  fs.writeFileSync(path.join(dir, 'index.ts'), 'export const v = 1;\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: dir, shell: false, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init: base commit'], {
    cwd: dir,
    shell: false,
    stdio: 'ignore',
  });
  return dir;
}

describe('CLI E2E: child-process commands, exports, and drift workflow', () => {
  it('runs --version, --help, and --demo with HTML/SVG exports', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'baton-demo-e2e-'));
    try {
      const ver = runCliProcess(['--version'], tmp);
      assert.equal(ver.status, 0);
      assert.equal(ver.stdout.trim(), PACKAGE_VERSION);

      const help = runCliProcess(['--help'], tmp);
      assert.equal(help.status, 0);
      assert.ok(help.stdout.includes('agent-baton'));

      const htmlOut = path.join(tmp, 'demo-timeline.html');
      const svgOut = path.join(tmp, 'demo-card.svg');
      const demo = runCliProcess(
        ['--demo', '--html', htmlOut, '--svg', svgOut, '--json'],
        tmp,
      );
      assert.equal(demo.status, 0);
      const parsed = JSON.parse(demo.stdout) as {
        hops: number;
        htmlPath: string;
        svgPath: string;
      };
      assert.equal(parsed.hops, 3);
      assert.equal(fs.existsSync(htmlOut), true);
      assert.equal(fs.existsSync(svgOut), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('executes full log -> pack -> check -> resume -> drift -> history -> skill CLI flow', () => {
    const repo = initTempGitRepo();
    try {
      const dynamicKey = ['gh', 'p_', 'CliE2eSyntheticSecret1234567890abcd'].join('');
      const neverTouchPath = path.join(repo, 'NEVER_EXECUTED_MARKER');

      // Shorthand & standard log commands
      assert.equal(
        runCliProcess(
          ['dead-end', 'DO NOT rewrite parser with backtracking regex'],
          repo,
        ).status,
        0,
      );
      assert.equal(
        runCliProcess(
          ['log', 'fact', `Scrubbed token test ${dynamicKey}`],
          repo,
        ).status,
        0,
      );

      fs.writeFileSync(
        path.join(repo, 'index.ts'),
        'export const v = 2;\nexport const ready = true;\n',
        'utf8',
      );

      const packRes = runCliProcess(
        [
          'pack',
          '--from',
          'claude',
          '--to',
          'codex',
          '--goal',
          'Ship zero-dep relay bridge',
          '--next',
          'Verify E2E resume output',
          '--verify',
          `touch ${neverTouchPath}`,
          '--json',
        ],
        repo,
      );
      assert.equal(packRes.status, 0);
      assert.ok(!packRes.stdout.includes(dynamicKey));
      const packed = JSON.parse(packRes.stdout) as {
        id: string;
        hopNumber: number;
        metrics: { secretsRedacted: number };
      };
      assert.equal(packed.hopNumber, 1);
      assert.ok(packed.metrics.secretsRedacted >= 1);

      // Live check right after packing
      const checkClean = runCliProcess(['check', '--strict', '--json'], repo);
      assert.equal(checkClean.status, 0);
      const driftClean = JSON.parse(checkClean.stdout) as {
        hasDrift: boolean;
        checksumValid: boolean;
      };
      assert.equal(driftClean.hasDrift, false);
      assert.equal(driftClean.checksumValid, true);

      // Resume formatted for cursor
      const resumeRes = runCliProcess(
        ['resume', '--to', 'cursor', '--json'],
        repo,
      );
      assert.equal(resumeRes.status, 0);
      const resumed = JSON.parse(resumeRes.stdout) as {
        targetAgent: string;
        prompt: string;
      };
      assert.equal(resumed.targetAgent, 'cursor');
      assert.ok(resumed.prompt.includes('Cursor'));
      assert.equal(
        fs.existsSync(neverTouchPath),
        false,
        'verifyCommand must NEVER be auto-executed',
      );

      // Modify workspace after packing -> check --strict must return exit code 1
      fs.writeFileSync(path.join(repo, 'extra.ts'), 'export const drift = 1;\n', 'utf8');
      const checkDirty = runCliProcess(['check', '--strict', '--json'], repo);
      assert.equal(checkDirty.status, 1);
      const driftDirty = JSON.parse(checkDirty.stdout) as { hasDrift: boolean };
      assert.equal(driftDirty.hasDrift, true);

      // History export
      const histHtml = path.join(repo, 'out', 'history.html');
      const histSvg = path.join(repo, 'out', 'history.svg');
      const histRes = runCliProcess(
        ['history', '--html', histHtml, '--svg', histSvg, '--json'],
        repo,
      );
      assert.equal(histRes.status, 0);
      assert.equal(fs.existsSync(histHtml), true);
      assert.equal(fs.existsSync(histSvg), true);

      // Skill print & install
      const skillPrint = runCliProcess(['skill', '--print'], repo);
      assert.equal(skillPrint.status, 0);
      assert.ok(skillPrint.stdout.includes('agent-baton'));

      const skillInstall = runCliProcess(
        ['skill', '--install', 'claude', '--json'],
        repo,
      );
      assert.equal(skillInstall.status, 0);
      assert.equal(
        fs.existsSync(path.join(repo, '.claude', 'skills', 'agent-baton', 'SKILL.md')),
        true,
      );
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe('MCP stdio E2E: real child-process NDJSON JSON-RPC 2.0 server', () => {
  it('speaks strict NDJSON JSON-RPC 2.0 with zero stdout pollution across all 4 tools', async () => {
    const repo = initTempGitRepo();
    try {
      const mcpSecret = ['s', 'k-', 'proj-McpStdioSecretKey1234567890abcdef'].join('');

      const child = spawn(process.execPath, [CLI_PATH, 'mcp', '--cwd', repo], {
        cwd: repo,
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
      });

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      child.stdout.on('data', (chunk: Buffer) => stdoutChunks.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));

      const requests = [
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-11-25',
            capabilities: {},
            clientInfo: { name: 'e2e-test-client', version: '1.0.0' },
          },
        },
        {
          jsonrpc: '2.0',
          method: 'notifications/initialized',
        },
        {
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/list',
          params: {},
        },
        {
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: {
            name: 'baton_log',
            arguments: {
              kind: 'dead_end',
              message: `Never expose ${mcpSecret} in debug headers`,
              agent: 'claude',
            },
          },
        },
        {
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: {
            name: 'baton_pack',
            arguments: {
              fromAgent: 'claude',
              toAgent: 'antigravity',
              goal: 'Verify MCP stdio handoff',
              nextStep: 'Inspect baton_resume payload',
              budget: 900,
            },
          },
        },
        {
          jsonrpc: '2.0',
          id: 5,
          method: 'tools/call',
          params: {
            name: 'baton_resume',
            arguments: {
              toAgent: 'antigravity',
            },
          },
        },
        {
          jsonrpc: '2.0',
          id: 6,
          method: 'tools/call',
          params: {
            name: 'baton_history',
            arguments: { limit: 5 },
          },
        },
      ];

      for (const msg of requests) {
        child.stdin.write(`${JSON.stringify(msg)}\n`);
      }
      child.stdin.end();

      const exitCode = await new Promise<number | null>((resolve, reject) => {
        child.on('error', reject);
        child.on('close', (code) => resolve(code));
      });

      assert.equal(exitCode, 0, `Stderr: ${Buffer.concat(stderrChunks).toString('utf8')}`);

      const fullStdout = Buffer.concat(stdoutChunks).toString('utf8');
      assert.ok(!fullStdout.includes(mcpSecret), 'Raw secret must never appear on MCP stdout');

      const lines = fullStdout
        .split('\n')
        .filter((line) => line.trim().length > 0);

      // 6 requests had `id` (notification must NOT produce a stdout line!)
      assert.equal(lines.length, 6);

      const responses = lines.map(
        (line) =>
          JSON.parse(line) as {
            jsonrpc: string;
            id: number;
            result?: Record<string, unknown>;
            error?: unknown;
          },
      );

      for (const resp of responses) {
        assert.equal(resp.jsonrpc, '2.0');
        assert.equal(resp.error, undefined);
      }

      // Check initialize negotiation
      assert.equal(responses[0]?.result?.['protocolVersion'], '2025-11-25');

      // Check tools/list exposes all 4 tools
      const listedTools = (
        responses[1]?.result?.['tools'] as Array<{ name: string }>
      ).map((t) => t.name);
      assert.deepEqual(listedTools, [
        'baton_log',
        'baton_pack',
        'baton_resume',
        'baton_history',
      ]);

      // Check baton_resume payload
      const resumeContent = (
        responses[4]?.result?.['content'] as Array<{ text: string }>
      )[0]!.text;
      const resumePayload = JSON.parse(resumeContent) as {
        ok: boolean;
        hopNumber: number;
        targetAgent: string;
        drift: { hasDrift: boolean; checksumValid: boolean };
        prompt: string;
      };
      assert.equal(resumePayload.ok, true);
      assert.equal(resumePayload.hopNumber, 1);
      assert.equal(resumePayload.targetAgent, 'antigravity');
      assert.equal(resumePayload.drift.hasDrift, false);
      assert.equal(resumePayload.drift.checksumValid, true);
      assert.ok(resumePayload.prompt.includes('[REDACTED:OPENAI_KEY]'));

      // Check baton_history payload
      const historyContent = (
        responses[5]?.result?.['content'] as Array<{ text: string }>
      )[0]!.text;
      const historyPayload = JSON.parse(historyContent) as {
        ok: boolean;
        totalHops: number;
      };
      assert.equal(historyPayload.ok, true);
      assert.equal(historyPayload.totalHops, 1);
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  it('handles JSON-RPC parse errors, unknown methods, and 2024-11-05 protocol negotiation', () => {
    const parseErr = processMcpJsonRpcLine('{broken json');
    assert.equal(parseErr?.error?.code, -32700);

    const unknownMethod = processMcpJsonRpcLine(
      JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'unknown/method' }),
    );
    assert.equal(unknownMethod?.error?.code, -32601);

    const init2024 = processMcpJsonRpcLine(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 100,
        method: 'initialize',
        params: { protocolVersion: '2024-11-05' },
      }),
    );
    assert.equal(
      (init2024?.result as Record<string, unknown>)?.['protocolVersion'],
      '2024-11-05',
    );
  });
});
