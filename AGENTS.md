# AGENTS.md — agent-baton

## Project Overview
`agent-baton` is a zero-dependency, local-first TypeScript CLI and stdio MCP server for packing and resuming cross-agent session handoff capsules across Claude Code, OpenAI Codex, Antigravity, Cursor, and Windsurf.

## Constraints
- Keep zero runtime dependencies (`node:*` built-ins only; never add entries to `dependencies` in `package.json`).
- Execute external commands (`git`, clipboard helpers) exclusively with `execFileSync(..., { shell: false })`.
- Never auto-execute `verifyCommand` during `pack`, `resume`, or `check`.
- Keep `agent-baton mcp` stdout strictly valid NDJSON JSON-RPC 2.0 (write diagnostics to `stderr` only).
- Build synthetic secret and path test fixtures dynamically; never commit literal credential prefixes or workstation home paths.

## Commands
- Install dev dependencies: `npm install`
- Typecheck: `npm run typecheck`
- Build & run all tests: `npm test`
- Run 3-hop relay demo: `node dist/cli.js --demo`
