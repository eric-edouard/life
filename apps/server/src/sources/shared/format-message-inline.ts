// Inline AST types, URL safety checks, delimiter scanning, and inline markup parser for shared message formatting.

export type FormattingSyntax = "markdown" | "whatsapp";

export type InlineNode =
  | { kind: "text"; text: string }
  | { kind: "bold"; children: InlineNode[]; delim: string }
  | { kind: "italic"; children: InlineNode[]; delim: string }
  | { kind: "strikethrough"; children: InlineNode[]; delim: string }
  | { kind: "underline"; children: InlineNode[] }
  | { kind: "spoiler"; children: InlineNode[] }
  | { kind: "inline_code"; raw: string; text: string }
  | {
      kind: "link";
      children: InlineNode[];
      href: string;
      misleading: boolean;
      raw: string;
      safe: boolean;
    }
  | { kind: "image"; alt: string; href: string; raw: string; safe: boolean }
  | { kind: "mention"; index: number; text: string };

export type BlockNode =
  | { kind: "paragraph"; lines: InlineNode[][] }
  | { kind: "heading"; level: number; children: InlineNode[] }
  | { kind: "code_block"; language: string; code: string; raw: string }
  | { kind: "blockquote"; lines: InlineNode[][] }
  | {
      kind: "list";
      ordered: boolean;
      start: number;
      items: { marker: number; children: InlineNode[] }[];
    }
  | {
      kind: "table";
      headers: InlineNode[][];
      raw: string;
      rows: InlineNode[][][];
    };

const ESCAPABLE = new Set([
  "*",
  "_",
  "~",
  "`",
  "[",
  "]",
  "(",
  ")",
  "|",
  "\\",
  "<",
  ">",
  "#",
  "-",
]);
const WORD_CHAR = /[\p{L}\p{N}_]/u;
const URL_BOUNDARY_CHAR = /[\p{L}\p{N}]/u;
const SAFE_SCHEMES = new Set(["http:", "https:", "mailto:"]);
const MATRIX_TO_HOSTS = new Set(["matrix.to", "www.matrix.to"]);
const DOMAIN_LIKE =
  /(?:https?:\/\/|www\.)[^\s)]+|\b[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,24}\b/giu;
const RAW_URL_START = /(?:https?:\/\/|www\.)/giu;
const RAW_URL_PREFIX = /^(?:https?:\/\/|www\.)/i;

/** Scans one raw URL starting at `start` (assumed to start with `http://`, `https://`, or `www.`), balancing parens. */
function scanRawUrlEnd(text: string, start: number, prefixLen: number): number {
  let i = start + prefixLen;
  let parenDepth = 0;
  while (i < text.length) {
    const ch = text[i] ?? "";
    if (/\s/.test(ch) || ch === "<" || ch === ">") {
      break;
    }
    if (ch === "(") {
      parenDepth += 1;
    } else if (ch === ")") {
      if (parenDepth === 0) {
        break;
      }
      parenDepth -= 1;
    }
    i += 1;
  }
  while (i > start && /[.,;:!?"'\]}]/.test(text[i - 1] ?? "")) {
    i -= 1;
  }
  return i;
}

/** Finds raw URL character spans in `text`, allowing balanced parentheses inside URLs while excluding trailing `)`. */
export function rawUrlSpans(text: string): [number, number][] {
  const spans: [number, number][] = [];
  for (const match of text.matchAll(RAW_URL_START)) {
    const start = match.index;
    const end = scanRawUrlEnd(text, start, match[0].length);
    if (end > start + match[0].length) {
      spans.push([start, end]);
    }
  }
  return spans;
}

const normalizeHost = (host: string) =>
  host.toLowerCase().replace(/^www\./, "");

/** Whether `href` is an allowed outbound link URL (http/https/mailto) and NOT a `matrix.to` mention pill spoofing URL. */
function isSafeOutboundUrl(href: string): boolean {
  const trimmed = href.trim();
  if (trimmed.length === 0 || /\s/.test(trimmed)) {
    return false;
  }
  const parsed = URL.parse(trimmed);
  if (parsed === null || !SAFE_SCHEMES.has(parsed.protocol)) {
    return false;
  }
  if (parsed.protocol === "mailto:") {
    return parsed.pathname.length > 0;
  }
  return (
    parsed.hostname.length > 0 &&
    !MATRIX_TO_HOSTS.has(parsed.hostname.toLowerCase())
  );
}

/** True when a link's label looks like a URL or domain (any 2-24 char TLD) that differs from `href`'s actual host. */
function isMisleadingLinkLabel(label: string, href: string): boolean {
  const parsedHref = URL.parse(href.trim());
  if (parsedHref === null || parsedHref.protocol === "mailto:") {
    return false;
  }
  const targetHost = normalizeHost(parsedHref.hostname);
  for (const match of label.matchAll(DOMAIN_LIKE)) {
    const candidate = match[0];
    const parsedLabel = URL.parse(
      /^https?:\/\//i.test(candidate) ? candidate : `https://${candidate}`
    );
    if (
      parsedLabel !== null &&
      parsedLabel.hostname.length > 0 &&
      normalizeHost(parsedLabel.hostname) !== targetHost
    ) {
      return true;
    }
  }
  return false;
}

const isWordBoundaryBefore = (s: string, i: number) =>
  i === 0 || !WORD_CHAR.test(s[i - 1] ?? "");
const isWordBoundaryAfter = (s: string, end: number) =>
  end >= s.length || !WORD_CHAR.test(s[end] ?? "");
const isUrlBoundaryBefore = (s: string, i: number) =>
  i === 0 || !URL_BOUNDARY_CHAR.test(s[i - 1] ?? "");

/** Finds the closing backtick run for an inline code span starting at `i` (where `s[i] === "\`"`). */
export function findInlineCodeSpan(
  s: string,
  i: number
): { close: number; ticks: number } | undefined {
  let ticks = 1;
  while (s[i + ticks] === "`") {
    ticks += 1;
  }
  const close = s.indexOf("`".repeat(ticks), i + ticks);
  return close === -1 ? undefined : { close, ticks };
}

/** Matches a bare raw URL starting at `i` if at a URL boundary, returning its end offset and prefix length. */
function matchRawUrlAt(
  s: string,
  i: number
): { end: number; prefixLen: number } | undefined {
  const ch = s[i] ?? "";
  if (
    (ch !== "h" && ch !== "H" && ch !== "w" && ch !== "W") ||
    !isUrlBoundaryBefore(s, i)
  ) {
    return undefined;
  }
  const prefix = RAW_URL_PREFIX.exec(s.slice(i))?.[0];
  if (prefix === undefined) {
    return undefined;
  }
  const end = scanRawUrlEnd(s, i, prefix.length);
  return end > i + prefix.length
    ? { end, prefixLen: prefix.length }
    : undefined;
}

/** Finds closing delimiter `delim` starting at `from`, skipping backslash escapes, requiring non-space before close. */
function findClosingDelim(
  s: string,
  from: number,
  delim: string,
  requireWordBoundaryAfter: boolean
): number {
  const isClosingAt = (pos: number) =>
    s.startsWith(delim, pos) &&
    pos > from &&
    !/\s/.test(s[pos - 1] ?? "") &&
    // For single-char `*` or `~`, avoid matching inside `**` / `~~` runs.
    (delim.length > 1 || (s[pos + 1] !== delim && s[pos - 1] !== delim)) &&
    (!requireWordBoundaryAfter || isWordBoundaryAfter(s, pos + delim.length));

  let i = from;
  while (i <= s.length - delim.length) {
    if (s[i] === "\\" && i + 1 < s.length && ESCAPABLE.has(s[i + 1] ?? "")) {
      i += 2;
      continue;
    }
    if (s[i] === "`") {
      const span = findInlineCodeSpan(s, i);
      if (span !== undefined) {
        i = span.close + span.ticks;
        continue;
      }
    }
    const url = matchRawUrlAt(s, i);
    if (url !== undefined) {
      const cand = url.end - delim.length;
      if (cand >= i + url.prefixLen && isClosingAt(cand)) {
        return cand;
      }
      i = url.end;
      continue;
    }
    if (isClosingAt(i)) {
      return i;
    }
    i += 1;
  }
  return -1;
}

/** Finds the matching `)` for a Markdown link starting at `openParen`, allowing balanced nested parentheses. */
export function findBalancedParen(s: string, openParen: number): number {
  let depth = 0;
  for (let i = openParen; i < s.length; i += 1) {
    if (s[i] === "\\" && i + 1 < s.length) {
      i += 1;
      continue;
    }
    if (s[i] === "(") {
      depth += 1;
    } else if (s[i] === ")") {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    } else if (/\s/.test(s[i] ?? "")) {
      return -1;
    }
  }
  return -1;
}

/** Finds matching `]` for `[` at `openBracket`, skipping escapes and inline code. */
export function findMatchingBracket(s: string, openBracket: number): number {
  let depth = 0;
  for (let i = openBracket; i < s.length; i += 1) {
    if (s[i] === "\\" && i + 1 < s.length) {
      i += 1;
      continue;
    }
    if (s[i] === "`") {
      const span = findInlineCodeSpan(s, i);
      if (span !== undefined) {
        i = span.close + span.ticks - 1;
        continue;
      }
    }
    if (s[i] === "[") {
      depth += 1;
    } else if (s[i] === "]") {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

export const plainOfInlines = (nodes: readonly InlineNode[]): string =>
  nodes
    .map((n) => {
      switch (n.kind) {
        case "text":
        case "inline_code":
        case "mention":
          return n.text;
        case "image":
          return n.alt;
        case "bold":
        case "italic":
        case "strikethrough":
        case "underline":
        case "spoiler":
        case "link":
          return plainOfInlines(n.children);
        default:
          return "";
      }
    })
    .join("");

function pushText(out: InlineNode[], chunk: string) {
  if (chunk.length === 0) {
    return;
  }
  const last = out.at(-1);
  if (last?.kind === "text") {
    last.text += chunk;
  } else {
    out.push({ kind: "text", text: chunk });
  }
}

interface InlineMatch {
  next: number;
  nodes: InlineNode[];
}

function tryInlineCode(s: string, i: number): InlineMatch | undefined {
  const span = findInlineCodeSpan(s, i);
  if (span === undefined || span.close <= i + span.ticks) {
    return undefined;
  }
  let code = s.slice(i + span.ticks, span.close);
  if (
    code.length >= 2 &&
    code.startsWith(" ") &&
    code.endsWith(" ") &&
    code.trim() !== ""
  ) {
    code = code.slice(1, -1);
  }
  if (code.length === 0) {
    return undefined;
  }
  return {
    next: span.close + span.ticks,
    nodes: [
      {
        kind: "inline_code",
        raw: s.slice(i, span.close + span.ticks),
        text: code,
      },
    ],
  };
}

function tryUnderline(
  s: string,
  i: number,
  syntax: FormattingSyntax,
  insideLink: boolean
): InlineMatch | undefined {
  if (!s.startsWith("<u>", i)) {
    return undefined;
  }
  const close = s.indexOf("</u>", i + 3);
  if (close <= i + 3) {
    return undefined;
  }
  const inner = s.slice(i + 3, close);
  if (inner.trim() === "") {
    return undefined;
  }
  return {
    next: close + 4,
    nodes: [
      { kind: "underline", children: parseInlines(inner, syntax, insideLink) },
    ],
  };
}

function tryImage(s: string, i: number): InlineMatch | undefined {
  if (s[i] !== "!" || s[i + 1] !== "[") {
    return undefined;
  }
  const closeBracket = findMatchingBracket(s, i + 1);
  if (closeBracket <= i + 1 || s[closeBracket + 1] !== "(") {
    return undefined;
  }
  const closeParen = findBalancedParen(s, closeBracket + 1);
  if (closeParen <= closeBracket + 2) {
    return undefined;
  }
  const alt = s.slice(i + 2, closeBracket).trim();
  const href = s.slice(closeBracket + 2, closeParen).trim();
  return {
    next: closeParen + 1,
    nodes: [
      {
        kind: "image",
        alt,
        href,
        raw: s.slice(i, closeParen + 1),
        safe: isSafeOutboundUrl(href),
      },
    ],
  };
}

function tryLink(
  s: string,
  i: number,
  syntax: FormattingSyntax,
  insideLink: boolean
): InlineMatch | undefined {
  const closeBracket = findMatchingBracket(s, i);
  if (closeBracket <= i + 1 || s[closeBracket + 1] !== "(") {
    return undefined;
  }
  const closeParen = findBalancedParen(s, closeBracket + 1);
  if (closeParen <= closeBracket + 2) {
    return undefined;
  }
  const rawLabel = s.slice(i + 1, closeBracket);
  const href = s.slice(closeBracket + 2, closeParen).trim();
  const children = parseInlines(rawLabel, syntax, true);
  const labelPlain = plainOfInlines(children).trim();
  if (labelPlain.length === 0 || href.length === 0) {
    return undefined;
  }
  if (insideLink) {
    // Disallow nested links: flatten inner link into visible label text.
    return { next: closeParen + 1, nodes: children };
  }
  const safe = isSafeOutboundUrl(href);
  return {
    next: closeParen + 1,
    nodes: [
      {
        kind: "link",
        children,
        href,
        misleading: safe && isMisleadingLinkLabel(labelPlain, href),
        raw: s.slice(i, closeParen + 1),
        safe,
      },
    ],
  };
}

interface DelimRule {
  delim: string;
  kind: "bold" | "italic" | "spoiler" | "strikethrough";
  mode?: FormattingSyntax;
  wordBoundary: boolean | "whatsapp";
}

const DELIM_RULES: readonly DelimRule[] = [
  { delim: "||", kind: "spoiler", wordBoundary: false },
  { delim: "**", kind: "bold", wordBoundary: false },
  { delim: "__", kind: "bold", mode: "markdown", wordBoundary: true },
  { delim: "~~", kind: "strikethrough", wordBoundary: false },
  { delim: "~", kind: "strikethrough", mode: "whatsapp", wordBoundary: true },
  { delim: "*", kind: "italic", mode: "markdown", wordBoundary: false },
  { delim: "*", kind: "bold", mode: "whatsapp", wordBoundary: true },
  { delim: "_", kind: "italic", wordBoundary: true },
];

function tryDelimitedRule(
  s: string,
  i: number,
  rule: DelimRule,
  syntax: FormattingSyntax,
  insideLink: boolean
): InlineMatch | undefined {
  if (rule.mode !== undefined && rule.mode !== syntax) {
    return undefined;
  }
  const { delim } = rule;
  if (!s.startsWith(delim, i)) {
    return undefined;
  }
  if (delim.length === 1 && s[i + 1] === delim) {
    return undefined;
  }
  const needBoundary =
    rule.wordBoundary === true ||
    (rule.wordBoundary === "whatsapp" && syntax === "whatsapp");
  if (needBoundary && !isWordBoundaryBefore(s, i)) {
    return undefined;
  }
  if (/\s/.test(s[i + delim.length] ?? "")) {
    return undefined;
  }
  const close = findClosingDelim(s, i + delim.length, delim, needBoundary);
  if (close <= i + delim.length) {
    return undefined;
  }
  const inner = s.slice(i + delim.length, close);
  if (inner.trim() === "") {
    return undefined;
  }
  const children = parseInlines(inner, syntax, insideLink);
  const node: InlineNode =
    rule.kind === "spoiler"
      ? { kind: "spoiler", children }
      : { kind: rule.kind, children, delim };
  return { next: close + delim.length, nodes: [node] };
}

function tryInlineConstruct(
  s: string,
  i: number,
  syntax: FormattingSyntax,
  insideLink: boolean
): InlineMatch | undefined {
  const ch = s[i] ?? "";
  if (ch === "`") {
    return tryInlineCode(s, i);
  }
  if (ch === "<") {
    return tryUnderline(s, i, syntax, insideLink);
  }
  if (ch === "!") {
    return tryImage(s, i);
  }
  if (ch === "[") {
    return tryLink(s, i, syntax, insideLink);
  }
  for (const rule of DELIM_RULES) {
    const matched = tryDelimitedRule(s, i, rule, syntax, insideLink);
    if (matched !== undefined) {
      return matched;
    }
  }
  return undefined;
}

/** Parses one line of inline markup into `InlineNode[]`. `insideLink` flattens any nested `[a](b)`. */
export function parseInlines(
  s: string,
  syntax: FormattingSyntax,
  insideLink = false
): InlineNode[] {
  const out: InlineNode[] = [];
  let i = 0;
  while (i < s.length) {
    const ch = s[i] ?? "";

    // Backslash escape
    if (ch === "\\" && i + 1 < s.length && ESCAPABLE.has(s[i + 1] ?? "")) {
      pushText(out, s[i + 1] ?? "");
      i += 2;
      continue;
    }

    // Bare raw URL consumed atomically so delimiters inside URLs (like **, _, ~) never split them
    const url = matchRawUrlAt(s, i);
    if (url !== undefined) {
      pushText(out, s.slice(i, url.end));
      i = url.end;
      continue;
    }

    const matched = tryInlineConstruct(s, i, syntax, insideLink);
    if (matched !== undefined) {
      out.push(...matched.nodes);
      i = matched.next;
      continue;
    }

    pushText(out, ch);
    i += 1;
  }
  return out;
}
