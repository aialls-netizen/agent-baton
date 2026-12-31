import type { BatonCapsule } from '../types.js';
import { formatResumePrompt, getAgentLaunchHint } from '../capsule/format.js';

export interface HtmlRenderOptions {
  title?: string;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/`/g, '&#96;');
}

function renderDiffLinesHtml(compactDiff: string): string {
  if (!compactDiff) {
    return '<div class="empty-note">Clean working tree — no uncommitted diff hunks in this hop.</div>';
  }
  const rendered = compactDiff.split('\n').map((line) => {
    let cls = 'diff-ctx';
    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git')) {
      cls = 'diff-hdr';
    } else if (line.startsWith('@@')) {
      cls = 'diff-hunk';
    } else if (line.startsWith('+')) {
      cls = 'diff-add';
    } else if (line.startsWith('-')) {
      cls = 'diff-del';
    }
    return `<span class="diff-line ${cls}">${escapeHtml(line)}</span>`;
  });
  return `<pre class="diff-pre"><code>${rendered.join('\n')}</code></pre>`;
}

function renderBulletList(items: readonly string[], emptyLabel: string, itemClass = ''): string {
  if (items.length === 0) {
    return `<p class="empty-note">${escapeHtml(emptyLabel)}</p>`;
  }
  const clsAttr = itemClass ? ` class="${itemClass}"` : '';
  return `<ul class="item-list">${items.map((item) => `<li${clsAttr}>${escapeHtml(item)}</li>`).join('')}</ul>`;
}

/**
 * Self-contained, zero-CDN, strictly XSS-escaped dark-mode Interactive Relay Timeline HTML Dashboard.
 */
export function renderTimelineHtml(
  capsules: BatonCapsule[],
  options?: HtmlRenderOptions,
): string {
  const pageTitle = options?.title ?? 'agent-baton — Interactive Session Relay Timeline';
  const totalRaw = capsules.reduce((s, c) => s + c.metrics.rawInputTokens, 0);
  const totalBaton = capsules.reduce((s, c) => s + c.metrics.capsuleTokens, 0);
  const compressionPct =
    totalRaw > 0
      ? (((totalRaw - totalBaton) / totalRaw) * 100).toFixed(1)
      : '0.0';

  const uniqueDeadEnds = new Set<string>();
  const uniqueFiles = new Set<string>();
  let totalSecretsScrubbed = 0;

  for (const cap of capsules) {
    for (const de of cap.deadEnds) {
      uniqueDeadEnds.add(de);
    }
    for (const f of cap.git.dirtyFiles) {
      uniqueFiles.add(f.path);
    }
    totalSecretsScrubbed += cap.metrics.secretsRedacted;
  }

  const tabsHtml = capsules
    .map((cap, idx) => {
      const active = idx === 0 ? ' active' : '';
      const selected = idx === 0 ? 'true' : 'false';
      const reasonBadge = cap.handoffReason
        ? `<span class="tab-reason">${escapeHtml(cap.handoffReason)}</span>`
        : '';
      return `<button type="button" role="tab" class="hop-tab${active}" aria-selected="${selected}" data-hop-target="hop-panel-${idx}">
        <span class="tab-hop">Hop #${cap.hopNumber}</span>
        <span class="tab-route">${escapeHtml(cap.fromAgent)} &rarr; ${escapeHtml(cap.toAgent)}</span>
        ${reasonBadge}
      </button>`;
    })
    .join('\n');

  const panelsHtml = capsules
    .map((cap, idx) => {
      const hiddenAttr = idx === 0 ? '' : ' hidden';
      const hint = getAgentLaunchHint(cap.toAgent);
      const resumePrompt = formatResumePrompt(cap, cap.toAgent);
      const budgetPct = Math.min(
        100,
        Math.round((cap.metrics.capsuleTokens / Math.max(1, cap.metrics.tokenBudget)) * 100),
      );
      const gitRef = cap.git.isGitRepo
        ? `${cap.git.branch}@${cap.git.headSha}`
        : 'non-git';

      const filesHtml =
        cap.git.dirtyFiles.length === 0
          ? '<p class="empty-note">Clean working tree (0 uncommitted files).</p>'
          : `<ul class="file-list">${cap.git.dirtyFiles
              .map(
                (df) =>
                  `<li><span class="file-status">${escapeHtml(df.status)}</span> <code>${escapeHtml(df.path)}</code> <span class="stat-add">+${df.additions}</span> <span class="stat-del">-${df.deletions}</span></li>`,
              )
              .join('')}</ul>`;

      return `<section id="hop-panel-${idx}" role="tabpanel" class="hop-panel"${hiddenAttr}>
        <div class="panel-topbar">
          <div class="meta-badges">
            <span class="badge badge-route">Hop #${cap.hopNumber}: ${escapeHtml(cap.fromAgent)} &rarr; ${escapeHtml(cap.toAgent)}</span>
            <span class="badge badge-git">${escapeHtml(gitRef)}</span>
            <span class="badge badge-tokens">${cap.metrics.capsuleTokens.toLocaleString()} / ${cap.metrics.tokenBudget.toLocaleString()} tok (${budgetPct}%)</span>
            <span class="badge badge-sha" title="SHA-256: ${escapeHtml(cap.checksum)}">SHA-256: ${escapeHtml(cap.checksum.slice(0, 12))}...</span>
          </div>
          <div class="copy-wrap">
            <textarea class="resume-prompt-data" hidden readonly>${escapeHtml(resumePrompt)}</textarea>
            <button type="button" class="copy-btn" data-copy-hop="${idx}">Copy Resume Prompt (${escapeHtml(hint.displayName)})</button>
          </div>
        </div>

        <div class="hero-grid">
          <div class="card card-goal">
            <h3>Mission Goal</h3>
            <p>${escapeHtml(cap.goal)}</p>
          </div>
          <div class="card card-next">
            <h3>Immediate Next Step</h3>
            <p>${escapeHtml(cap.nextStep)}</p>
            ${
              cap.verifyCommand
                ? `<div class="verify-box"><span class="verify-label">Suggested Verify (manual):</span> <code>${escapeHtml(cap.verifyCommand)}</code></div>`
                : ''
            }
          </div>
        </div>

        <div class="details-grid">
          <div class="card card-deadends">
            <h3>Do NOT Repeat — Dead-Ends (${cap.deadEnds.length})</h3>
            ${renderBulletList(cap.deadEnds, 'No dead-ends recorded in this hop.', 'deadend-item')}
          </div>
          <div class="card card-facts">
            <h3>Verified Facts (${cap.facts.length})</h3>
            ${renderBulletList(cap.facts, 'No facts recorded yet.', 'fact-item')}
          </div>
          <div class="card card-decisions">
            <h3>Decisions Locked In (${cap.decisions.length})</h3>
            ${renderBulletList(cap.decisions, 'No explicit architectural decisions locked in.', 'decision-item')}
          </div>
          <div class="card card-files">
            <h3>Touched Files &amp; Git Context (${cap.git.dirtyFiles.length})</h3>
            ${filesHtml}
            ${
              cap.projectInvariants.length > 0
                ? `<h4 class="subhead">Project Invariants</h4>${renderBulletList(cap.projectInvariants, '')}`
                : ''
            }
          </div>
        </div>

        ${
          cap.transcriptHighlights.length > 0
            ? `<div class="card card-transcript">
                <h3>Scrubbed Transcript Highlights (${cap.transcriptHighlights.length})</h3>
                ${renderBulletList(cap.transcriptHighlights, '')}
              </div>`
            : ''
        }

        <details class="diff-details"${cap.git.compactDiff ? ' open' : ''}>
          <summary>Compact Diff Hunks (${escapeHtml(cap.git.diffSummary)})</summary>
          ${renderDiffLinesHtml(cap.git.compactDiff)}
        </details>
      </section>`;
    })
    .join('\n');

  const emptyState =
    capsules.length === 0
      ? '<div class="card"><p class="empty-note">No relay capsules recorded yet. Run <code>agent-baton pack</code> to create Hop #1.</p></div>'
      : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';" />
  <title>${escapeHtml(pageTitle)}</title>
  <style>
    :root {
      --bg: #0b0f19;
      --panel: #111827;
      --card: #161f32;
      --border: #24324d;
      --text: #e2e8f0;
      --muted: #94a3b8;
      --accent: #38bdf8;
      --green: #34d399;
      --amber: #fbbf24;
      --red: #f87171;
      --purple: #a78bfa;
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      --sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 28px 20px 56px;
      background: var(--bg);
      color: var(--text);
      font-family: var(--sans);
      line-height: 1.55;
    }
    .container { max-width: 1160px; margin: 0 auto; }
    header {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      margin-bottom: 22px;
    }
    .brand { display: flex; align-items: center; gap: 12px; }
    .pill {
      background: #172554;
      color: #60a5fa;
      border: 1px solid #3b82f6;
      padding: 4px 12px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 700;
      letter-spacing: 0.06em;
    }
    h1 { font-size: 21px; margin: 0; font-weight: 700; }
    .subtitle { color: var(--muted); font-size: 13px; }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 14px;
      margin-bottom: 22px;
    }
    .kpi-card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 16px 18px;
    }
    .kpi-label {
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.08em;
      color: var(--muted);
      margin-bottom: 6px;
    }
    .kpi-value { font-size: 26px; font-weight: 700; font-family: var(--mono); }
    .kpi-sub { font-size: 12px; color: var(--muted); margin-top: 4px; }
    .val-green { color: var(--green); }
    .val-amber { color: var(--amber); }
    .val-accent { color: var(--accent); }
    .val-purple { color: var(--purple); }
    .tabs-bar {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      margin-bottom: 18px;
      border-bottom: 1px solid var(--border);
      padding-bottom: 14px;
    }
    .hop-tab {
      background: var(--panel);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 10px 16px;
      cursor: pointer;
      display: flex;
      align-items: center;
      gap: 10px;
      font-family: var(--sans);
      font-size: 13px;
      transition: border-color 0.15s, background 0.15s;
    }
    .hop-tab:hover { border-color: var(--accent); }
    .hop-tab.active {
      background: #172554;
      border-color: #38bdf8;
      box-shadow: 0 0 0 1px rgba(56, 189, 248, 0.35);
    }
    .tab-hop { font-weight: 700; color: var(--accent); font-family: var(--mono); }
    .tab-route { font-weight: 600; }
    .tab-reason {
      font-size: 11px;
      background: rgba(255, 255, 255, 0.07);
      padding: 2px 8px;
      border-radius: 999px;
      color: var(--muted);
    }
    .panel-topbar {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 12px 16px;
      margin-bottom: 16px;
    }
    .meta-badges { display: flex; flex-wrap: wrap; gap: 8px; }
    .badge {
      font-family: var(--mono);
      font-size: 12px;
      padding: 4px 10px;
      border-radius: 6px;
      background: var(--card);
      border: 1px solid var(--border);
    }
    .badge-route { color: var(--accent); font-weight: 600; }
    .badge-git { color: var(--purple); }
    .badge-tokens { color: var(--green); }
    .badge-sha { color: var(--muted); }
    .copy-btn {
      background: #0284c7;
      color: #ffffff;
      border: none;
      border-radius: 8px;
      padding: 9px 16px;
      font-weight: 600;
      font-size: 13px;
      cursor: pointer;
    }
    .copy-btn:hover { background: #0369a1; }
    .copy-btn.copied { background: #059669; }
    .hero-grid, .details-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(340px, 1fr));
      gap: 14px;
      margin-bottom: 14px;
    }
    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 16px 18px;
    }
    .card h3 {
      margin: 0 0 10px;
      font-size: 13px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--muted);
    }
    .card p { margin: 0; font-size: 14px; }
    .card-deadends { border-left: 4px solid var(--red); }
    .card-deadends h3 { color: var(--red); }
    .card-facts { border-left: 4px solid var(--green); }
    .card-facts h3 { color: var(--green); }
    .card-decisions { border-left: 4px solid var(--accent); }
    .card-decisions h3 { color: var(--accent); }
    .card-next { border-left: 4px solid var(--amber); }
    .card-next h3 { color: var(--amber); }
    .card-transcript { margin-bottom: 14px; }
    .verify-box {
      margin-top: 12px;
      padding: 8px 10px;
      background: var(--panel);
      border-radius: 8px;
      font-size: 12px;
    }
    .verify-label { color: var(--muted); margin-right: 6px; }
    code { font-family: var(--mono); font-size: 12.5px; }
    .item-list, .file-list { margin: 0; padding-left: 18px; font-size: 13.5px; }
    .item-list li, .file-list li { margin-bottom: 7px; }
    .file-list { list-style: none; padding-left: 0; }
    .file-status {
      display: inline-block;
      min-width: 24px;
      text-align: center;
      font-family: var(--mono);
      font-size: 11px;
      padding: 1px 5px;
      border-radius: 4px;
      background: rgba(56, 189, 248, 0.15);
      color: var(--accent);
      margin-right: 6px;
    }
    .stat-add { color: var(--green); font-family: var(--mono); font-size: 12px; margin-left: 6px; }
    .stat-del { color: var(--red); font-family: var(--mono); font-size: 12px; margin-left: 4px; }
    .subhead { margin: 14px 0 8px; font-size: 12px; text-transform: uppercase; color: var(--muted); }
    .empty-note { color: var(--muted); font-size: 13px; font-style: italic; }
    .diff-details {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 12px 16px;
    }
    .diff-details summary {
      cursor: pointer;
      font-weight: 600;
      font-size: 13.5px;
      color: var(--accent);
    }
    .diff-pre {
      margin: 12px 0 0;
      padding: 12px;
      background: #070a12;
      border-radius: 8px;
      overflow-x: auto;
      font-family: var(--mono);
      font-size: 12px;
      line-height: 1.5;
    }
    .diff-line { display: block; white-space: pre; }
    .diff-hdr { color: #93c5fd; font-weight: 600; }
    .diff-hunk { color: #c084fc; }
    .diff-add { color: #6ee7b7; background: rgba(16, 185, 129, 0.1); }
    .diff-del { color: #fca5a5; background: rgba(239, 68, 68, 0.1); }
    .diff-ctx { color: #cbd5e1; }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <div class="brand">
        <span class="pill">AGENT-BATON</span>
        <div>
          <h1>Session Handoff Relay Timeline</h1>
          <div class="subtitle">100% local, secret-scrubbed, token-budgeted cross-agent capsules</div>
        </div>
      </div>
      <div class="subtitle">${capsules.length} Relay Hop${capsules.length === 1 ? '' : 's'} &bull; Zero External Assets</div>
    </header>

    <section class="kpi-grid" aria-label="Relay summary metrics">
      <div class="kpi-card">
        <div class="kpi-label">Context Compression</div>
        <div class="kpi-value val-green">${escapeHtml(compressionPct)}%</div>
        <div class="kpi-sub">${totalRaw.toLocaleString()} raw &rarr; ${totalBaton.toLocaleString()} baton tok</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Dead-Ends Preserved</div>
        <div class="kpi-value val-amber">${uniqueDeadEnds.size}</div>
        <div class="kpi-sub">Failed paths blocked from repetition</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Secrets Scrubbed</div>
        <div class="kpi-value val-accent">${totalSecretsScrubbed}</div>
        <div class="kpi-sub">Keys, passwords &amp; home paths redacted</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Files Touched</div>
        <div class="kpi-value val-purple">${uniqueFiles.size}</div>
        <div class="kpi-sub">Tracked across ${capsules.length} relay hop${capsules.length === 1 ? '' : 's'}</div>
      </div>
    </section>

    ${emptyState}
    ${capsules.length > 0 ? `<nav class="tabs-bar" role="tablist" aria-label="Relay hops">${tabsHtml}</nav>` : ''}
    ${panelsHtml}
  </div>

  <script>
    (function () {
      var tabs = document.querySelectorAll('.hop-tab');
      var panels = document.querySelectorAll('.hop-panel');
      tabs.forEach(function (tab) {
        tab.addEventListener('click', function () {
          var targetId = tab.getAttribute('data-hop-target');
          tabs.forEach(function (t) {
            var active = t === tab;
            t.classList.toggle('active', active);
            t.setAttribute('aria-selected', active ? 'true' : 'false');
          });
          panels.forEach(function (panel) {
            if (panel.id === targetId) {
              panel.removeAttribute('hidden');
            } else {
              panel.setAttribute('hidden', '');
            }
          });
        });
      });

      var copyButtons = document.querySelectorAll('.copy-btn');
      copyButtons.forEach(function (btn) {
        var originalLabel = btn.textContent || 'Copy Resume Prompt';
        btn.addEventListener('click', function () {
          var wrap = btn.parentElement;
          var source = wrap ? wrap.querySelector('.resume-prompt-data') : null;
          var text = source ? source.value : '';
          if (!text) return;
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(function () {
              btn.textContent = 'Copied to Clipboard!';
              btn.classList.add('copied');
              setTimeout(function () {
                btn.textContent = originalLabel;
                btn.classList.remove('copied');
              }, 1800);
            });
          }
        });
      });
    })();
  </script>
</body>
</html>
`;
}
