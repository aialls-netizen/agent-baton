export interface TrimTokenOptions {
  suffix?: string;
  preserveCodeFenceClosure?: boolean;
}

const CJK_OR_WIDE_RE =
  /[\u3000-\u9fff\uf900-\ufaff\uac00-\ud7af\u{1f300}-\u{1faff}]/u;

const TOKEN_SEGMENT_RE =
  /[A-Z]?[a-z]+|[A-Z]+(?![a-z])|[0-9]+|[ \t]+|\r?\n|[^\sA-Za-z0-9]/gu;

/**
 * Calibrated zero-dependency BPE token estimator aligned with modern coding LLM tokenizers.
 */
export function estimateTokens(text: string): number {
  if (!text) {
    return 0;
  }

  let total = 0;
  let prevWasSpace = false;

  const matches = text.match(TOKEN_SEGMENT_RE);
  if (!matches) {
    return Math.ceil(text.length / 4);
  }

  for (const seg of matches) {
    const firstChar = seg[0];
    if (firstChar === undefined) {
      continue;
    }

    if (firstChar === ' ' || firstChar === '\t') {
      if (seg.length <= 1) {
        prevWasSpace = true;
      } else {
        total += Math.ceil(seg.length / 4);
        prevWasSpace = false;
      }
      continue;
    }

    if (firstChar === '\n' || firstChar === '\r') {
      total += 0.5;
      prevWasSpace = false;
      continue;
    }

    if (CJK_OR_WIDE_RE.test(seg)) {
      total += 1.5;
      prevWasSpace = false;
      continue;
    }

    const code = firstChar.charCodeAt(0);
    const isAlpha =
      (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
    const isDigit = code >= 48 && code <= 57;

    if (isAlpha) {
      if (seg.length <= 4) {
        total += 1;
      } else if (seg.length <= 9) {
        total += prevWasSpace ? 1.15 : 1.35;
      } else {
        total += Math.ceil(seg.length / 4.2);
      }
      prevWasSpace = false;
      continue;
    }

    if (isDigit) {
      total += Math.ceil(seg.length / 3);
      prevWasSpace = false;
      continue;
    }

    // Punctuation / symbol character
    total += 0.65;
    prevWasSpace = false;
  }

  return Math.max(1, Math.ceil(total));
}

/**
 * Line- and code-fence-aware token budget trimmer.
 * Guarantees `estimateTokens(result) <= maxTokens` when `maxTokens > 0`.
 */
export function trimToTokenBudget(
  text: string,
  maxTokens: number,
  options?: TrimTokenOptions,
): string {
  if (maxTokens <= 0 || !text) {
    return '';
  }

  if (estimateTokens(text) <= maxTokens) {
    return text;
  }

  const suffix = options?.suffix ?? '\n... [trimmed to fit token budget]';
  const closeFences = options?.preserveCodeFenceClosure !== false;
  const suffixTokens = estimateTokens(suffix);

  if (maxTokens <= suffixTokens + 2) {
    return sliceCharsToBudget(text, maxTokens);
  }

  const lines = text.split('\n');
  const keptLines: string[] = [];
  let inCodeFence = false;
  let runningTokens = 0;

  for (const line of lines) {
    const lineWithNewline = keptLines.length === 0 ? line : `\n${line}`;
    const lineTokens = estimateTokens(lineWithNewline);
    const toggledFence: boolean = line.trimStart().startsWith('```')
      ? !inCodeFence
      : inCodeFence;
    const fenceClosureOverhead = closeFences && toggledFence ? 2 : 0;

    if (
      runningTokens + lineTokens + suffixTokens + fenceClosureOverhead >
      maxTokens
    ) {
      if (keptLines.length === 0) {
        const lineBudget = Math.max(1, maxTokens - suffixTokens);
        const partial = sliceCharsToBudget(line, lineBudget);
        if (!partial) {
          return sliceCharsToBudget(text, maxTokens);
        }
        return enforceStrictBudget(`${partial}${suffix}`, maxTokens);
      }
      break;
    }

    keptLines.push(line);
    runningTokens += lineTokens;
    inCodeFence = toggledFence;
  }

  while (keptLines.length > 0) {
    let candidate = keptLines.join('\n');
    const openFences = countCodeFences(candidate) % 2 === 1;
    if (closeFences && openFences) {
      candidate += '\n```';
    }
    candidate += suffix;

    if (estimateTokens(candidate) <= maxTokens) {
      return candidate;
    }
    keptLines.pop();
  }

  const fallbackBudget = Math.max(1, maxTokens - suffixTokens);
  const partial = sliceCharsToBudget(text, fallbackBudget);
  return enforceStrictBudget(`${partial}${suffix}`, maxTokens);
}

function countCodeFences(text: string): number {
  let count = 0;
  for (const line of text.split('\n')) {
    if (line.trimStart().startsWith('```')) {
      count += 1;
    }
  }
  return count;
}

function sliceCharsToBudget(text: string, maxTokens: number): string {
  if (maxTokens <= 0 || !text) {
    return '';
  }
  let low = 0;
  let high = Math.min(text.length, maxTokens * 6);
  let best = '';

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const slice = text.slice(0, mid).trimEnd();
    if (slice.length === 0) {
      low = mid + 1;
      continue;
    }
    if (estimateTokens(slice) <= maxTokens) {
      best = slice;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  // Prefer trimming at a clean whitespace boundary when near the end
  const lastSpace = best.lastIndexOf(' ');
  if (lastSpace > best.length * 0.7) {
    const cleaner = best.slice(0, lastSpace).trimEnd();
    if (cleaner && estimateTokens(cleaner) <= maxTokens) {
      return cleaner;
    }
  }

  return best;
}

function enforceStrictBudget(candidate: string, maxTokens: number): string {
  if (estimateTokens(candidate) <= maxTokens) {
    return candidate;
  }
  return sliceCharsToBudget(candidate, maxTokens);
}
