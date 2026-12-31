import * as fs from 'node:fs';
import { estimateTokens } from '../tokens.js';
import { redactSensitiveText } from '../redact/secrets.js';

export interface TranscriptExtractionReport {
  highlights: string[];
  rawTokens: number;
  redactions: number;
  redactedCategories: string[];
}

const MAX_TAIL_BYTES = 512 * 1024;
const ERROR_HINT_RE =
  /\b(?:error|failed|failure|exception|traceback|panic|rate[\s_-]?limit|429|timeout|rejected|enoent|eacces|typeerror|syntaxerror)\b/i;
const TAKEAWAY_HINT_RE =
  /\b(?:root\s+cause|fixed|resolved|verified|decision|next\s+step|dead[- ]?end|takeaway|conclusion|summary)\b/i;

interface RawCandidate {
  kind: 'prompt' | 'error' | 'takeaway';
  text: string;
}

function readTailUtf8(filePath: string): string {
  const stat = fs.statSync(filePath);
  if (!stat.isFile()) {
    throw new Error(`Transcript path is not a regular file: ${filePath}`);
  }
  if (stat.size <= MAX_TAIL_BYTES) {
    return fs.readFileSync(filePath, 'utf8');
  }
  const fd = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.alloc(MAX_TAIL_BYTES);
    fs.readSync(fd, buffer, 0, MAX_TAIL_BYTES, stat.size - MAX_TAIL_BYTES);
    const slice = buffer.toString('utf8');
    const firstNewline = slice.indexOf('\n');
    return firstNewline >= 0 ? slice.slice(firstNewline + 1) : slice;
  } finally {
    fs.closeSync(fd);
  }
}

function compactOneLine(raw: string, maxChars = 190): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= maxChars) {
    return collapsed;
  }
  return `${collapsed.slice(0, maxChars - 3).trimEnd()}...`;
}

function extractTextFromContentField(content: unknown): {
  texts: string[];
  errors: string[];
} {
  const texts: string[] = [];
  const errors: string[] = [];

  if (typeof content === 'string') {
    texts.push(content);
    return { texts, errors };
  }

  if (Array.isArray(content)) {
    for (const part of content) {
      if (typeof part === 'string') {
        texts.push(part);
        continue;
      }
      if (!part || typeof part !== 'object') {
        continue;
      }
      const rec = part as Record<string, unknown>;
      const partText =
        typeof rec['text'] === 'string'
          ? rec['text']
          : typeof rec['content'] === 'string'
            ? rec['content']
            : typeof rec['output'] === 'string'
              ? rec['output']
              : '';
      if (!partText) {
        continue;
      }
      if (rec['is_error'] === true || rec['type'] === 'error') {
        errors.push(partText);
      } else {
        texts.push(partText);
      }
    }
  }

  return { texts, errors };
}

function parseJsonlCandidates(lines: string[]): RawCandidate[] {
  const candidates: RawCandidate[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) {
      continue;
    }
    try {
      const obj = JSON.parse(trimmed) as Record<string, unknown>;
      const msgObj =
        obj['message'] && typeof obj['message'] === 'object'
          ? (obj['message'] as Record<string, unknown>)
          : obj;

      const role =
        typeof msgObj['role'] === 'string'
          ? msgObj['role']
          : typeof obj['type'] === 'string'
            ? obj['type']
            : '';

      if (typeof obj['error'] === 'string' && obj['error'].trim()) {
        candidates.push({ kind: 'error', text: obj['error'] });
      } else if (
        obj['error'] &&
        typeof obj['error'] === 'object' &&
        typeof (obj['error'] as Record<string, unknown>)['message'] === 'string'
      ) {
        candidates.push({
          kind: 'error',
          text: String((obj['error'] as Record<string, unknown>)['message']),
        });
      }

      const contentField = msgObj['content'] ?? obj['content'] ?? obj['text'];
      const { texts, errors } = extractTextFromContentField(contentField);

      for (const err of errors) {
        candidates.push({ kind: 'error', text: err });
      }

      for (const txt of texts) {
        if (!txt.trim()) {
          continue;
        }
        if (ERROR_HINT_RE.test(txt) && role !== 'user' && role !== 'human') {
          candidates.push({ kind: 'error', text: txt });
        } else if (role === 'user' || role === 'human') {
          candidates.push({ kind: 'prompt', text: txt });
        } else if (role === 'assistant' || role === 'model') {
          candidates.push({ kind: 'takeaway', text: txt });
        } else if (TAKEAWAY_HINT_RE.test(txt)) {
          candidates.push({ kind: 'takeaway', text: txt });
        }
      }
    } catch {
      // Fall back for non-JSON lines
    }
  }

  return candidates;
}

function parseMarkdownOrTextCandidates(lines: string[]): RawCandidate[] {
  const candidates: RawCandidate[] = [];

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('```')) {
      continue;
    }

    const promptMatch =
      /^(?:User|Human|Prompt|>>?)\s*[:>-]?\s+(.+)$/i.exec(trimmed);
    if (promptMatch?.[1]) {
      candidates.push({ kind: 'prompt', text: promptMatch[1] });
      continue;
    }

    if (ERROR_HINT_RE.test(trimmed)) {
      candidates.push({
        kind: 'error',
        text: trimmed.replace(/^[-*]\s+/, ''),
      });
      continue;
    }

    const assistantMatch =
      /^(?:Assistant|Agent|Claude|Codex|Takeaway|Root\s+cause|Decision|Next(?:\s+step)?)\s*:\s+(.+)$/i.exec(
        trimmed,
      );
    if (assistantMatch?.[1]) {
      candidates.push({ kind: 'takeaway', text: assistantMatch[1] });
      continue;
    }

    if (TAKEAWAY_HINT_RE.test(trimmed)) {
      candidates.push({
        kind: 'takeaway',
        text: trimmed.replace(/^[-*#]+\s+/, ''),
      });
    }
  }

  return candidates;
}

export function extractTranscriptReport(
  filePath: string,
  maxHighlights = 6,
): TranscriptExtractionReport {
  if (maxHighlights <= 0) {
    return {
      highlights: [],
      rawTokens: 0,
      redactions: 0,
      redactedCategories: [],
    };
  }

  const rawContent = readTailUtf8(filePath);
  const rawTokens = estimateTokens(rawContent);
  const nonEmptyLines = rawContent
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((l) => l.trim().length > 0);

  const jsonLikeCount = nonEmptyLines.filter((l) =>
    l.trim().startsWith('{'),
  ).length;
  const isJsonl =
    filePath.toLowerCase().endsWith('.jsonl') ||
    (nonEmptyLines.length > 0 && jsonLikeCount >= nonEmptyLines.length * 0.5);

  const rawCandidates = isJsonl
    ? parseJsonlCandidates(nonEmptyLines)
    : parseMarkdownOrTextCandidates(nonEmptyLines);

  // Pick balanced recent highlights from the tail: recent prompts, errors, takeaways
  const recentPrompts = rawCandidates
    .filter((c) => c.kind === 'prompt')
    .slice(-3);
  const recentErrors = rawCandidates
    .filter((c) => c.kind === 'error')
    .slice(-3);
  const recentTakeaways = rawCandidates
    .filter((c) => c.kind === 'takeaway')
    .slice(-3);

  const orderedPool: RawCandidate[] = [
    ...recentPrompts,
    ...recentErrors,
    ...recentTakeaways,
  ];

  let totalRedactions = 0;
  const categorySet = new Set<string>();
  const seen = new Set<string>();
  const highlights: string[] = [];

  for (const item of orderedPool) {
    const prefix =
      item.kind === 'prompt'
        ? 'Prompt'
        : item.kind === 'error'
          ? 'Error'
          : 'Takeaway';
    const scrubbed = redactSensitiveText(item.text);
    totalRedactions += scrubbed.redactions;
    for (const cat of scrubbed.categories) {
      categorySet.add(cat);
    }
    const formatted = `${prefix}: ${compactOneLine(scrubbed.text)}`;
    if (seen.has(formatted)) {
      continue;
    }
    seen.add(formatted);
    highlights.push(formatted);
    if (highlights.length >= maxHighlights) {
      break;
    }
  }

  return {
    highlights,
    rawTokens,
    redactions: totalRedactions,
    redactedCategories: Array.from(categorySet),
  };
}

/**
 * Opt-in local session transcript tail extractor supporting Claude/Codex JSONL
 * and Markdown/plain-text logs, scrubbing every extracted highlight.
 */
export function extractTranscriptHighlights(
  filePath: string,
  maxHighlights = 6,
): string[] {
  return extractTranscriptReport(filePath, maxHighlights).highlights;
}
