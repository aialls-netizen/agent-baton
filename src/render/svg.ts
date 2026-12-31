import type { BatonCapsule } from '../types.js';

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function truncateSvgText(value: string, maxChars: number): string {
  const clean = value.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) {
    return clean;
  }
  return `${clean.slice(0, Math.max(1, maxChars - 3)).trimEnd()}...`;
}

/**
 * Self-contained dark-theme 860x400 SVG Relay Card with mathematically bounded
 * coordinates and strict truncation so text and boxes never overlap or clip.
 */
export function renderRelayCardSvg(capsules: BatonCapsule[]): string {
  const visible = capsules.slice(-3);
  const totalRaw = capsules.reduce((s, c) => s + c.metrics.rawInputTokens, 0);
  const totalBaton = capsules.reduce((s, c) => s + c.metrics.capsuleTokens, 0);
  const compressionPct =
    totalRaw > 0
      ? `${(((totalRaw - totalBaton) / totalRaw) * 100).toFixed(1)}%`
      : '0.0%';

  const uniqueDeadEnds = new Set<string>();
  let totalSecrets = 0;
  for (const cap of capsules) {
    for (const de of cap.deadEnds) {
      uniqueDeadEnds.add(de);
    }
    totalSecrets += cap.metrics.secretsRedacted;
  }

  const kpis = [
    {
      x: 28,
      label: 'CONTEXT COMPRESSION',
      value: compressionPct,
      color: '#34d399',
    },
    {
      x: 233,
      label: 'RELAY HOPS',
      value: `${capsules.length} Hop${capsules.length === 1 ? '' : 's'}`,
      color: '#38bdf8',
    },
    {
      x: 438,
      label: 'DEAD-ENDS BLOCKED',
      value: `${uniqueDeadEnds.size} Path${uniqueDeadEnds.size === 1 ? '' : 's'}`,
      color: '#fbbf24',
    },
    {
      x: 643,
      label: 'SECRETS SCRUBBED',
      value: `${totalSecrets} Redacted`,
      color: '#a78bfa',
    },
  ];

  const kpiSvg = kpis
    .map(
      (k) => `
  <rect x="${k.x}" y="68" width="189" height="68" rx="10" fill="#111827" stroke="#24324d" stroke-width="1" />
  <text x="${k.x + 16}" y="90" fill="#94a3b8" font-family="system-ui, -apple-system, sans-serif" font-size="10" font-weight="600">${escapeXml(k.label)}</text>
  <text x="${k.x + 16}" y="120" fill="${k.color}" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="20" font-weight="700">${escapeXml(truncateSvgText(k.value, 14))}</text>`,
    )
    .join('');

  const cardPositions = [28, 304, 580];
  const hopCardsSvg: string[] = [];

  if (visible.length === 0) {
    hopCardsSvg.push(`
  <rect x="28" y="154" width="804" height="178" rx="12" fill="#111827" stroke="#24324d" stroke-width="1" />
  <text x="430" y="248" text-anchor="middle" fill="#94a3b8" font-family="system-ui, -apple-system, sans-serif" font-size="14">No relay hops recorded yet — run agent-baton pack to initialize Hop #1</text>`);
  } else {
    visible.forEach((cap, idx) => {
      const cx = cardPositions[idx] ?? 28;
      const routeTitle = truncateSvgText(
        `HOP #${cap.hopNumber}: ${cap.fromAgent} -> ${cap.toAgent}`,
        26,
      );
      const branchMeta = truncateSvgText(
        `${cap.git.branch}@${cap.git.headSha} | ${cap.metrics.capsuleTokens} tok`,
        29,
      );
      const stepWords = cap.nextStep.replace(/\s+/g, ' ').trim();
      const line1 = truncateSvgText(stepWords.slice(0, 28), 28);
      const remainder = stepWords.slice(line1.replace(/\.\.\.$/, '').length).trim();
      const line2 = remainder
        ? truncateSvgText(remainder, 28)
        : truncateSvgText(`Goal: ${cap.goal}`, 28);
      const statsLine = truncateSvgText(
        `${cap.facts.length} facts | ${cap.deadEnds.length} dead-ends`,
        29,
      );
      const badgeLabel = truncateSvgText(
        cap.handoffReason ? cap.handoffReason.toUpperCase() : 'CHECKPOINT',
        18,
      );

      hopCardsSvg.push(`
  <rect x="${cx}" y="154" width="252" height="178" rx="12" fill="#141d2f" stroke="#2b3b5c" stroke-width="1.2" />
  <text x="${cx + 16}" y="180" fill="#38bdf8" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="12.5" font-weight="700">${escapeXml(routeTitle)}</text>
  <text x="${cx + 16}" y="201" fill="#94a3b8" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="10.5">${escapeXml(branchMeta)}</text>
  <line x1="${cx + 16}" y1="215" x2="${cx + 236}" y2="215" stroke="#24324d" stroke-width="1" />
  <text x="${cx + 16}" y="238" fill="#e2e8f0" font-family="system-ui, -apple-system, sans-serif" font-size="12">${escapeXml(line1)}</text>
  <text x="${cx + 16}" y="258" fill="#cbd5e1" font-family="system-ui, -apple-system, sans-serif" font-size="11.5">${escapeXml(line2)}</text>
  <text x="${cx + 16}" y="284" fill="#34d399" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="10.5">${escapeXml(statsLine)}</text>
  <rect x="${cx + 16}" y="297" width="144" height="22" rx="6" fill="#172554" stroke="#3b82f6" stroke-width="1" />
  <text x="${cx + 88}" y="312" text-anchor="middle" fill="#93c5fd" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="10" font-weight="700">${escapeXml(badgeLabel)}</text>`);

      if (idx < visible.length - 1) {
        const arrowStart = cx + 256;
        const arrowEnd = cx + 272;
        hopCardsSvg.push(`
  <line x1="${arrowStart}" y1="243" x2="${arrowEnd}" y2="243" stroke="#38bdf8" stroke-width="2" />
  <polygon points="${arrowEnd},238 ${arrowEnd + 6},243 ${arrowEnd},248" fill="#38bdf8" />`);
      }
    });
  }

  const latestTarget = visible[visible.length - 1]?.toAgent ?? 'codex';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="860" height="400" viewBox="0 0 860 400" role="img" aria-label="agent-baton session relay card">
  <rect x="0" y="0" width="860" height="400" rx="16" fill="#0b0f19" />
  <rect x="1" y="1" width="858" height="398" rx="15" fill="none" stroke="#1e293b" stroke-width="2" />

  <rect x="28" y="20" width="136" height="28" rx="14" fill="#172554" stroke="#3b82f6" stroke-width="1" />
  <text x="96" y="38" text-anchor="middle" fill="#60a5fa" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="11.5" font-weight="700">AGENT-BATON</text>
  <text x="178" y="39" fill="#f1f5f9" font-family="system-ui, -apple-system, sans-serif" font-size="15" font-weight="700">Local-First Cross-Agent Session Relay</text>

  <rect x="682" y="20" width="150" height="28" rx="14" fill="#052e16" stroke="#22c55e" stroke-width="1" />
  <text x="757" y="38" text-anchor="middle" fill="#4ade80" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="10.5" font-weight="700">SHA-256 VERIFIED</text>
${kpiSvg}
${hopCardsSvg.join('')}

  <rect x="28" y="348" width="804" height="32" rx="8" fill="#111827" stroke="#24324d" stroke-width="1" />
  <text x="44" y="368" fill="#94a3b8" font-family="system-ui, -apple-system, sans-serif" font-size="11">Zero-dependency &#8226; 100% local .baton/ capsules &#8226; CLI + MCP + Skill</text>
  <text x="816" y="368" text-anchor="end" fill="#38bdf8" font-family="ui-monospace, Menlo, Consolas, monospace" font-size="11">${escapeXml(`npx agent-baton resume --to ${latestTarget}`)}</text>
</svg>
`;
}
