---
name: agent-baton
description: Preserve verified facts, architectural decisions, dead-ends, and git workspace state across Claude Code, OpenAI Codex, Antigravity, and Cursor sessions using local secret-redacted .baton/ handoff capsules.
---

# `agent-baton` Cross-Agent Session Relay Protocol

Use `agent-baton` whenever you are picking up an existing engineering task, recording discoveries or failed approaches during an active session, or handing work off to another agent (or a fresh context window) before hitting rate limits or context exhaustion.

## 1. On Session Start — Check for an Active Baton

If `.baton/latest.json` or `.baton/latest.md` exists in the workspace:

```bash
npx agent-baton check
npx agent-baton resume
```

Or invoke the MCP tools `baton_resume` / `baton_history` when `agent-baton mcp` is configured.

**Rules when resuming a baton:**
- Treat **Verified Facts** as tested ground truth unless `agent-baton check` reports workspace drift on those files.
- **NEVER repeat items listed under Dead-Ends (`Do NOT Repeat`)** — they already failed in an earlier relay hop.
- Inspect any `Suggested Verification Command` before running it manually.
- Execute **Immediate Next Step** first.

## 2. During Investigation & Coding — Log High-Signal Breadcrumbs

Record concise, high-value findings immediately instead of relying on raw chat history surviving a context reset:

```bash
# Record a failed hypothesis so no future hop wastes tokens repeating it
npx agent-baton log dead-end "DO NOT mock socket timeout here — masks real framing race"

# Record a verified root-cause observation
npx agent-baton log fact "Race occurs only when two chunk frames arrive in <5ms"

# Lock in an architectural choice
npx agent-baton log decision "Use per-request HMAC state and post-verify atomic reservation"

# Queue the next concrete task
npx agent-baton log todo "Add 6 parallel burst tests in src/test/"
```

(Or call the MCP `baton_log` tool with `kind: "dead_end" | "fact" | "decision" | "todo"`.)

## 3. Before Context Reset, Rate Limit, or Agent Switch — Pack the Baton

Compile git state, logged journal entries, project invariants, and next step into a secret-redacted, token-budgeted capsule:

```bash
npx agent-baton pack \
  --from claude \
  --to codex \
  --goal "Fix concurrent webhook HMAC verification race" \
  --next "Implement atomic nonce reservation and run concurrency suite" \
  --verify "npm test" \
  --budget 1200 \
  --clear-journal
```

(Or call the MCP `baton_pack` tool.)

This writes:
- `.baton/latest.md` — clean Markdown capsule ready for the next agent
- `.baton/latest.json` — structured capsule with SHA-256 integrity checksum
- `.baton/runs/<hop-id>.json` — immutable relay history entry (`agent-baton history --html baton-timeline.html`)
