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

export type InlineNode =
  | { kind: "text"; text: string }
  | { kind: "bold"; children: InlineNode[] }
  | { kind: "italic"; children: InlineNode[] }
  | { kind: "strikethrough"; children: InlineNode[] }
  | { kind: "underline"; children: InlineNode[] }
  | { kind: "spoiler"; children: InlineNode[] }
  | { kind: "inline_code"; text: string }
  | {
      kind: "link";
      children: InlineNode[];
      href: string;
      misleading: boolean;
      safe: boolean;
    }
  | { kind: "image"; alt: string; href: string; safe: boolean }
  | { kind: "mention"; index: number; text: string };

export type BlockNode =
  | { kind: "paragraph"; lines: InlineNode[][] }
  | { kind: "heading"; level: number; children: InlineNode[] }
  | { kind: "code_block"; language: string; code: string }
  | { kind: "blockquote"; lines: InlineNode[][] }
  | {
      kind: "list";
      ordered: boolean;
      start: number;
      items: { marker: number; children: InlineNode[] }[];
    }
  | { kind: "table"; headers: InlineNode[][]; rows: InlineNode[][][] };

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
  /(?:https?:\/\/|www\.)[^\s)]+|\b[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+\.(?:com|org|net|io|co|app|dev|ai|edu|gov|me|uk|fr|de|th|jp|sg|au|ca|info|biz)\b/iu;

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

/** True when a link's label looks like a URL or domain that differs from `href`'s actual host. */
export function isMisleadingLinkLabel(label: string, href: string): boolean {
  const parsedHref = URL.parse(href.trim());
  if (!parsedHref || parsedHref.protocol === "mailto:") {
    return false;
  }
  const targetHost = normalizeHost(parsedHref.hostname);
  const match = DOMAIN_LIKE.exec(label);
  if (!match) {
    return false;
  }
  const candidate = match[0];
  const parsedLabel = URL.parse(
    /^https?:\/\//i.test(candidate) ? candidate : `https://${candidate}`
  );
  if (!parsedLabel || parsedLabel.hostname.length === 0) {
    return false;
  }
  return normalizeHost(parsedLabel.hostname) !== targetHost;
}

const isWordBoundaryBefore = (s: string, i: number) =>
  i === 0 || !WORD_CHAR.test(s[i - 1] ?? "");
const isWordBoundaryAfter = (s: string, end: number) =>
  end >= s.length || !WORD_CHAR.test(s[end] ?? "");

/** Finds closing delimiter `delim` starting at `from`, skipping backslash escapes, requiring non-space before close. */
function findClosingDelim(
  s: string,
  from: number,
  delim: string,
  requireWordBoundaryAfter: boolean
): number {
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
      s.startsWith(delim, i) &&
      i > from &&
      !/\s/.test(s[i - 1] ?? "") &&
      // For single-char `*` or `~`, avoid matching inside `**` / `~~` runs.
      (delim.length > 1 || (s[i + 1] !== delim && s[i - 1] !== delim)) &&
      (!requireWordBoundaryAfter || isWordBoundaryAfter(s, i + delim.length))
    ) {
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
          out.push({ kind: "inline_code", text: code });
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
          blocks.push({ kind: "code_block", language, code });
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
 * code blocks, images, or link destinations). Returns the tagged blocks and the indices of `mentions` that matched.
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
    const out: InlineNode[] = [];
    let pos = 0;
    while (nextIdx < mentions.length) {
      const m = mentions[nextIdx];
      if (!m) break;
      const tag = `@${m.name}`;
      let at = text.indexOf(tag, pos);
      while (at >= 0 && MENTION_WORD_CHAR.test(text[at + tag.length] ?? "")) {
        at = text.indexOf(tag, at + 1);
      }
      if (at < 0) {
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
        node.kind === "mention"
      ) {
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

function renderInlinesNative(
  nodes: readonly InlineNode[],
  supported: ReadonlySet<FormattingFeature>,
  syntax: FormattingSyntax
): string {
  return nodes
    .map((n) => {
      switch (n.kind) {
        case "text":
        case "mention":
          return n.text;
        case "inline_code":
          return supported.has("inline_code") ? `\`${n.text}\`` : n.text;
        case "bold": {
          const inner = renderInlinesNative(n.children, supported, syntax);
          if (!supported.has("bold")) return inner;
          return syntax === "whatsapp" ? `*${inner}*` : `**${inner}**`;
        }
        case "italic": {
          const inner = renderInlinesNative(n.children, supported, syntax);
          return supported.has("italic") ? `_${inner}_` : inner;
        }
        case "strikethrough": {
          const inner = renderInlinesNative(n.children, supported, syntax);
          if (!supported.has("strikethrough")) return inner;
          return syntax === "whatsapp" ? `~${inner}~` : `~~${inner}~~`;
        }
        case "underline": {
          const inner = renderInlinesNative(n.children, supported, syntax);
          return supported.has("underline") ? `<u>${inner}</u>` : inner;
        }
        case "spoiler": {
          const inner = renderInlinesNative(n.children, supported, syntax);
          return supported.has("spoiler") ? `||${inner}||` : inner;
        }
        case "image":
          return imageAsPlain(n.alt, n.href, n.safe);
        case "link": {
          const label = renderInlinesNative(n.children, supported, syntax);
          if (supported.has("inline_link") && n.safe && !n.misleading) {
            return `[${label}](${n.href})`;
          }
          return linkAsPlain(label, n.href, n.safe);
        }
        default:
          return "";
      }
    })
    .join("");
}

function renderBlocksNative(
  blocks: readonly BlockNode[],
  supported: ReadonlySet<FormattingFeature>,
  syntax: FormattingSyntax
): string {
  const inline = (nodes: readonly InlineNode[]) =>
    renderInlinesNative(nodes, supported, syntax);
  return blocks
    .map((b) => {
      switch (b.kind) {
        case "paragraph":
          return b.lines.map(inline).join("\n");
        case "heading": {
          const inner = inline(b.children);
          if (supported.has("headers")) {
            return `${"#".repeat(b.level)} ${inner}`;
          }
          if (supported.has("bold")) {
            return syntax === "whatsapp" ? `*${inner}*` : `**${inner}**`;
          }
          return inner;
        }
        case "code_block":
          if (!supported.has("code_block")) return b.code;
          return `\`\`\`${b.language}\n${b.code}\n\`\`\``;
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
          if (supported.has("headers") && syntax === "markdown") {
            // Mail keeps Markdown tables intact for HTML rendering.
            const head = b.headers.map(inline);
            const sep = head.map(() => "---");
            const rows = b.rows.map((r) => `| ${r.map(inline).join(" | ")} |`);
            return [
              `| ${head.join(" | ")} |`,
              `| ${sep.join(" | ")} |`,
              ...rows,
            ].join("\n");
          }
          return renderTablePlain(b.headers, b.rows, inline);
        default:
          return "";
      }
    })
    .join("\n\n");
}

interface HtmlState {
  hasRichHtml: boolean;
  isEmail: boolean;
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
          return escapeHtml(n.text);
        case "bold": {
          const inner = renderInlinesHtml(n.children, state);
          if (state.supported.has("bold")) {
            state.hasRichHtml = true;
            return `<strong>${inner}</strong>`;
          }
          return inner;
        }
        case "italic": {
          const inner = renderInlinesHtml(n.children, state);
          if (state.supported.has("italic")) {
            state.hasRichHtml = true;
            return `<em>${inner}</em>`;
          }
          return inner;
        }
        case "strikethrough": {
          const inner = renderInlinesHtml(n.children, state);
          if (state.supported.has("strikethrough")) {
            state.hasRichHtml = true;
            return `<del>${inner}</del>`;
          }
          return inner;
        }
        case "underline": {
          const inner = renderInlinesHtml(n.children, state);
          if (state.supported.has("underline")) {
            state.hasRichHtml = true;
            return `<u>${inner}</u>`;
          }
          return inner;
        }
        case "spoiler": {
          const inner = renderInlinesHtml(n.children, state);
          if (state.supported.has("spoiler")) {
            state.hasRichHtml = true;
            return `<span data-mx-spoiler>${inner}</span>`;
          }
          return inner;
        }
        case "image":
          return escapeHtml(imageAsPlain(n.alt, n.href, n.safe));
        case "link": {
          if (state.supported.has("inline_link") && n.safe && !n.misleading) {
            state.hasRichHtml = true;
            const inner = renderInlinesHtml(n.children, state);
            return `<a href="${escapeHtml(n.href)}">${inner}</a>`;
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
        return escapeHtml(b.code).replaceAll("\n", "<br>");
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
 * Normalizes an agent-authored proposal at ask time (`draft-ask.ts`) against the chat's verified formatting features
 * and syntax flavor, so what the owner sees on the card, copies on `sendBlocked`, and sends are identical.
 * Never call on owner-typed, forwarded, or hand-edited text.
 */
export function normalizeDraftText(
  text: string,
  formatting: readonly FormattingFeature[] | undefined,
  syntax: FormattingSyntax
): string {
  const blocks = parseMessageBlocks(text, syntax);
  if (!formatting || formatting.length === 0) {
    return enforceNonEmpty(text, renderBlocksPlain(blocks));
  }
  const supported = new Set(formatting);
  return enforceNonEmpty(text, renderBlocksNative(blocks, supported, syntax));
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
  const rawBlocks = parseMessageBlocks(text, syntax);
  const { blocks, matchedIndices } = tagMentionsInBlocks(rawBlocks, mentions);
  const matchedUsers = matchedIndices
    .map((idx) => users[idx])
    .filter((u): u is string => Boolean(u));

  // Plain-text room with no mentions: preserve literal for owner/forwarded/hand-edited, else clean plain degradation.
  if (supported.size === 0 && matchedUsers.length === 0) {
    return {
      body: preserveLiteral
        ? text
        : enforceNonEmpty(text, renderBlocksPlain(blocks)),
      matchedUsers: [],
    };
  }

  // Mentions-only on a room with no text formatting (e.g. LinkedIn): escape literal text around visible mention pills.
  if (supported.size === 0 && matchedUsers.length > 0) {
    const body = preserveLiteral
      ? text
      : enforceNonEmpty(text, renderBlocksPlain(blocks));
    const state: HtmlState = {
      hasRichHtml: false,
      isEmail: false,
      supported,
      users,
    };
    const formattedBody = preserveLiteral
      ? renderLiteralWithMentionsHtml(text, mentions, users, matchedIndices)
      : renderBlocksHtml(blocks, state);
    return { body, formattedBody, matchedUsers };
  }

  const state: HtmlState = {
    hasRichHtml: false,
    isEmail: false,
    supported,
    users,
  };
  const formattedBody = renderBlocksHtml(blocks, state);
  const body =
    syntax === "whatsapp"
      ? enforceNonEmpty(text, renderBlocksNative(blocks, supported, "whatsapp"))
      : enforceNonEmpty(text, renderBlocksPlain(blocks));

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

/** Escapes literal text while linking only matched visible mentions (used for preserveLiteral on plain-text rooms). */
function renderLiteralWithMentionsHtml(
  text: string,
  mentions: readonly { name: string }[],
  users: readonly string[],
  matchedIndices: readonly number[]
): string {
  const wanted = new Set(matchedIndices);
  let html = "";
  let pos = 0;
  for (let i = 0; i < mentions.length; i += 1) {
    if (!wanted.has(i)) continue;
    const tag = `@${mentions[i]?.name ?? ""}`;
    let at = text.indexOf(tag, pos);
    while (at >= 0 && MENTION_WORD_CHAR.test(text[at + tag.length] ?? "")) {
      at = text.indexOf(tag, at + 1);
    }
    if (at < 0) break;
    html += `${escapeHtml(text.slice(pos, at)).replaceAll("\n", "<br>")}<a href="https://matrix.to/#/${escapeHtml(users[i] ?? "")}">${escapeHtml(tag)}</a>`;
    pos = at + tag.length;
  }
  return html + escapeHtml(text.slice(pos)).replaceAll("\n", "<br>");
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
    text: enforceNonEmpty(text, renderBlocksPlain(blocks)),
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
