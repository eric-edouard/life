import type { FormattingFeature } from "./chat-contract";

// Pure, spec-exact messaging formatter shared across Matrix bridges, Gmail, draft normalization, mention validation,
// and preview rendering. Mirrors the same block + inline grammar as iOS (`ChatFormattedText.swift`) and Android
// (`ChatFormatting.kt`), verified against `fixtures/messaging-formatting-cases.json`.

export type FormattingSyntax = "markdown" | "whatsapp";

/** Channels whose native wire body uses `*bold*`, `_italic_`, `~strike~`. Purely syntax flavor, never capabilities. */
const WHATSAPP_SYNTAX_CHANNELS = new Set([
  "whatsapp",
  "messenger",
  "instagram",
]);

export const syntaxOfChannel = (channel?: string): FormattingSyntax =>
  channel !== undefined && WHATSAPP_SYNTAX_CHANNELS.has(channel)
    ? "whatsapp"
    : "markdown";

export const isMailChannel = (channel: string): boolean =>
  channel === "mail" || channel === "gmail";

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
const FENCE_OPEN = /^(`{3,})([A-Za-z0-9_+-]*)\s*$/;
const HEADING = /^(#{1,6})\s+(.+)$/;
const UNORDERED_ITEM = /^[-*]\s+(.+)$/;
const ORDERED_ITEM = /^(\d{1,2})\.\s+(.+)$/;
const QUOTE_LINE = /^>(?:\s?(.*))?$/;
const TABLE_SEP = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const SAFE_SCHEMES = new Set(["http:", "https:", "mailto:"]);
const MATRIX_TO_HOSTS = new Set(["matrix.to", "www.matrix.to"]);
const DOMAIN_LIKE =
  /(?:https?:\/\/|www\.)[^\s)]+|\b[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.[a-z]{2,24}\b/giu;
const RAW_URL_START = /(?:https?:\/\/|www\.)/giu;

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
function rawUrlSpans(text: string): [number, number][] {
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
export function isSafeOutboundUrl(href: string): boolean {
  const trimmed = href.trim();
  if (!trimmed || /\s/.test(trimmed)) {
    return false;
  }
  const parsed = URL.parse(trimmed);
  if (!(parsed && SAFE_SCHEMES.has(parsed.protocol))) {
    return false;
  }
  if (parsed.protocol === "mailto:") {
    return parsed.pathname.length > 0;
  }
  return (
    Boolean(parsed.hostname) &&
    !MATRIX_TO_HOSTS.has(parsed.hostname.toLowerCase())
  );
}

/** True when a link's label looks like a URL or domain (any 2-24 char TLD) that differs from `href`'s actual host. */
export function isMisleadingLinkLabel(label: string, href: string): boolean {
  const parsedHref = URL.parse(href.trim());
  if (!parsedHref || parsedHref.protocol === "mailto:") {
    return false;
  }
  const targetHost = normalizeHost(parsedHref.hostname);
  for (const match of label.matchAll(DOMAIN_LIKE)) {
    const candidate = match[0];
    const parsedLabel = URL.parse(
      /^https?:\/\//i.test(candidate) ? candidate : `https://${candidate}`
    );
    if (
      parsedLabel &&
      parsedLabel.hostname.length > 0 &&
      normalizeHost(parsedLabel.hostname) !== targetHost
    ) {
      return true;
    }
  }
  return false;
}

const URL_BOUNDARY_CHAR = /[\p{L}\p{N}]/u;
const isWordBoundaryBefore = (s: string, i: number) =>
  i === 0 || !WORD_CHAR.test(s[i - 1] ?? "");
const isWordBoundaryAfter = (s: string, end: number) =>
  end >= s.length || !WORD_CHAR.test(s[end] ?? "");
const isUrlBoundaryBefore = (s: string, i: number) =>
  i === 0 || !URL_BOUNDARY_CHAR.test(s[i - 1] ?? "");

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
      // Skip over inline code spans so delimiters inside code don't close outer formatting.
      let ticks = 1;
      while (s[i + ticks] === "`") ticks += 1;
      const close = s.indexOf("`".repeat(ticks), i + ticks);
      if (close !== -1) {
        i = close + ticks;
        continue;
      }
    }
    if (
      (s[i] === "h" || s[i] === "H" || s[i] === "w" || s[i] === "W") &&
      isUrlBoundaryBefore(s, i)
    ) {
      const prefix = /^(?:https?:\/\/|www\.)/i.exec(s.slice(i))?.[0];
      if (prefix !== undefined) {
        const end = scanRawUrlEnd(s, i, prefix.length);
        if (end > i + prefix.length) {
          const cand = end - delim.length;
          if (cand >= i + prefix.length && isClosingAt(cand)) {
            return cand;
          }
          i = end;
          continue;
        }
      }
    }
    if (isClosingAt(i)) {
      return i;
    }
    i += 1;
  }
  return -1;
}

/** Finds the matching `)` for a Markdown link starting at `openParen`, allowing balanced nested parentheses. */
function findBalancedParen(s: string, openParen: number): number {
  let depth = 0;
  for (let i = openParen; i < s.length; i += 1) {
    if (s[i] === "\\" && i + 1 < s.length) {
      i += 1;
      continue;
    }
    if (s[i] === "(") depth += 1;
    else if (s[i] === ")") {
      depth -= 1;
      if (depth === 0) return i;
    } else if (/\s/.test(s[i] ?? "")) {
      return -1;
    }
  }
  return -1;
}

/** Finds matching `]` for `[` at `openBracket`, skipping escapes and inline code. */
function findMatchingBracket(s: string, openBracket: number): number {
  let depth = 0;
  for (let i = openBracket; i < s.length; i += 1) {
    if (s[i] === "\\" && i + 1 < s.length) {
      i += 1;
      continue;
    }
    if (s[i] === "`") {
      let ticks = 1;
      while (s[i + ticks] === "`") ticks += 1;
      const close = s.indexOf("`".repeat(ticks), i + ticks);
      if (close !== -1) {
        i = close + ticks - 1;
        continue;
      }
    }
    if (s[i] === "[") depth += 1;
    else if (s[i] === "]") {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

const plainOfInlines = (nodes: readonly InlineNode[]): string =>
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
  if (!chunk) return;
  const last = out.at(-1);
  if (last?.kind === "text") {
    last.text += chunk;
  } else {
    out.push({ kind: "text", text: chunk });
  }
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

    // Bare raw URL (http://, https://, www.) consumed atomically so delimiters inside URLs (like **, _, ~) never split them
    if (
      (ch === "h" || ch === "H" || ch === "w" || ch === "W") &&
      isUrlBoundaryBefore(s, i)
    ) {
      const rest = s.slice(i);
      const prefix = /^(?:https?:\/\/|www\.)/i.exec(rest)?.[0];
      if (prefix !== undefined) {
        const end = scanRawUrlEnd(s, i, prefix.length);
        if (end > i + prefix.length) {
          pushText(out, s.slice(i, end));
          i = end;
          continue;
        }
      }
    }

    // Inline code span (`...` or ``...``)
    if (ch === "`") {
      let ticks = 1;
      while (s[i + ticks] === "`") ticks += 1;
      const close = s.indexOf("`".repeat(ticks), i + ticks);
      if (close > i + ticks) {
        let code = s.slice(i + ticks, close);
        if (
          code.length >= 2 &&
          code.startsWith(" ") &&
          code.endsWith(" ") &&
          code.trim() !== ""
        ) {
          code = code.slice(1, -1);
        }
        if (code.length > 0) {
          out.push({
            kind: "inline_code",
            raw: s.slice(i, close + ticks),
            text: code,
          });
          i = close + ticks;
          continue;
        }
      }
    }

    // Balanced <u>...</u> (exact lowercase tag, zero attributes)
    if (s.startsWith("<u>", i)) {
      const close = s.indexOf("</u>", i + 3);
      if (close > i + 3) {
        const inner = s.slice(i + 3, close);
        if (inner.trim() !== "") {
          out.push({
            kind: "underline",
            children: parseInlines(inner, syntax, insideLink),
          });
          i = close + 4;
          continue;
        }
      }
    }

    // Remote image ![alt](url)
    if (ch === "!" && s[i + 1] === "[") {
      const closeBracket = findMatchingBracket(s, i + 1);
      if (closeBracket > i + 1 && s[closeBracket + 1] === "(") {
        const closeParen = findBalancedParen(s, closeBracket + 1);
        if (closeParen > closeBracket + 2) {
          const alt = s.slice(i + 2, closeBracket).trim();
          const href = s.slice(closeBracket + 2, closeParen).trim();
          out.push({
            kind: "image",
            alt,
            href,
            raw: s.slice(i, closeParen + 1),
            safe: isSafeOutboundUrl(href),
          });
          i = closeParen + 1;
          continue;
        }
      }
    }

    // Inline link [label](url)
    if (ch === "[") {
      const closeBracket = findMatchingBracket(s, i);
      if (closeBracket > i + 1 && s[closeBracket + 1] === "(") {
        const closeParen = findBalancedParen(s, closeBracket + 1);
        if (closeParen > closeBracket + 2) {
          const rawLabel = s.slice(i + 1, closeBracket);
          const href = s.slice(closeBracket + 2, closeParen).trim();
          const children = parseInlines(rawLabel, syntax, true);
          const labelPlain = plainOfInlines(children).trim();
          if (labelPlain.length > 0 && href.length > 0) {
            if (insideLink) {
              // Disallow nested links: flatten inner link into visible label text.
              out.push(...children);
            } else {
              const safe = isSafeOutboundUrl(href);
              out.push({
                kind: "link",
                children,
                href,
                misleading: safe && isMisleadingLinkLabel(labelPlain, href),
                raw: s.slice(i, closeParen + 1),
                safe,
              });
            }
            i = closeParen + 1;
            continue;
          }
        }
      }
    }

    // Spoiler ||...||
    if (s.startsWith("||", i) && !/\s/.test(s[i + 2] ?? "")) {
      const close = findClosingDelim(s, i + 2, "||", false);
      if (close > i + 2) {
        const inner = s.slice(i + 2, close);
        if (inner.trim() !== "") {
          out.push({
            kind: "spoiler",
            children: parseInlines(inner, syntax, insideLink),
          });
          i = close + 2;
          continue;
        }
      }
    }

    // Bold **...** (both modes) or __...__ (markdown mode only)
    if (s.startsWith("**", i) && !/\s/.test(s[i + 2] ?? "")) {
      const close = findClosingDelim(s, i + 2, "**", false);
      if (close > i + 2) {
        const inner = s.slice(i + 2, close);
        if (inner.trim() !== "") {
          out.push({
            kind: "bold",
            children: parseInlines(inner, syntax, insideLink),
            delim: "**",
          });
          i = close + 2;
          continue;
        }
      }
    }
    if (
      syntax === "markdown" &&
      s.startsWith("__", i) &&
      isWordBoundaryBefore(s, i) &&
      !/\s/.test(s[i + 2] ?? "")
    ) {
      const close = findClosingDelim(s, i + 2, "__", true);
      if (close > i + 2) {
        const inner = s.slice(i + 2, close);
        if (inner.trim() !== "") {
          out.push({
            kind: "bold",
            children: parseInlines(inner, syntax, insideLink),
            delim: "__",
          });
          i = close + 2;
          continue;
        }
      }
    }

    // Strikethrough ~~...~~ (both modes) or tight ~...~ (whatsapp mode)
    if (s.startsWith("~~", i) && !/\s/.test(s[i + 2] ?? "")) {
      const close = findClosingDelim(s, i + 2, "~~", false);
      if (close > i + 2) {
        const inner = s.slice(i + 2, close);
        if (inner.trim() !== "") {
          out.push({
            kind: "strikethrough",
            children: parseInlines(inner, syntax, insideLink),
            delim: "~~",
          });
          i = close + 2;
          continue;
        }
      }
    }
    if (
      syntax === "whatsapp" &&
      ch === "~" &&
      s[i + 1] !== "~" &&
      isWordBoundaryBefore(s, i) &&
      !/\s/.test(s[i + 1] ?? "")
    ) {
      const close = findClosingDelim(s, i + 1, "~", true);
      if (close > i + 1) {
        const inner = s.slice(i + 1, close);
        if (inner.trim() !== "") {
          out.push({
            kind: "strikethrough",
            children: parseInlines(inner, syntax, insideLink),
            delim: "~",
          });
          i = close + 1;
          continue;
        }
      }
    }

    // Single *...*: bold in whatsapp mode, italic in markdown mode
    if (
      ch === "*" &&
      s[i + 1] !== "*" &&
      (syntax === "markdown" || isWordBoundaryBefore(s, i)) &&
      !/\s/.test(s[i + 1] ?? "")
    ) {
      const close = findClosingDelim(s, i + 1, "*", syntax === "whatsapp");
      if (close > i + 1) {
        const inner = s.slice(i + 1, close);
        if (inner.trim() !== "") {
          out.push({
            kind: syntax === "whatsapp" ? "bold" : "italic",
            children: parseInlines(inner, syntax, insideLink),
            delim: "*",
          });
          i = close + 1;
          continue;
        }
      }
    }

    // Single _..._: italic in both modes (requires word boundaries so foo_bar_baz stays literal)
    if (
      ch === "_" &&
      s[i + 1] !== "_" &&
      isWordBoundaryBefore(s, i) &&
      !/\s/.test(s[i + 1] ?? "")
    ) {
      const close = findClosingDelim(s, i + 1, "_", true);
      if (close > i + 1) {
        const inner = s.slice(i + 1, close);
        if (inner.trim() !== "") {
          out.push({
            kind: "italic",
            children: parseInlines(inner, syntax, insideLink),
            delim: "_",
          });
          i = close + 1;
          continue;
        }
      }
    }

    pushText(out, ch);
    i += 1;
  }
  return out;
}

const splitTableRow = (line: string): string[] => {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
  return trimmed.split("|").map((c) => c.trim());
};

/** Parses `text` into `BlockNode[]`. Preserves literal constructs like `---`, `[ref]: url`, and empty quotes. */
export function parseMessageBlocks(
  text: string,
  syntax: FormattingSyntax
): BlockNode[] {
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  const blocks: BlockNode[] = [];
  let i = 0;

  const isBlockStart = (idx: number): boolean => {
    const line = lines[idx] ?? "";
    if (line.trim() === "") return true;
    if (FENCE_OPEN.test(line)) {
      const fence = FENCE_OPEN.exec(line)?.[1] ?? "```";
      for (let j = idx + 1; j < lines.length; j += 1) {
        if (
          (lines[j] ?? "").trim().startsWith(fence) &&
          (lines[j] ?? "").trim().replaceAll("`", "") === ""
        ) {
          return true;
        }
      }
      return false;
    }
    if (HEADING.test(line)) return true;
    if (UNORDERED_ITEM.test(line) || ORDERED_ITEM.test(line)) return true;
    if (
      QUOTE_LINE.test(line) &&
      (QUOTE_LINE.exec(line)?.[1] ?? "").trim() !== ""
    ) {
      return true;
    }
    if (
      line.includes("|") &&
      idx + 1 < lines.length &&
      TABLE_SEP.test(lines[idx + 1] ?? "")
    ) {
      return true;
    }
    return false;
  };

  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (line.trim() === "") {
      i += 1;
      continue;
    }

    // Fenced code block (requires matching closing fence; unclosed stays literal paragraph)
    const fenceMatch = FENCE_OPEN.exec(line);
    if (fenceMatch) {
      const fence = fenceMatch[1] ?? "```";
      const language = fenceMatch[2] ?? "";
      let closeIdx = -1;
      for (let j = i + 1; j < lines.length; j += 1) {
        const trimmed = (lines[j] ?? "").trim();
        if (trimmed.startsWith(fence) && trimmed.replaceAll("`", "") === "") {
          closeIdx = j;
          break;
        }
      }
      if (closeIdx > i) {
        const code = lines.slice(i + 1, closeIdx).join("\n");
        if (code.length > 0) {
          blocks.push({
            kind: "code_block",
            language,
            code,
            raw: lines.slice(i, closeIdx + 1).join("\n"),
          });
          i = closeIdx + 1;
          continue;
        }
      }
    }

    // ATX Heading
    const headingMatch = HEADING.exec(line);
    if (headingMatch) {
      const level = (headingMatch[1] ?? "#").length;
      const content = (headingMatch[2] ?? "").replace(/\s+#+\s*$/, "").trim();
      if (content.length > 0) {
        blocks.push({
          kind: "heading",
          level,
          children: parseInlines(content, syntax),
        });
        i += 1;
        continue;
      }
    }

    // GFM Table
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      TABLE_SEP.test(lines[i + 1] ?? "")
    ) {
      const headerCells = splitTableRow(line);
      const bodyRows: string[][] = [];
      let j = i + 2;
      while (j < lines.length) {
        const rowLine = lines[j] ?? "";
        if (rowLine.trim() === "" || !rowLine.includes("|")) break;
        bodyRows.push(splitTableRow(rowLine));
        j += 1;
      }
      if (headerCells.length > 0 && bodyRows.length > 0) {
        blocks.push({
          kind: "table",
          headers: headerCells.map((c) => parseInlines(c, syntax)),
          raw: lines.slice(i, j).join("\n"),
          rows: bodyRows.map((row) => row.map((c) => parseInlines(c, syntax))),
        });
        i = j;
        continue;
      }
    }

    // Blockquote (consecutive `>` lines; if all stripped lines are empty, keep literal paragraph)
    if (QUOTE_LINE.test(line)) {
      const quoteLines: string[] = [];
      let j = i;
      while (j < lines.length && QUOTE_LINE.test(lines[j] ?? "")) {
        quoteLines.push(QUOTE_LINE.exec(lines[j] ?? "")?.[1] ?? "");
        j += 1;
      }
      if (quoteLines.some((q) => q.trim() !== "")) {
        blocks.push({
          kind: "blockquote",
          lines: quoteLines.map((q) => parseInlines(q, syntax)),
        });
        i = j;
        continue;
      }
    }

    // Unordered list
    if (UNORDERED_ITEM.test(line)) {
      const items: { marker: number; children: InlineNode[] }[] = [];
      let j = i;
      while (j < lines.length) {
        const m = UNORDERED_ITEM.exec(lines[j] ?? "");
        if (!m) break;
        items.push({
          marker: items.length + 1,
          children: parseInlines(m[1] ?? "", syntax),
        });
        j += 1;
      }
      blocks.push({ kind: "list", ordered: false, start: 1, items });
      i = j;
      continue;
    }

    // Ordered list
    const ordFirst = ORDERED_ITEM.exec(line);
    if (ordFirst) {
      const start = Number(ordFirst[1] ?? 1);
      const items: { marker: number; children: InlineNode[] }[] = [];
      let j = i;
      while (j < lines.length) {
        const m = ORDERED_ITEM.exec(lines[j] ?? "");
        if (!m) break;
        items.push({
          marker: Number(m[1] ?? items.length + start),
          children: parseInlines(m[2] ?? "", syntax),
        });
        j += 1;
      }
      blocks.push({ kind: "list", ordered: true, start, items });
      i = j;
      continue;
    }

    // Paragraph: collect consecutive non-block lines
    const paraLines: InlineNode[][] = [];
    while (i < lines.length) {
      const cur = lines[i] ?? "";
      if (paraLines.length > 0 && isBlockStart(i)) break;
      if (cur.trim() === "") break;
      paraLines.push(parseInlines(cur, syntax));
      i += 1;
    }
    blocks.push({ kind: "paragraph", lines: paraLines });
  }
  return blocks;
}

const MENTION_WORD_CHAR = /[\p{L}\p{N}_]/u;

/**
 * Splits visible AST `text` nodes in `blocks` to tag each sequential `@name` in `mentions` (never inside code spans,
 * code blocks, images, links, or raw URLs). Returns the tagged blocks and the indices of `mentions` that matched.
 */
function tagMentionsInBlocks(
  blocks: BlockNode[],
  mentions: readonly { name: string }[]
): { blocks: BlockNode[]; matchedIndices: number[] } {
  if (mentions.length === 0) {
    return { blocks, matchedIndices: [] };
  }
  let nextIdx = 0;
  const matchedIndices: number[] = [];

  const splitText = (text: string): InlineNode[] => {
    if (nextIdx >= mentions.length) {
      return [{ kind: "text", text }];
    }
    const urlSpans = rawUrlSpans(text);
    const insideUrl = (at: number, end: number) =>
      urlSpans.some(([s, e]) => at >= s && end <= e);

    const out: InlineNode[] = [];
    let pos = 0;
    while (nextIdx < mentions.length) {
      const m = mentions[nextIdx];
      if (!m) break;
      const tag = `@${m.name}`;
      let at = text.indexOf(tag, pos);
      while (
        at !== -1 &&
        (MENTION_WORD_CHAR.test(text[at + tag.length] ?? "") ||
          insideUrl(at, at + tag.length))
      ) {
        at = text.indexOf(tag, at + 1);
      }
      if (at === -1) {
        break;
      }
      if (at > pos) {
        out.push({ kind: "text", text: text.slice(pos, at) });
      }
      out.push({ kind: "mention", index: nextIdx, text: tag });
      matchedIndices.push(nextIdx);
      nextIdx += 1;
      pos = at + tag.length;
    }
    if (pos < text.length) {
      out.push({ kind: "text", text: text.slice(pos) });
    }
    return out.length > 0 ? out : [{ kind: "text", text }];
  };

  const walkInlines = (nodes: InlineNode[]): InlineNode[] => {
    const out: InlineNode[] = [];
    for (const node of nodes) {
      if (node.kind === "text") {
        out.push(...splitText(node.text));
      } else if (
        node.kind === "inline_code" ||
        node.kind === "image" ||
        node.kind === "link" ||
        node.kind === "mention"
      ) {
        // Never match mentions inside code, images, or link labels/destinations (prevents nested <a> anchors).
        out.push(node);
      } else {
        out.push({ ...node, children: walkInlines(node.children) });
      }
    }
    return out;
  };

  const tagged = blocks.map((b): BlockNode => {
    switch (b.kind) {
      case "code_block":
        return b;
      case "heading":
        return { ...b, children: walkInlines(b.children) };
      case "paragraph":
      case "blockquote":
        return { ...b, lines: b.lines.map(walkInlines) };
      case "list":
        return {
          ...b,
          items: b.items.map((item) => ({
            ...item,
            children: walkInlines(item.children),
          })),
        };
      case "table":
        return {
          ...b,
          headers: b.headers.map(walkInlines),
          rows: b.rows.map((r) => r.map(walkInlines)),
        };
      default:
        return b;
    }
  });
  return { blocks: tagged, matchedIndices };
}

/**
 * Shared AST-backed mention matcher for proposal validation (`draft.ts`), hand-editing (`hand-edit.ts`), and Matrix
 * delivery (`matrix-content.ts`): finds only mentions occurring in visible text nodes (never inside code or link URLs).
 */
export function visibleMentionsAt(
  text: string,
  mentions: readonly { name: string }[],
  syntax: FormattingSyntax = "markdown"
): number[] {
  if (mentions.length === 0) {
    return [];
  }
  const blocks = parseMessageBlocks(text, syntax);
  return tagMentionsInBlocks(blocks, mentions).matchedIndices;
}

const escapeHtml = (s: string) =>
  s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

const linkAsPlain = (label: string, href: string, safe: boolean) => {
  if (!safe) {
    return label;
  }
  const cleanHref = href.trim();
  if (
    label === cleanHref ||
    label === cleanHref.replace(/^mailto:/, "") ||
    label === cleanHref.replace(/^https?:\/\//, "")
  ) {
    return label;
  }
  return `${label} (${cleanHref})`;
};

const imageAsPlain = (alt: string, href: string, safe: boolean) => {
  if (alt && safe) return `${alt} (${href})`;
  return alt || (safe ? href : "");
};

function renderInlinesPlain(nodes: readonly InlineNode[]): string {
  return nodes
    .map((n) => {
      switch (n.kind) {
        case "text":
        case "inline_code":
        case "mention":
          return n.text;
        case "image":
          return imageAsPlain(n.alt, n.href, n.safe);
        case "link":
          return linkAsPlain(renderInlinesPlain(n.children), n.href, n.safe);
        case "bold":
        case "italic":
        case "strikethrough":
        case "underline":
        case "spoiler":
          return renderInlinesPlain(n.children);
        default:
          return "";
      }
    })
    .join("");
}

function renderTablePlain(
  headers: readonly InlineNode[][],
  rows: readonly InlineNode[][][],
  renderCell: (nodes: readonly InlineNode[]) => string
): string {
  const head = headers.map(renderCell);
  return rows
    .map((row) =>
      row
        .map((cell, idx) => {
          const val = renderCell(cell);
          const col = head[idx] ?? "";
          return col.length > 0 && val.length > 0 ? `${col}: ${val}` : val;
        })
        .filter(Boolean)
        .join(" · ")
    )
    .filter(Boolean)
    .join("\n");
}

function renderBlocksPlain(blocks: readonly BlockNode[]): string {
  return blocks
    .map((b) => {
      switch (b.kind) {
        case "paragraph":
          return b.lines.map(renderInlinesPlain).join("\n");
        case "heading":
          return renderInlinesPlain(b.children);
        case "code_block":
          return b.code;
        case "blockquote":
          return b.lines.map((l) => `> ${renderInlinesPlain(l)}`).join("\n");
        case "list":
          return b.items
            .map((item, idx) =>
              b.ordered
                ? `${item.marker || b.start + idx}. ${renderInlinesPlain(item.children)}`
                : `- ${renderInlinesPlain(item.children)}`
            )
            .join("\n");
        case "table":
          return renderTablePlain(b.headers, b.rows, renderInlinesPlain);
        default:
          return "";
      }
    })
    .join("\n\n");
}

function renderInlinesBody(
  nodes: readonly InlineNode[],
  supported: ReadonlySet<FormattingFeature>,
  syntax: FormattingSyntax,
  preserveLiteral: boolean,
  emitNative: boolean
): string {
  const recurse = (children: readonly InlineNode[]) =>
    renderInlinesBody(children, supported, syntax, preserveLiteral, emitNative);
  return nodes
    .map((n) => {
      switch (n.kind) {
        case "text":
        case "mention":
          return n.text;
        case "inline_code":
          if (supported.has("inline_code")) {
            return emitNative ? `\`${n.text}\`` : n.text;
          }
          return preserveLiteral ? n.raw : n.text;
        case "bold": {
          const inner = recurse(n.children);
          if (supported.has("bold")) {
            if (!emitNative) return inner;
            return syntax === "whatsapp" ? `*${inner}*` : `**${inner}**`;
          }
          return preserveLiteral ? `${n.delim}${inner}${n.delim}` : inner;
        }
        case "italic": {
          const inner = recurse(n.children);
          if (supported.has("italic")) {
            return emitNative ? `_${inner}_` : inner;
          }
          return preserveLiteral ? `${n.delim}${inner}${n.delim}` : inner;
        }
        case "strikethrough": {
          const inner = recurse(n.children);
          if (supported.has("strikethrough")) {
            if (!emitNative) return inner;
            return syntax === "whatsapp" ? `~${inner}~` : `~~${inner}~~`;
          }
          return preserveLiteral ? `${n.delim}${inner}${n.delim}` : inner;
        }
        case "underline": {
          const inner = recurse(n.children);
          if (supported.has("underline")) {
            return emitNative ? `<u>${inner}</u>` : inner;
          }
          return preserveLiteral ? `<u>${inner}</u>` : inner;
        }
        case "spoiler": {
          const inner = recurse(n.children);
          if (supported.has("spoiler")) {
            return emitNative ? `||${inner}||` : inner;
          }
          return preserveLiteral ? `||${inner}||` : inner;
        }
        case "image":
          return preserveLiteral ? n.raw : imageAsPlain(n.alt, n.href, n.safe);
        case "link": {
          if (supported.has("inline_link") && n.safe && !n.misleading) {
            const label = recurse(n.children);
            return emitNative
              ? `[${label}](${n.href})`
              : linkAsPlain(label, n.href, n.safe);
          }
          if (preserveLiteral) {
            return n.raw;
          }
          return linkAsPlain(recurse(n.children), n.href, n.safe);
        }
        default:
          return "";
      }
    })
    .join("");
}

function renderBlocksBody(
  blocks: readonly BlockNode[],
  supported: ReadonlySet<FormattingFeature>,
  syntax: FormattingSyntax,
  preserveLiteral: boolean,
  emitNative: boolean
): string {
  const inline = (nodes: readonly InlineNode[]) =>
    renderInlinesBody(nodes, supported, syntax, preserveLiteral, emitNative);
  return blocks
    .map((b) => {
      switch (b.kind) {
        case "paragraph":
          return b.lines.map(inline).join("\n");
        case "heading": {
          const inner = inline(b.children);
          if (supported.has("headers")) {
            return emitNative ? `${"#".repeat(b.level)} ${inner}` : inner;
          }
          if (preserveLiteral) {
            return `${"#".repeat(b.level)} ${inner}`;
          }
          if (emitNative && supported.has("bold")) {
            return syntax === "whatsapp" ? `*${inner}*` : `**${inner}**`;
          }
          return inner;
        }
        case "code_block":
          if (supported.has("code_block")) {
            return emitNative
              ? `\`\`\`${b.language}\n${b.code}\n\`\`\``
              : b.code;
          }
          return preserveLiteral ? b.raw : b.code;
        case "blockquote":
          return b.lines.map((l) => `> ${inline(l)}`).join("\n");
        case "list":
          return b.items
            .map((item, idx) =>
              b.ordered
                ? `${item.marker || b.start + idx}. ${inline(item.children)}`
                : `- ${inline(item.children)}`
            )
            .join("\n");
        case "table":
          if (emitNative && supported.has("headers") && syntax === "markdown") {
            const head = b.headers.map(inline);
            const sep = head.map(() => "---");
            const rows = b.rows.map((r) => `| ${r.map(inline).join(" | ")} |`);
            return [
              `| ${head.join(" | ")} |`,
              `| ${sep.join(" | ")} |`,
              ...rows,
            ].join("\n");
          }
          return preserveLiteral
            ? b.raw
            : renderTablePlain(b.headers, b.rows, inline);
        default:
          return "";
      }
    })
    .join("\n\n");
}

function renderBlocksNative(
  blocks: readonly BlockNode[],
  supported: ReadonlySet<FormattingFeature>,
  syntax: FormattingSyntax,
  preserveLiteral = false
): string {
  return renderBlocksBody(blocks, supported, syntax, preserveLiteral, true);
}

interface HtmlState {
  hasRichHtml: boolean;
  isEmail: boolean;
  preserveLiteral: boolean;
  supported: ReadonlySet<FormattingFeature>;
  users: readonly string[];
}

function renderInlinesHtml(
  nodes: readonly InlineNode[],
  state: HtmlState
): string {
  return nodes
    .map((n) => {
      switch (n.kind) {
        case "text":
          return escapeHtml(n.text);
        case "mention": {
          state.hasRichHtml = true;
          const user = state.users[n.index] ?? "";
          return `<a href="https://matrix.to/#/${escapeHtml(user)}">${escapeHtml(n.text)}</a>`;
        }
        case "inline_code":
          if (state.supported.has("inline_code")) {
            state.hasRichHtml = true;
            return `<code>${escapeHtml(n.text)}</code>`;
          }
          return escapeHtml(state.preserveLiteral ? n.raw : n.text);
        case "bold": {
          const inner = renderInlinesHtml(n.children, state);
          if (state.supported.has("bold")) {
            state.hasRichHtml = true;
            return `<strong>${inner}</strong>`;
          }
          return state.preserveLiteral
            ? `${escapeHtml(n.delim)}${inner}${escapeHtml(n.delim)}`
            : inner;
        }
        case "italic": {
          const inner = renderInlinesHtml(n.children, state);
          if (state.supported.has("italic")) {
            state.hasRichHtml = true;
            return `<em>${inner}</em>`;
          }
          return state.preserveLiteral
            ? `${escapeHtml(n.delim)}${inner}${escapeHtml(n.delim)}`
            : inner;
        }
        case "strikethrough": {
          const inner = renderInlinesHtml(n.children, state);
          if (state.supported.has("strikethrough")) {
            state.hasRichHtml = true;
            return `<del>${inner}</del>`;
          }
          return state.preserveLiteral
            ? `${escapeHtml(n.delim)}${inner}${escapeHtml(n.delim)}`
            : inner;
        }
        case "underline": {
          const inner = renderInlinesHtml(n.children, state);
          if (state.supported.has("underline")) {
            state.hasRichHtml = true;
            return `<u>${inner}</u>`;
          }
          return state.preserveLiteral ? `&lt;u&gt;${inner}&lt;/u&gt;` : inner;
        }
        case "spoiler": {
          const inner = renderInlinesHtml(n.children, state);
          if (state.supported.has("spoiler")) {
            state.hasRichHtml = true;
            return `<span data-mx-spoiler>${inner}</span>`;
          }
          return state.preserveLiteral ? `||${inner}||` : inner;
        }
        case "image":
          return escapeHtml(
            state.preserveLiteral ? n.raw : imageAsPlain(n.alt, n.href, n.safe)
          );
        case "link": {
          if (state.supported.has("inline_link") && n.safe && !n.misleading) {
            state.hasRichHtml = true;
            const inner = renderInlinesHtml(n.children, state);
            return `<a href="${escapeHtml(n.href)}">${inner}</a>`;
          }
          if (state.preserveLiteral) {
            return escapeHtml(n.raw);
          }
          const plain = renderInlinesPlain(n.children);
          return escapeHtml(linkAsPlain(plain, n.href, n.safe));
        }
        default:
          return "";
      }
    })
    .join("");
}

function renderBlocksHtml(
  blocks: readonly BlockNode[],
  state: HtmlState
): string {
  const parts = blocks.map((b) => {
    switch (b.kind) {
      case "paragraph": {
        const inner = b.lines
          .map((l) => renderInlinesHtml(l, state))
          .join("<br>");
        return state.isEmail ? `<p>${inner}</p>` : inner;
      }
      case "heading": {
        const inner = renderInlinesHtml(b.children, state);
        if (state.supported.has("headers")) {
          state.hasRichHtml = true;
          return `<h${b.level}>${inner}</h${b.level}>`;
        }
        if (state.preserveLiteral) {
          const lit = `${"#".repeat(b.level)} ${inner}`;
          return state.isEmail ? `<p>${lit}</p>` : lit;
        }
        if (state.supported.has("bold")) {
          state.hasRichHtml = true;
          return state.isEmail
            ? `<p><strong>${inner}</strong></p>`
            : `<strong>${inner}</strong>`;
        }
        return state.isEmail ? `<p>${inner}</p>` : inner;
      }
      case "code_block": {
        if (state.supported.has("code_block")) {
          state.hasRichHtml = true;
          const cls = b.language
            ? ` class="language-${escapeHtml(b.language)}"`
            : "";
          return `<pre><code${cls}>${escapeHtml(b.code)}</code></pre>`;
        }
        return escapeHtml(state.preserveLiteral ? b.raw : b.code).replaceAll(
          "\n",
          "<br>"
        );
      }
      case "blockquote": {
        const inner = b.lines
          .map((l) => renderInlinesHtml(l, state))
          .join("<br>");
        if (state.supported.has("blockquote")) {
          state.hasRichHtml = true;
          return `<blockquote>${state.isEmail ? `<p>${inner}</p>` : inner}</blockquote>`;
        }
        const prefixed = b.lines
          .map((l) => `&gt; ${renderInlinesHtml(l, state)}`)
          .join("<br>");
        return state.isEmail ? `<p>${prefixed}</p>` : prefixed;
      }
      case "list": {
        const supported = b.ordered
          ? state.supported.has("ordered_list")
          : state.supported.has("unordered_list");
        if (supported) {
          state.hasRichHtml = true;
          const items = b.items
            .map(
              (item) => `<li>${renderInlinesHtml(item.children, state)}</li>`
            )
            .join("");
          if (b.ordered) {
            return b.start !== 1
              ? `<ol start="${b.start}">${items}</ol>`
              : `<ol>${items}</ol>`;
          }
          return `<ul>${items}</ul>`;
        }
        const lines = b.items
          .map((item, idx) =>
            b.ordered
              ? `${item.marker || b.start + idx}. ${renderInlinesHtml(item.children, state)}`
              : `- ${renderInlinesHtml(item.children, state)}`
          )
          .join("<br>");
        return state.isEmail ? `<p>${lines}</p>` : lines;
      }
      case "table": {
        if (state.isEmail) {
          state.hasRichHtml = true;
          const th = b.headers
            .map((h) => `<th>${renderInlinesHtml(h, state)}</th>`)
            .join("");
          const trs = b.rows
            .map(
              (r) =>
                `<tr>${r.map((c) => `<td>${renderInlinesHtml(c, state)}</td>`).join("")}</tr>`
            )
            .join("");
          return `<table><thead><tr>${th}</tr></thead><tbody>${trs}</tbody></table>`;
        }
        if (state.preserveLiteral) {
          return escapeHtml(b.raw).replaceAll("\n", "<br>");
        }
        const lines = renderTablePlain(b.headers, b.rows, (c) =>
          renderInlinesHtml(c, state)
        ).replaceAll("\n", "<br>");
        return lines;
      }
      default:
        return "";
    }
  });
  if (state.isEmail) {
    return parts.join("");
  }
  // Matrix HTML: separate adjacent paragraphs/inline blocks with `<br><br>`, block tags flow cleanly.
  let out = "";
  for (let i = 0; i < blocks.length; i += 1) {
    const part = parts[i] ?? "";
    if (i > 0) {
      const prev = blocks[i - 1];
      const cur = blocks[i];
      const prevIsHtmlBlock =
        prev !== undefined && isRenderedHtmlBlock(prev, state.supported);
      const curIsHtmlBlock =
        cur !== undefined && isRenderedHtmlBlock(cur, state.supported);
      if (!(prevIsHtmlBlock || curIsHtmlBlock)) {
        out += "<br><br>";
      } else if (!prevIsHtmlBlock && curIsHtmlBlock) {
        out += "<br>";
      }
    }
    out += part;
  }
  return out;
}

function isRenderedHtmlBlock(
  b: BlockNode,
  supported: ReadonlySet<FormattingFeature>
): boolean {
  switch (b.kind) {
    case "code_block":
      return supported.has("code_block");
    case "blockquote":
      return supported.has("blockquote");
    case "list":
      return b.ordered
        ? supported.has("ordered_list")
        : supported.has("unordered_list");
    case "heading":
      return supported.has("headers");
    case "paragraph":
    case "table":
      return false;
    default:
      return false;
  }
}

const enforceNonEmpty = (original: string, rendered: string): string =>
  original.trim() !== "" && rendered.trim() === "" ? original : rendered;

/** Plain-text degradation of Markdown/WhatsApp text, preserving non-empty input. */
export function formatPlainText(
  text: string,
  syntax: FormattingSyntax = "markdown"
): string {
  const blocks = parseMessageBlocks(text, syntax);
  return enforceNonEmpty(text, renderBlocksPlain(blocks));
}

/**
 * Finds exact source character ranges `[start, end]` in `text` for each sequential mention in `mentions`, skipping
 * fenced code blocks, inline code spans, Markdown links/images, and balanced-paren raw URLs. Used for verbatim
 * plain-approved delivery with mentions so original characters and line breaks are never altered.
 */
function mentionSpansInSource(
  text: string,
  mentions: readonly { name: string }[]
): { end: number; index: number; start: number }[] {
  if (mentions.length === 0) {
    return [];
  }
  const excluded: [number, number][] = [];
  // 1. Fenced code blocks (line-by-line, preserving exact char offsets)
  let lineStart = 0;
  let openFence: string | undefined;
  let fenceStart = -1;
  while (lineStart <= text.length) {
    const nl = text.indexOf("\n", lineStart);
    const lineEnd = nl === -1 ? text.length : nl;
    const rawLine = text.slice(lineStart, lineEnd).replace(/\r$/, "");
    if (openFence === undefined) {
      const m = FENCE_OPEN.exec(rawLine);
      if (m) {
        openFence = m[1] ?? "```";
        fenceStart = lineStart;
      }
    } else {
      const trimmed = rawLine.trim();
      if (trimmed.startsWith(openFence) && trimmed.replaceAll("`", "") === "") {
        excluded.push([fenceStart, lineEnd]);
        openFence = undefined;
        fenceStart = -1;
      }
    }
    if (nl === -1) break;
    lineStart = nl + 1;
  }

  const isInsideExcluded = (idx: number) =>
    excluded.some(([s, e]) => idx >= s && idx < e);

  // 2. Inline code spans, Markdown links/images
  let i = 0;
  while (i < text.length) {
    if (isInsideExcluded(i)) {
      i += 1;
      continue;
    }
    if (text[i] === "\\" && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (text[i] === "`") {
      let ticks = 1;
      while (text[i + ticks] === "`") ticks += 1;
      const close = text.indexOf("`".repeat(ticks), i + ticks);
      if (close > i + ticks) {
        excluded.push([i, close + ticks]);
        i = close + ticks;
        continue;
      }
    }
    if (text[i] === "!" && text[i + 1] === "[") {
      const cb = findMatchingBracket(text, i + 1);
      if (cb > i + 1 && text[cb + 1] === "(") {
        const cp = findBalancedParen(text, cb + 1);
        if (cp > cb + 2) {
          excluded.push([i, cp + 1]);
          i = cp + 1;
          continue;
        }
      }
    }
    if (text[i] === "[") {
      const cb = findMatchingBracket(text, i);
      if (cb > i + 1 && text[cb + 1] === "(") {
        const cp = findBalancedParen(text, cb + 1);
        if (cp > cb + 2) {
          excluded.push([i, cp + 1]);
          i = cp + 1;
          continue;
        }
      }
    }
    i += 1;
  }

  // 3. Balanced-paren raw URLs
  for (const span of rawUrlSpans(text)) {
    excluded.push(span);
  }

  const overlapsExcluded = (start: number, end: number) =>
    excluded.some(([s, e]) => start < e && end > s);

  const found: { end: number; index: number; start: number }[] = [];
  let pos = 0;
  for (let idx = 0; idx < mentions.length; idx += 1) {
    const m = mentions[idx];
    if (!m) break;
    const tag = `@${m.name}`;
    let at = text.indexOf(tag, pos);
    while (
      at !== -1 &&
      (MENTION_WORD_CHAR.test(text[at + tag.length] ?? "") ||
        overlapsExcluded(at, at + tag.length))
    ) {
      at = text.indexOf(tag, at + 1);
    }
    if (at === -1) break;
    found.push({ end: at + tag.length, index: idx, start: at });
    pos = at + tag.length;
  }
  return found;
}

function spliceLiteralMentionsHtml(
  text: string,
  spans: readonly { end: number; index: number; start: number }[],
  users: readonly string[]
): string {
  let html = "";
  let pos = 0;
  for (const span of spans) {
    if (span.start > pos) {
      html += escapeHtml(text.slice(pos, span.start)).replaceAll("\n", "<br>");
    }
    const user = users[span.index] ?? "";
    html += `<a href="https://matrix.to/#/${escapeHtml(user)}">${escapeHtml(text.slice(span.start, span.end))}</a>`;
    pos = span.end;
  }
  if (pos < text.length) {
    html += escapeHtml(text.slice(pos)).replaceAll("\n", "<br>");
  }
  return html;
}

const codeProtectsMention = (
  code: string,
  mentions?: readonly { name: string }[]
): boolean =>
  Boolean(
    mentions &&
    mentions.some((m) => {
      const tag = `@${m.name}`;
      let at = code.indexOf(tag);
      while (at !== -1) {
        if (!MENTION_WORD_CHAR.test(code[at + tag.length] ?? "")) {
          return true;
        }
        at = code.indexOf(tag, at + 1);
      }
      return false;
    })
  );

/**
 * Normalizes an agent-authored proposal at ask time (`draft-ask.ts`) against the chat's verified formatting features
 * and syntax flavor, so what the owner sees on the card, copies on `sendBlocked`, and sends are identical.
 * Preserves code delimiters around declared `@mentions` when stripping code on plain platforms so delivery cannot
 * accidentally attach a mention to a formerly code-protected occurrence.
 * Never call on owner-typed, forwarded, or hand-edited text.
 */
export function normalizeDraftText(
  text: string,
  formatting: readonly FormattingFeature[] | undefined,
  syntax: FormattingSyntax,
  mentions?: readonly { name: string }[]
): string {
  const blocks = parseMessageBlocks(text, syntax);
  const supported = formatting
    ? new Set(formatting)
    : new Set<FormattingFeature>();
  const protectMentionCode = (b: BlockNode): BlockNode => {
    const keepInline = (nodes: InlineNode[]): InlineNode[] =>
      nodes.map((n) => {
        if (
          n.kind === "inline_code" &&
          !supported.has("inline_code") &&
          codeProtectsMention(n.text, mentions)
        ) {
          return { kind: "text", text: n.raw };
        }
        if (
          n.kind === "link" &&
          !(supported.has("inline_link") && n.safe && !n.misleading) &&
          codeProtectsMention(plainOfInlines(n.children), mentions)
        ) {
          return { kind: "text", text: n.raw };
        }
        if (n.kind === "image" && codeProtectsMention(n.alt, mentions)) {
          return { kind: "text", text: n.raw };
        }
        if (
          n.kind === "text" ||
          n.kind === "inline_code" ||
          n.kind === "image" ||
          n.kind === "mention"
        ) {
          return n;
        }
        return { ...n, children: keepInline(n.children) };
      });
    switch (b.kind) {
      case "code_block":
        return !supported.has("code_block") &&
          codeProtectsMention(b.code, mentions)
          ? { kind: "paragraph", lines: [[{ kind: "text", text: b.raw }]] }
          : b;
      case "heading":
        return { ...b, children: keepInline(b.children) };
      case "paragraph":
      case "blockquote":
        return { ...b, lines: b.lines.map(keepInline) };
      case "list":
        return {
          ...b,
          items: b.items.map((item) => ({
            ...item,
            children: keepInline(item.children),
          })),
        };
      case "table":
        return {
          ...b,
          headers: b.headers.map(keepInline),
          rows: b.rows.map((r) => r.map(keepInline)),
        };
      default:
        return b;
    }
  };
  const safeBlocks =
    mentions && mentions.length > 0 ? blocks.map(protectMentionCode) : blocks;
  if (!formatting || formatting.length === 0) {
    return enforceNonEmpty(text, renderBlocksPlain(safeBlocks));
  }
  return enforceNonEmpty(
    text,
    renderBlocksNative(safeBlocks, supported, syntax)
  );
}

/**
 * Formats text for a Matrix bridge event (`contentOf` / `editContentOf`): capability-gated `formatted_body` plus a
 * matching `body` (native WhatsApp/Meta syntax for WhatsApp/Meta bridges, clean plain text elsewhere) and only the
 * Matrix user IDs for mentions that actually rendered visibly.
 */
export function formatMatrixMessage(
  text: string,
  {
    features,
    mentions = [],
    preserveLiteral = false,
    syntax = "markdown",
    users = [],
  }: {
    features?: readonly FormattingFeature[];
    mentions?: readonly { name: string }[];
    preserveLiteral?: boolean;
    syntax?: FormattingSyntax;
    users?: readonly string[];
  }
): {
  body: string;
  formattedBody?: string;
  matchedUsers: string[];
} {
  const supported = features ? new Set(features) : new Set<FormattingFeature>();

  // Plain-text delivery with preserveLiteral (already-plain approved cards, owner-typed, forwarded, hand-edited):
  // NEVER reconstruct text through block rendering — splice mention anchors directly at verified source ranges.
  if (supported.size === 0 && preserveLiteral) {
    const spans = mentionSpansInSource(text, mentions);
    const matchedUsers = spans
      .map((s) => users[s.index])
      .filter((u): u is string => Boolean(u));
    if (matchedUsers.length === 0) {
      return { body: text, matchedUsers: [] };
    }
    return {
      body: text,
      formattedBody: spliceLiteralMentionsHtml(text, spans, users),
      matchedUsers,
    };
  }

  const rawBlocks = parseMessageBlocks(text, syntax);
  const { blocks, matchedIndices } = tagMentionsInBlocks(rawBlocks, mentions);
  const matchedUsers = matchedIndices
    .map((idx) => users[idx])
    .filter((u): u is string => Boolean(u));

  // Plain-text room after capability narrowing (rich-approved proposal degraded to plain):
  if (supported.size === 0 && matchedUsers.length === 0) {
    return {
      body: enforceNonEmpty(text, renderBlocksPlain(blocks)),
      matchedUsers: [],
    };
  }

  if (supported.size === 0 && matchedUsers.length > 0) {
    const body = enforceNonEmpty(text, renderBlocksPlain(blocks));
    const state: HtmlState = {
      hasRichHtml: false,
      isEmail: false,
      preserveLiteral: false,
      supported,
      users,
    };
    return {
      body,
      formattedBody: renderBlocksHtml(blocks, state),
      matchedUsers,
    };
  }

  const state: HtmlState = {
    hasRichHtml: false,
    isEmail: false,
    preserveLiteral,
    supported,
    users,
  };
  const formattedBody = renderBlocksHtml(blocks, state);
  const body = enforceNonEmpty(
    text,
    renderBlocksBody(
      blocks,
      supported,
      syntax,
      preserveLiteral,
      syntax === "whatsapp"
    )
  );

  if (!state.hasRichHtml) {
    return {
      body: preserveLiteral ? text : body,
      matchedUsers: [],
    };
  }
  return {
    body,
    formattedBody:
      text.trim() !== "" && formattedBody.trim() === ""
        ? escapeHtml(text).replaceAll("\n", "<br>")
        : formattedBody,
    matchedUsers,
  };
}

export const GMAIL_FORMATTING: readonly FormattingFeature[] = [
  "bold",
  "italic",
  "strikethrough",
  "underline",
  "inline_code",
  "code_block",
  "blockquote",
  "unordered_list",
  "ordered_list",
  "inline_link",
  "headers",
];

/** Formats an email draft for `gog gmail send`: returns `{ text, html }` when formatted, else `{ text }` alone. */
export function formatMailContent(
  text: string,
  preserveLiteral = false
): { html?: string; text: string } {
  const blocks = parseMessageBlocks(text, "markdown");
  const supported = new Set(GMAIL_FORMATTING);
  const state: HtmlState = {
    hasRichHtml: false,
    isEmail: true,
    preserveLiteral,
    supported,
    users: [],
  };
  const html = renderBlocksHtml(blocks, state);
  if (!state.hasRichHtml) {
    return {
      text: preserveLiteral
        ? text
        : enforceNonEmpty(text, renderBlocksPlain(blocks)),
    };
  }
  return {
    html,
    text: enforceNonEmpty(
      text,
      renderBlocksBody(blocks, supported, "markdown", preserveLiteral, false)
    ),
  };
}

/**
 * Formats a draft line for `owner-request-preview.ts` (`shown`), ensuring any inline link whose label differs from its
 * URL visibly shows its destination before the owner approves.
 */
export function previewDraftLine(
  text: string,
  formatting?: readonly FormattingFeature[],
  syntax: FormattingSyntax = "markdown"
): string {
  if (!formatting || !formatting.includes("inline_link")) {
    return text;
  }
  const blocks = parseMessageBlocks(text, syntax);
  const supported = new Set(formatting.filter((f) => f !== "inline_link"));
  return enforceNonEmpty(text, renderBlocksNative(blocks, supported, syntax));
}
