# Contributing to `agent-baton`

Thank you for contributing to `agent-baton`! We keep the tool **zero-dependency**, **100% local**, and **agent-agnostic**, and we welcome new transcript parsers, agent launch adapters, redaction rules, and capsule formats.

## Quick Setup

```bash
git clone https://github.com/amu815/agent-baton.git
cd agent-baton
npm install
npm run typecheck
npm test
```

Requirements:
- Node.js `>= 18.18.0`
- Zero runtime dependencies (keep `dependencies` empty in `package.json`; use `node:*` built-ins only)

## High-Impact Contributions

Check `good first issue` tickets, or submit PRs for:

1. **Session Transcript Adapters** (`src/transcripts/`) — Add opt-in local JSONL/Markdown session extractors for additional coding agents (Cursor, Windsurf, Aider, OpenCode, Cline, Zed).
2. **Resume Target Formatters** (`src/capsule/format.ts`) — Optimize prompt framing and launch snippets for emerging agent CLIs and editors.
3. **Secret & PII Redaction Rules** (`src/redact/secrets.ts`) — Add low-false-positive redaction patterns for cloud tokens, connection strings, and internal credentials.
4. **Git & Workspace Context Extractors** — Smarter symbol-level diff summarization while staying under strict token budgets.

## Guidelines

- Pass `npm run typecheck` and `npm test` locally before opening a PR.
- Never invoke shell interpolation (`shell: false` only for `execFileSync`).
- Construct synthetic credential test fixtures dynamically (never commit literal secret prefixes).
- Keep `agent-baton mcp` stdout strictly valid NDJSON JSON-RPC 2.0 (logs to `stderr` only).
