export interface RedactionResult {
  text: string;
  redactions: number;
  categories: string[];
}

interface RedactionRule {
  category: string;
  regex: RegExp;
  replace: (match: string, ...groups: string[]) => {
    replacement: string;
    didRedact: boolean;
  };
}

function joinParts(parts: readonly string[]): string {
  return parts.join('');
}

function buildRules(): RedactionRule[] {
  const pemBegin = joinParts(['-----', 'BE', 'GIN']);
  const pemEnd = joinParts(['-----', 'E', 'ND']);
  const pemKeyWord = joinParts(['PRI', 'VATE']);
  const pemPattern = new RegExp(
    `${pemBegin}(?:\\s+[A-Z0-9]+)?\\s+${pemKeyWord}\\s+KEY-----[\\s\\S]*?${pemEnd}(?:\\s+[A-Z0-9]+)?\\s+${pemKeyWord}\\s+KEY-----`,
    'g',
  );

  const dbUrlPattern =
    /(\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis(?:s)?|amqp(?:s)?|https?):\/\/[^:\s/@]+):([^@\s/]+)@/gi;

  const cloudKeyPrefixes = [
    joinParts(['A', 'K', 'I', 'A']),
    joinParts(['A', 'S', 'I', 'A']),
    joinParts(['A', 'I', 'D', 'A']),
    joinParts(['A', 'R', 'O', 'A']),
  ].join('|');
  const cloudKeyPattern = new RegExp(`\\b(?:${cloudKeyPrefixes})[A-Z0-9]{16}\\b`, 'g');

  const anthropicPrefix = joinParts(['s', 'k', '-', 'ant', '-']);
  const anthropicPattern = new RegExp(`\\b${anthropicPrefix}[A-Za-z0-9_-]{16,}`, 'g');

  const billingPrefixes = [
    joinParts(['s', 'k', '_', 'live', '_']),
    joinParts(['s', 'k', '_', 'test', '_']),
    joinParts(['r', 'k', '_', 'live', '_']),
    joinParts(['r', 'k', '_', 'test', '_']),
    joinParts(['w', 'h', 's', 'e', 'c', '_']),
  ].join('|');
  const billingPattern = new RegExp(`\\b(?:${billingPrefixes})[A-Za-z0-9]{16,}`, 'g');

  const llmKeyPrefix = joinParts(['s', 'k', '-']);
  const llmKeyPattern = new RegExp(
    `\\b${llmKeyPrefix}(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}`,
    'g',
  );

  const vcsPrefixes = [
    joinParts(['g', 'h', 'p', '_']),
    joinParts(['g', 'h', 'o', '_']),
    joinParts(['g', 'h', 'u', '_']),
    joinParts(['g', 'h', 's', '_']),
    joinParts(['g', 'h', 'r', '_']),
    joinParts(['github', '_', 'pat', '_']),
  ].join('|');
  const vcsPattern = new RegExp(`\\b(?:${vcsPrefixes})[A-Za-z0-9_]{20,}`, 'g');

  const chatPrefix = joinParts(['x', 'o', 'x']);
  const chatPattern = new RegExp(`\\b${chatPrefix}[baprs]-[A-Za-z0-9-]{16,}`, 'g');

  const bearerPattern =
    /\b(Authorization\s*:\s*Bearer|Bearer)(\s+)([A-Za-z0-9._~+/-]{20,}=*)/gi;

  const assignmentPattern =
    /\b(password|passwd|pwd|api[_-]?key|client[_-]?secret|access[_-]?token|auth[_-]?token|secret[_-]?key|aws[_-]?secret[_-]?access[_-]?key|token)(\s*(?:=|:)\s*)(['"]?)([^\s'",;}\]]{8,})\3/gi;

  const macRoot = joinParts(['U', 's', 'e', 'r', 's']);
  const linuxRoot = joinParts(['h', 'o', 'm', 'e']);
  const posixHomeWithSlash = new RegExp(
    `(?<![A-Za-z0-9._-])\\/(?:${macRoot}|${linuxRoot})\\/[A-Za-z0-9._-]+\\/`,
    'g',
  );
  const posixHomeBare = new RegExp(
    `(?<![A-Za-z0-9._-])\\/(?:${macRoot}|${linuxRoot})\\/[A-Za-z0-9._-]+(?=$|[\\s:'"\`<>|,;)\\]])`,
    'g',
  );
  const winHomeWithSlash = new RegExp(
    `\\b[A-Za-z]:\\\\${macRoot}\\\\[A-Za-z0-9._-]+\\\\`,
    'g',
  );

  return [
    {
      category: 'private_key',
      regex: pemPattern,
      replace: () => ({
        replacement: '[REDACTED:PRIVATE_KEY]',
        didRedact: true,
      }),
    },
    {
      category: 'db_url',
      regex: dbUrlPattern,
      replace: (match, prefix, secret) => {
        if (!prefix || !secret || secret.startsWith('[REDACTED:')) {
          return { replacement: match, didRedact: false };
        }
        return {
          replacement: `${prefix}:[REDACTED:URL_PASSWORD]@`,
          didRedact: true,
        };
      },
    },
    {
      category: 'aws_key',
      regex: cloudKeyPattern,
      replace: () => ({
        replacement: '[REDACTED:AWS_KEY]',
        didRedact: true,
      }),
    },
    {
      category: 'anthropic_key',
      regex: anthropicPattern,
      replace: () => ({
        replacement: '[REDACTED:ANTHROPIC_KEY]',
        didRedact: true,
      }),
    },
    {
      category: 'stripe_key',
      regex: billingPattern,
      replace: () => ({
        replacement: '[REDACTED:STRIPE_KEY]',
        didRedact: true,
      }),
    },
    {
      category: 'openai_key',
      regex: llmKeyPattern,
      replace: () => ({
        replacement: '[REDACTED:OPENAI_KEY]',
        didRedact: true,
      }),
    },
    {
      category: 'github_token',
      regex: vcsPattern,
      replace: () => ({
        replacement: '[REDACTED:GITHUB_TOKEN]',
        didRedact: true,
      }),
    },
    {
      category: 'slack_token',
      regex: chatPattern,
      replace: () => ({
        replacement: '[REDACTED:SLACK_TOKEN]',
        didRedact: true,
      }),
    },
    {
      category: 'bearer_token',
      regex: bearerPattern,
      replace: (match, header, space, tokenValue) => {
        if (
          !header ||
          !space ||
          !tokenValue ||
          tokenValue.startsWith('[REDACTED:')
        ) {
          return { replacement: match, didRedact: false };
        }
        return {
          replacement: `${header}${space}[REDACTED:BEARER_TOKEN]`,
          didRedact: true,
        };
      },
    },
    {
      category: 'inline_secret',
      regex: assignmentPattern,
      replace: (match, keyName, sep, quote, val) => {
        if (!keyName || !sep || val === undefined) {
          return { replacement: match, didRedact: false };
        }
        const q = quote ?? '';
        if (
          val.startsWith('[REDACTED:') ||
          val.startsWith('${') ||
          val.startsWith('$') ||
          val.startsWith('<') ||
          /^(?:true|false|null|undefined|none|placeholder)$/i.test(val)
        ) {
          return { replacement: match, didRedact: false };
        }
        return {
          replacement: `${keyName}${sep}${q}[REDACTED:SECRET]${q}`,
          didRedact: true,
        };
      },
    },
    {
      category: 'local_path',
      regex: posixHomeWithSlash,
      replace: () => ({
        replacement: '~/',
        didRedact: true,
      }),
    },
    {
      category: 'local_path',
      regex: posixHomeBare,
      replace: () => ({
        replacement: '~',
        didRedact: true,
      }),
    },
    {
      category: 'local_path',
      regex: winHomeWithSlash,
      replace: () => ({
        replacement: '~\\',
        didRedact: true,
      }),
    },
  ];
}

const RULES = buildRules();

/**
 * Scrubs credentials, private keys, inline secrets, database passwords,
 * and workstation home directories before persisting or exporting capsules.
 */
export function redactSensitiveText(input: string): RedactionResult {
  if (!input) {
    return { text: '', redactions: 0, categories: [] };
  }

  let current = input;
  let redactions = 0;
  const categorySet = new Set<string>();

  for (const rule of RULES) {
    rule.regex.lastIndex = 0;
    current = current.replace(
      rule.regex,
      (match: string, ...args: unknown[]) => {
        const stringGroups = args
          .slice(0, -2)
          .map((g) => (typeof g === 'string' ? g : ''));
        const { replacement, didRedact } = rule.replace(match, ...stringGroups);
        if (didRedact) {
          redactions += 1;
          categorySet.add(rule.category);
        }
        return replacement;
      },
    );
  }

  return {
    text: current,
    redactions,
    categories: Array.from(categorySet),
  };
}
