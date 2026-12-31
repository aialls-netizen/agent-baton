import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import { getDemoRelayChain } from '../demo/fixtures.js';
import {
  renderCheckView,
  renderDemoView,
  renderHistoryView,
  renderPackView,
  renderResumeView,
} from '../render/terminal.js';
import { renderTimelineHtml } from '../render/html.js';
import { renderRelayCardSvg } from '../render/svg.js';
import {
  installSkill,
  loadBundledSkillMarkdown,
  SKILL_INSTALL_TARGETS,
} from '../skill/install.js';
import { formatResumePrompt } from '../capsule/format.js';
import { AGENT_TARGETS, type BatonCapsule, type DriftCheckResult } from '../types.js';

describe('terminal renderer: ANSI color & NO_COLOR safety', () => {
  it('emits zero ANSI escape codes when NO_COLOR is set', () => {
    const chain = getDemoRelayChain();
    const hop1 = chain[0]!;
    const mockDrift: DriftCheckResult = {
      capsuleId: hop1.id,
      hopNumber: 1,
      checkedAt: '2026-05-14T09:20:00.000Z',
      checksumValid: true,
      expectedChecksum: hop1.checksum,
      actualChecksum: hop1.checksum,
      hasDrift: false,
      branchChanged: false,
      savedBranch: hop1.git.branch,
      currentBranch: hop1.git.branch,
      headChanged: false,
      savedHeadSha: hop1.git.headSha,
      currentHeadSha: hop1.git.headSha,
      commitsSincePack: [],
      fileChanges: [],
      summary: 'Workspace in sync.',
    };

    const prevNoColor = process.env['NO_COLOR'];
    process.env['NO_COLOR'] = '1';
    try {
      const outputs = [
        renderPackView(hop1, { color: true }),
        renderResumeView(hop1, 'Prompt body', { color: true, drift: mockDrift }),
        renderCheckView(mockDrift, { color: true }),
        renderHistoryView(chain, { color: true }),
        renderDemoView(chain, { color: true }),
      ];
      for (const out of outputs) {
        assert.equal(
          out.includes('\x1b['),
          false,
          'Expected zero ANSI sequences when NO_COLOR is set',
        );
      }
    } finally {
      if (prevNoColor === undefined) {
        delete process.env['NO_COLOR'];
      } else {
        process.env['NO_COLOR'] = prevNoColor;
      }
    }
  });
});

describe('HTML renderer: zero-CDN & strict XSS escaping', () => {
  it('produces a zero-CDN interactive dashboard with Hop tabs and KPI cards', () => {
    const chain = getDemoRelayChain();
    const html = renderTimelineHtml(chain);

    assert.ok(html.startsWith('<!DOCTYPE html>'));
    assert.equal(/https?:\/\//i.test(html), false, 'HTML must be 100% zero-CDN');
    assert.ok(html.includes('Content-Security-Policy'));
    assert.ok(html.includes('Hop #1'));
    assert.ok(html.includes('Hop #2'));
    assert.ok(html.includes('Hop #3'));
    assert.ok(html.includes('Copy Resume Prompt'));
  });

  it('strictly escapes XSS breakout vectors across all capsule fields', () => {
    const base = getDemoRelayChain()[0]!;
    const xssPayload =
      '</textarea></script><script>alert("xss")</script><img src=x onerror=alert(1)>';
    const hostile: BatonCapsule = {
      ...base,
      goal: `Goal ${xssPayload}`,
      nextStep: `Next ${xssPayload}`,
      verifyCommand: `echo "${xssPayload}"`,
      deadEnds: [`DeadEnd ${xssPayload}`],
      facts: [`Fact ${xssPayload}`],
      decisions: [`Decision ${xssPayload}`],
      git: {
        ...base.git,
        branch: `feat/${xssPayload}`,
        compactDiff: `+const x = '${xssPayload}';`,
      },
    };

    const html = renderTimelineHtml([hostile]);
    assert.equal(html.includes('<script>alert("xss")</script>'), false);
    assert.equal(html.includes('<img src=x onerror=alert(1)>'), false);
    assert.ok(html.includes('&lt;/textarea&gt;&lt;/script&gt;'));
  });
});

describe('SVG renderer: 860x400 bounds & zero text/rect overlap verification', () => {
  it('renders valid 860x400 SVG with all elements strictly bounded and non-overlapping', () => {
    const svg = renderRelayCardSvg(getDemoRelayChain());

    assert.ok(svg.includes('width="860"'));
    assert.ok(svg.includes('height="400"'));
    assert.ok(svg.includes('viewBox="0 0 860 400"'));
    const withoutSvgXmlns = svg.replace(
      'xmlns="http://www.w3.org/2000/svg"',
      '',
    );
    assert.equal(/https?:\/\//i.test(withoutSvgXmlns), false);
    assert.equal(
      /&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;)[a-zA-Z]+;/.test(svg),
      false,
      'SVG must use strict XML entities only (no HTML-only entities like &bull;)',
    );

    // Verify every <rect> fits strictly within 860x400
    const rectRe = /<rect\s+([^>]+)\/>/g;
    let rectMatch: RegExpExecArray | null;
    let rectCount = 0;
    while ((rectMatch = rectRe.exec(svg)) !== null) {
      rectCount += 1;
      const attrs = rectMatch[1] ?? '';
      const x = Number(/x="([0-9.]+)"/.exec(attrs)?.[1] ?? 0);
      const y = Number(/y="([0-9.]+)"/.exec(attrs)?.[1] ?? 0);
      const w = Number(/width="([0-9.]+)"/.exec(attrs)?.[1] ?? 0);
      const h = Number(/height="([0-9.]+)"/.exec(attrs)?.[1] ?? 0);

      assert.ok(x >= 0 && y >= 0, `Rect negative coordinate (${x}, ${y})`);
      assert.ok(
        x + w <= 860 && y + h <= 400,
        `Rect exceeds 860x400 canvas: x=${x}, y=${y}, w=${w}, h=${h}`,
      );
    }
    assert.ok(rectCount >= 10);

    // Parse every <text> element and compute conservative bounding box to verify zero overlap or clipping
    interface TextBox {
      label: string;
      left: number;
      right: number;
      top: number;
      bottom: number;
    }
    const textBoxes: TextBox[] = [];
    const textRe = /<text\s+([^>]+)>([\s\S]*?)<\/text>/g;
    let textMatch: RegExpExecArray | null;

    while ((textMatch = textRe.exec(svg)) !== null) {
      const attrs = textMatch[1] ?? '';
      const rawContent = (textMatch[2] ?? '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&bull;/g, '*');

      const x = Number(/x="([0-9.]+)"/.exec(attrs)?.[1] ?? 0);
      const y = Number(/y="([0-9.]+)"/.exec(attrs)?.[1] ?? 0);
      const fontSize = Number(/font-size="([0-9.]+)"/.exec(attrs)?.[1] ?? 12);
      const anchor = /text-anchor="([^"]+)"/.exec(attrs)?.[1] ?? 'start';

      const approxWidth = rawContent.length * fontSize * 0.58;
      const left =
        anchor === 'middle'
          ? x - approxWidth / 2
          : anchor === 'end'
            ? x - approxWidth
            : x;
      const right = left + approxWidth;
      const top = y - fontSize * 0.82;
      const bottom = y + fontSize * 0.22;

      assert.ok(
        left >= 4 && right <= 856 && top >= 4 && bottom <= 396,
        `Text "${rawContent}" clipped near canvas boundary: [${left.toFixed(1)}, ${top.toFixed(1)}]..[${right.toFixed(1)}, ${bottom.toFixed(1)}]`,
      );

      textBoxes.push({ label: rawContent, left, right, top, bottom });
    }

    assert.ok(textBoxes.length >= 25);

    for (let i = 0; i < textBoxes.length; i += 1) {
      for (let j = i + 1; j < textBoxes.length; j += 1) {
        const a = textBoxes[i]!;
        const b = textBoxes[j]!;
        const horizOverlap = a.left < b.right && a.right > b.left;
        const vertOverlap = a.top < b.bottom && a.bottom > b.top;
        assert.equal(
          horizOverlap && vertOverlap,
          false,
          `SVG text overlap detected between "${a.label}" and "${b.label}"`,
        );
      }
    }
  });
});

describe('skill loader & installer', () => {
  it('loads bundled SKILL.md and installs across claude, codex, antigravity, and cursor', () => {
    const md = loadBundledSkillMarkdown();
    assert.ok(md.includes('name: agent-baton'));
    assert.ok(md.includes('agent-baton pack'));

    const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'baton-skill-ws-'));
    const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'baton-skill-home-'));
    try {
      for (const target of SKILL_INSTALL_TARGETS) {
        const wsRes = installSkill({ target, cwd: wsDir, global: false });
        assert.equal(wsRes.scope, 'workspace');
        assert.equal(fs.existsSync(wsRes.installedPath), true);
        assert.ok(wsRes.installedPath.startsWith(wsDir));

        const globalRes = installSkill({
          target,
          cwd: wsDir,
          global: true,
          homeDir: fakeHome,
        });
        assert.equal(globalRes.scope, 'global');
        assert.equal(fs.existsSync(globalRes.installedPath), true);
        assert.ok(globalRes.installedPath.startsWith(fakeHome));
      }
    } finally {
      fs.rmSync(wsDir, { recursive: true, force: true });
      fs.rmSync(fakeHome, { recursive: true, force: true });
    }
  });

  it('formats agent-specific resume prompts and drift alerts for all 6 AgentTargets', () => {
    const hop = getDemoRelayChain()[0]!;
    const driftAlert: DriftCheckResult = {
      capsuleId: hop.id,
      hopNumber: hop.hopNumber,
      checkedAt: '2026-05-14T10:00:00.000Z',
      checksumValid: false,
      expectedChecksum: hop.checksum,
      actualChecksum: '0000000000000000',
      hasDrift: true,
      branchChanged: true,
      savedBranch: 'fix/webhook-hmac-race',
      currentBranch: 'main',
      headChanged: true,
      savedHeadSha: 'a41d9e2',
      currentHeadSha: 'ff11223',
      commitsSincePack: [{ sha: 'ff11223', subject: 'hotfix: adjust config' }],
      fileChanges: [{ path: 'src/webhooks/verify.ts', change: 'cleaned' }],
      summary: 'Drift detected.',
    };

    for (const target of AGENT_TARGETS) {
      const prompt = formatResumePrompt(hop, target, driftAlert);
      assert.ok(prompt.includes(`resume target: ${target}`));
      assert.ok(prompt.includes('Live Workspace Drift Alert'));
      assert.ok(prompt.includes('Launch hint'));
    }

    // Empty and 1-hop SVG cards also render valid XML
    const emptySvg = renderRelayCardSvg([]);
    assert.ok(emptySvg.includes('No relay hops recorded yet'));
    const singleSvg = renderRelayCardSvg([
      {
        ...hop,
        goal: 'XML special <tags> & "quotes" \'apostrophes\'',
        nextStep: 'Check <escape> & "safety"',
      },
    ]);
    assert.ok(singleSvg.includes('&lt;escape&gt;'));
  });
});
