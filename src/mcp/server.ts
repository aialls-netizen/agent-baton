import * as path from 'node:path';
import * as readline from 'node:readline';
import {
  AGENT_TARGETS,
  isAgentTarget,
  JOURNAL_KINDS,
  PACKAGE_VERSION,
  parseJournalKind,
  type AgentTarget,
} from '../types.js';
import {
  appendJournalEntry,
  listCapsules,
  loadCapsuleById,
  loadLatestCapsule,
} from '../store/storage.js';
import { packCapsule } from '../capsule/pack.js';
import {
  formatCapsuleMarkdown,
  formatResumePrompt,
} from '../capsule/format.js';
import { checkGitDrift } from '../git/snapshot.js';

export const SUPPORTED_MCP_PROTOCOL_VERSIONS = [
  '2024-11-05',
  '2025-03-26',
  '2025-06-18',
  '2025-11-25',
] as const;

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface McpServerOptions {
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
  errorOutput?: NodeJS.WritableStream;
  defaultCwd?: string;
}

const MCP_TOOLS_DEFINITION = [
  {
    name: 'baton_log',
    description:
      'Record a secret-scrubbed session discovery (fact, decision, dead_end, or todo) into .baton/journal.jsonl so subsequent relay hops never repeat failed paths.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: {
          type: 'string',
          enum: [...JOURNAL_KINDS, 'dead-end'],
          description: 'Category of breadcrumb: fact, decision, dead_end, or todo.',
        },
        message: {
          type: 'string',
          description: 'Concise finding, constraint, or dead-end warning.',
        },
        agent: {
          type: 'string',
          description: 'Optional agent identifier recording this entry.',
        },
        cwd: {
          type: 'string',
          description: 'Optional target repository directory.',
        },
      },
      required: ['kind', 'message'],
      additionalProperties: false,
    },
  },
  {
    name: 'baton_pack',
    description:
      'Compile git workspace snapshot, journal entries, project invariants, and next step into a secret-redacted, token-budgeted .baton/ handoff capsule.',
    inputSchema: {
      type: 'object',
      properties: {
        goal: {
          type: 'string',
          description: 'Overall engineering objective for the relay.',
        },
        nextStep: {
          type: 'string',
          description: 'Immediate actionable step for the next agent.',
        },
        verifyCommand: {
          type: 'string',
          description: 'Suggested manual verification command (never auto-executed).',
        },
        fromAgent: {
          type: 'string',
          enum: [...AGENT_TARGETS],
          description: 'Source coding agent packing the baton.',
        },
        toAgent: {
          type: 'string',
          enum: [...AGENT_TARGETS],
          description: 'Target coding agent receiving the baton.',
        },
        handoffReason: {
          type: 'string',
          description: 'Optional handoff trigger (e.g. rate_limit, context_window, review).',
        },
        facts: {
          type: 'array',
          items: { type: 'string' },
          description: 'Additional verified facts to include.',
        },
        decisions: {
          type: 'array',
          items: { type: 'string' },
          description: 'Additional locked-in decisions to include.',
        },
        deadEnds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Additional failed approaches that must not be repeated.',
        },
        todos: {
          type: 'array',
          items: { type: 'string' },
          description: 'Additional open todo items.',
        },
        transcriptPath: {
          type: 'string',
          description: 'Optional local JSONL or Markdown transcript file to extract tail highlights from.',
        },
        budget: {
          type: 'number',
          description: 'Maximum token budget for the compiled capsule (default 1200).',
        },
        clearJournal: {
          type: 'boolean',
          description: 'Clear .baton/journal.jsonl after packing.',
        },
        cwd: {
          type: 'string',
          description: 'Optional target repository directory.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'baton_resume',
    description:
      'Load the latest (or specified) .baton/ handoff capsule formatted for a target agent, including a live read-only git workspace drift check.',
    inputSchema: {
      type: 'object',
      properties: {
        toAgent: {
          type: 'string',
          enum: [...AGENT_TARGETS],
          description: 'Target agent framing to format the resume prompt for.',
        },
        id: {
          type: 'string',
          description: 'Optional specific capsule ID from .baton/runs/<id>.json.',
        },
        budget: {
          type: 'number',
          description: 'Optional token cap for the formatted resume prompt.',
        },
        cwd: {
          type: 'string',
          description: 'Optional target repository directory.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'baton_history',
    description:
      'List recorded session handoff relay hops stored in .baton/runs/.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: {
          type: 'number',
          description: 'Optional maximum number of recent hops to return.',
        },
        cwd: {
          type: 'string',
          description: 'Optional target repository directory.',
        },
      },
      additionalProperties: false,
    },
  },
] as const;

function asStringArray(val: unknown): string[] | undefined {
  if (!Array.isArray(val)) {
    return undefined;
  }
  return val.filter((item): item is string => typeof item === 'string');
}

function negotiateProtocolVersion(requested: unknown): string {
  if (
    typeof requested === 'string' &&
    (SUPPORTED_MCP_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
  ) {
    return requested;
  }
  if (typeof requested === 'string' && requested >= '2025-') {
    return '2025-11-25';
  }
  return '2024-11-05';
}

function makeToolResult(payload: unknown, isError = false): {
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
} {
  const text =
    typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2);
  return {
    content: [{ type: 'text', text }],
    ...(isError ? { isError: true } : {}),
  };
}

function executeToolCall(
  toolName: string,
  args: Record<string, unknown>,
  defaultCwd: string,
): ReturnType<typeof makeToolResult> {
  const targetCwd =
    typeof args['cwd'] === 'string' && args['cwd'].trim()
      ? path.resolve(defaultCwd, args['cwd'].trim())
      : defaultCwd;

  switch (toolName) {
    case 'baton_log': {
      const rawKind = typeof args['kind'] === 'string' ? args['kind'] : '';
      const kind = parseJournalKind(rawKind);
      if (!kind) {
        return makeToolResult(
          `Invalid journal kind "${rawKind}". Expected fact, decision, dead_end, or todo.`,
          true,
        );
      }
      const message =
        typeof args['message'] === 'string' ? args['message'] : '';
      if (!message.trim()) {
        return makeToolResult('Parameter "message" must be a non-empty string.', true);
      }
      const agent =
        typeof args['agent'] === 'string' ? args['agent'] : undefined;
      const entry = appendJournalEntry(targetCwd, { kind, message, agent });
      return makeToolResult({ ok: true, entry });
    }

    case 'baton_pack': {
      const fromRaw =
        typeof args['fromAgent'] === 'string' ? args['fromAgent'] : undefined;
      const toRaw =
        typeof args['toAgent'] === 'string' ? args['toAgent'] : undefined;
      if (fromRaw !== undefined && !isAgentTarget(fromRaw)) {
        return makeToolResult(`Invalid fromAgent "${fromRaw}".`, true);
      }
      if (toRaw !== undefined && !isAgentTarget(toRaw)) {
        return makeToolResult(`Invalid toAgent "${toRaw}".`, true);
      }
      const fromAgent: AgentTarget | undefined = fromRaw;
      const toAgent: AgentTarget | undefined = toRaw;

      const capsule = packCapsule({
        cwd: targetCwd,
        goal: typeof args['goal'] === 'string' ? args['goal'] : undefined,
        nextStep:
          typeof args['nextStep'] === 'string' ? args['nextStep'] : undefined,
        verifyCommand:
          typeof args['verifyCommand'] === 'string'
            ? args['verifyCommand']
            : undefined,
        fromAgent,
        toAgent,
        handoffReason:
          typeof args['handoffReason'] === 'string'
            ? args['handoffReason']
            : undefined,
        facts: asStringArray(args['facts']),
        decisions: asStringArray(args['decisions']),
        deadEnds: asStringArray(args['deadEnds']),
        todos: asStringArray(args['todos']),
        transcriptPath:
          typeof args['transcriptPath'] === 'string'
            ? args['transcriptPath']
            : undefined,
        budget:
          typeof args['budget'] === 'number' && Number.isFinite(args['budget'])
            ? args['budget']
            : undefined,
        clearJournal: args['clearJournal'] === true,
      });

      return makeToolResult({
        ok: true,
        id: capsule.id,
        parentId: capsule.parentId,
        hopNumber: capsule.hopNumber,
        metrics: capsule.metrics,
        checksum: capsule.checksum,
        markdown: formatCapsuleMarkdown(capsule),
      });
    }

    case 'baton_resume': {
      const id =
        typeof args['id'] === 'string' && args['id'].trim()
          ? args['id'].trim()
          : undefined;
      const capsule = id
        ? loadCapsuleById(targetCwd, id)
        : loadLatestCapsule(targetCwd);

      if (!capsule) {
        return makeToolResult(
          id
            ? `Capsule "${id}" not found in .baton/runs/.`
            : 'No handoff capsule found in .baton/latest.json. Run baton_pack first.',
          true,
        );
      }

      const toRaw =
        typeof args['toAgent'] === 'string' ? args['toAgent'] : undefined;
      if (toRaw !== undefined && !isAgentTarget(toRaw)) {
        return makeToolResult(`Invalid toAgent "${toRaw}".`, true);
      }
      const targetAgent: AgentTarget = toRaw ?? capsule.toAgent;
      const budget =
        typeof args['budget'] === 'number' && Number.isFinite(args['budget'])
          ? args['budget']
          : undefined;

      const drift = checkGitDrift(targetCwd, capsule);
      const prompt = formatResumePrompt(capsule, targetAgent, drift, budget);

      return makeToolResult({
        ok: true,
        capsuleId: capsule.id,
        hopNumber: capsule.hopNumber,
        targetAgent,
        drift,
        prompt,
      });
    }

    case 'baton_history': {
      const allCapsules = listCapsules(targetCwd);
      const limit =
        typeof args['limit'] === 'number' &&
        Number.isFinite(args['limit']) &&
        args['limit'] > 0
          ? Math.floor(args['limit'])
          : undefined;
      const selected = limit ? allCapsules.slice(-limit) : allCapsules;

      return makeToolResult({
        ok: true,
        totalHops: allCapsules.length,
        hops: selected.map((c) => ({
          id: c.id,
          parentId: c.parentId,
          hopNumber: c.hopNumber,
          createdAt: c.createdAt,
          fromAgent: c.fromAgent,
          toAgent: c.toAgent,
          handoffReason: c.handoffReason ?? null,
          goal: c.goal,
          nextStep: c.nextStep,
          branch: c.git.branch,
          headSha: c.git.headSha,
          metrics: c.metrics,
          checksum: c.checksum,
        })),
      });
    }

    default:
      return makeToolResult(`Unknown tool "${toolName}".`, true);
  }
}

export function processMcpJsonRpcLine(
  rawLine: string,
  defaultCwd = process.cwd(),
): JsonRpcResponse | null {
  const trimmed = rawLine.trim();
  if (!trimmed) {
    return null;
  }

  let req: JsonRpcRequest;
  try {
    req = JSON.parse(trimmed) as JsonRpcRequest;
  } catch {
    return {
      jsonrpc: '2.0',
      id: null,
      error: {
        code: -32700,
        message: 'Parse error: invalid JSON payload',
      },
    };
  }

  if (!req || typeof req !== 'object' || typeof req.method !== 'string') {
    return {
      jsonrpc: '2.0',
      id: req?.id ?? null,
      error: {
        code: -32600,
        message: 'Invalid Request',
      },
    };
  }

  // Notifications have no `id` property and must never emit a response on stdout
  const isNotification = !('id' in req) || req.id === undefined;
  const reqId = req.id ?? null;
  const params =
    req.params && typeof req.params === 'object' ? req.params : {};

  if (isNotification) {
    return null;
  }

  switch (req.method) {
    case 'initialize': {
      const protocolVersion = negotiateProtocolVersion(
        params['protocolVersion'],
      );
      return {
        jsonrpc: '2.0',
        id: reqId,
        result: {
          protocolVersion,
          capabilities: {
            tools: {},
          },
          serverInfo: {
            name: 'agent-baton',
            version: PACKAGE_VERSION,
          },
        },
      };
    }

    case 'ping':
      return {
        jsonrpc: '2.0',
        id: reqId,
        result: {},
      };

    case 'tools/list':
      return {
        jsonrpc: '2.0',
        id: reqId,
        result: {
          tools: MCP_TOOLS_DEFINITION,
        },
      };

    case 'resources/list':
      return {
        jsonrpc: '2.0',
        id: reqId,
        result: { resources: [] },
      };

    case 'prompts/list':
      return {
        jsonrpc: '2.0',
        id: reqId,
        result: { prompts: [] },
      };

    case 'tools/call': {
      const toolName =
        typeof params['name'] === 'string' ? params['name'] : '';
      if (!toolName) {
        return {
          jsonrpc: '2.0',
          id: reqId,
          error: {
            code: -32602,
            message: 'Missing required parameter "name" in tools/call.',
          },
        };
      }
      const rawArgs =
        params['arguments'] && typeof params['arguments'] === 'object'
          ? (params['arguments'] as Record<string, unknown>)
          : {};

      try {
        const result = executeToolCall(toolName, rawArgs, defaultCwd);
        return {
          jsonrpc: '2.0',
          id: reqId,
          result,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          jsonrpc: '2.0',
          id: reqId,
          result: makeToolResult(`Tool execution error: ${message}`, true),
        };
      }
    }

    default:
      return {
        jsonrpc: '2.0',
        id: reqId,
        error: {
          code: -32601,
          message: `Method not found: ${req.method}`,
        },
      };
  }
}

/**
 * Starts the NDJSON stdio MCP server. Strictly writes only JSON-RPC 2.0 NDJSON to `output`.
 */
export async function startMcpServer(
  options: McpServerOptions = {},
): Promise<void> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const errorOutput = options.errorOutput ?? process.stderr;
  const defaultCwd = path.resolve(options.defaultCwd ?? process.cwd());

  return new Promise<void>((resolve) => {
    const rl = readline.createInterface({
      input,
      crlfDelay: Infinity,
      terminal: false,
    });

    rl.on('line', (line) => {
      try {
        const response = processMcpJsonRpcLine(line, defaultCwd);
        if (response !== null) {
          output.write(`${JSON.stringify(response)}\n`);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        errorOutput.write(`[agent-baton mcp] internal error: ${msg}\n`);
      }
    });

    rl.on('close', () => {
      resolve();
    });
  });
}
