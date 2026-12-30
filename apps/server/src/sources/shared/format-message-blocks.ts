// Block-level markup parser (fenced code, headings, tables, blockquotes, lists, paragraphs) for shared message formatting.

import { parseInlines } from "./format-message-inline";
import type {
  BlockNode,
  FormattingSyntax,
  InlineNode,
} from "./format-message-inline";

export const FENCE_OPEN = /^(`{3,})([A-Za-z0-9_+-]*)\s*$/;
const HEADING = /^(#{1,6})\s+(.+)$/;
const UNORDERED_ITEM = /^[-*]\s+(.+)$/;
const ORDERED_ITEM = /^(\d{1,2})\.\s+(.+)$/;
const QUOTE_LINE = /^>(?:\s?(.*))?$/;
const TABLE_SEP = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/;

const isClosingFenceLine = (line: string, fence: string): boolean => {
  const trimmed = line.trim();
  return trimmed.startsWith(fence) && trimmed.replaceAll("`", "") === "";
};

/** Finds the line index closing a fenced code block that opened at `openIdx`, or -1 if unclosed. */
function findClosingFence(
  lines: readonly string[],
  openIdx: number,
  fence: string
): number {
  for (let j = openIdx + 1; j < lines.length; j += 1) {
    if (isClosingFenceLine(lines[j] ?? "", fence)) {
      return j;
    }
  }
  return -1;
}

const splitTableRow = (line: string): string[] => {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) {
    trimmed = trimmed.slice(1);
  }
  if (trimmed.endsWith("|")) {
    trimmed = trimmed.slice(0, -1);
  }
  return trimmed.split("|").map((c) => c.trim());
};

const isTableStart = (lines: readonly string[], idx: number): boolean =>
  (lines[idx] ?? "").includes("|") &&
  idx + 1 < lines.length &&
  TABLE_SEP.test(lines[idx + 1] ?? "");

const isNonEmptyQuoteLine = (line: string): boolean => {
  const match = QUOTE_LINE.exec(line);
  return match !== null && (match[1] ?? "").trim() !== "";
};

function isBlockStart(lines: readonly string[], idx: number): boolean {
  const line = lines[idx] ?? "";
  if (line.trim() === "") {
    return true;
  }
  const fence = FENCE_OPEN.exec(line);
  if (fence !== null) {
    return findClosingFence(lines, idx, fence[1] ?? "```") !== -1;
  }
  return (
    HEADING.test(line) ||
    UNORDERED_ITEM.test(line) ||
    ORDERED_ITEM.test(line) ||
    isNonEmptyQuoteLine(line) ||
    isTableStart(lines, idx)
  );
}

interface BlockMatch {
  block: BlockNode;
  next: number;
}

function tryCodeBlock(
  lines: readonly string[],
  i: number
): BlockMatch | undefined {
  const fenceMatch = FENCE_OPEN.exec(lines[i] ?? "");
  if (fenceMatch === null) {
    return undefined;
  }
  const fence = fenceMatch[1] ?? "```";
  const language = fenceMatch[2] ?? "";
  const closeIdx = findClosingFence(lines, i, fence);
  if (closeIdx <= i) {
    return undefined;
  }
  const code = lines.slice(i + 1, closeIdx).join("\n");
  if (code.length === 0) {
    return undefined;
  }
  return {
    block: {
      kind: "code_block",
      language,
      code,
      raw: lines.slice(i, closeIdx + 1).join("\n"),
    },
    next: closeIdx + 1,
  };
}

function tryHeading(
  lines: readonly string[],
  i: number,
  syntax: FormattingSyntax
): BlockMatch | undefined {
  const headingMatch = HEADING.exec(lines[i] ?? "");
  if (headingMatch === null) {
    return undefined;
  }
  const level = (headingMatch[1] ?? "#").length;
  const content = (headingMatch[2] ?? "").replace(/\s+#+\s*$/, "").trim();
  if (content.length === 0) {
    return undefined;
  }
  return {
    block: {
      kind: "heading",
      level,
      children: parseInlines(content, syntax),
    },
    next: i + 1,
  };
}

function tryTable(
  lines: readonly string[],
  i: number,
  syntax: FormattingSyntax
): BlockMatch | undefined {
  if (!isTableStart(lines, i)) {
    return undefined;
  }
  const headerCells = splitTableRow(lines[i] ?? "");
  const bodyRows: string[][] = [];
  let j = i + 2;
  while (j < lines.length) {
    const rowLine = lines[j] ?? "";
    if (rowLine.trim() === "" || !rowLine.includes("|")) {
      break;
    }
    bodyRows.push(splitTableRow(rowLine));
    j += 1;
  }
  if (headerCells.length === 0 || bodyRows.length === 0) {
    return undefined;
  }
  return {
    block: {
      kind: "table",
      headers: headerCells.map((c) => parseInlines(c, syntax)),
      raw: lines.slice(i, j).join("\n"),
      rows: bodyRows.map((row) => row.map((c) => parseInlines(c, syntax))),
    },
    next: j,
  };
}

function tryBlockquote(
  lines: readonly string[],
  i: number,
  syntax: FormattingSyntax
): BlockMatch | undefined {
  if (!QUOTE_LINE.test(lines[i] ?? "")) {
    return undefined;
  }
  const quoteLines: string[] = [];
  let j = i;
  while (j < lines.length && QUOTE_LINE.test(lines[j] ?? "")) {
    quoteLines.push(QUOTE_LINE.exec(lines[j] ?? "")?.[1] ?? "");
    j += 1;
  }
  if (!quoteLines.some((q) => q.trim() !== "")) {
    return undefined;
  }
  return {
    block: {
      kind: "blockquote",
      lines: quoteLines.map((q) => parseInlines(q, syntax)),
    },
    next: j,
  };
}

function tryUnorderedList(
  lines: readonly string[],
  i: number,
  syntax: FormattingSyntax
): BlockMatch | undefined {
  if (!UNORDERED_ITEM.test(lines[i] ?? "")) {
    return undefined;
  }
  const items: { marker: number; children: InlineNode[] }[] = [];
  let j = i;
  while (j < lines.length) {
    const m = UNORDERED_ITEM.exec(lines[j] ?? "");
    if (m === null) {
      break;
    }
    items.push({
      marker: items.length + 1,
      children: parseInlines(m[1] ?? "", syntax),
    });
    j += 1;
  }
  return {
    block: { kind: "list", ordered: false, start: 1, items },
    next: j,
  };
}

function tryOrderedList(
  lines: readonly string[],
  i: number,
  syntax: FormattingSyntax
): BlockMatch | undefined {
  const ordFirst = ORDERED_ITEM.exec(lines[i] ?? "");
  if (ordFirst === null) {
    return undefined;
  }
  const start = Number(ordFirst[1] ?? 1);
  const items: { marker: number; children: InlineNode[] }[] = [];
  let j = i;
  while (j < lines.length) {
    const m = ORDERED_ITEM.exec(lines[j] ?? "");
    if (m === null) {
      break;
    }
    items.push({
      marker: Number(m[1] ?? items.length + start),
      children: parseInlines(m[2] ?? "", syntax),
    });
    j += 1;
  }
  return {
    block: { kind: "list", ordered: true, start, items },
    next: j,
  };
}

function collectParagraph(
  lines: readonly string[],
  i: number,
  syntax: FormattingSyntax
): BlockMatch {
  const paraLines: InlineNode[][] = [];
  let j = i;
  while (j < lines.length) {
    const cur = lines[j] ?? "";
    if (paraLines.length > 0 && isBlockStart(lines, j)) {
      break;
    }
    if (cur.trim() === "") {
      break;
    }
    paraLines.push(parseInlines(cur, syntax));
    j += 1;
  }
  return {
    block: { kind: "paragraph", lines: paraLines },
    next: j,
  };
}

/** Parses `text` into `BlockNode[]`. Preserves literal constructs like `---`, `[ref]: url`, and empty quotes. */
export function parseMessageBlocks(
  text: string,
  syntax: FormattingSyntax
): BlockNode[] {
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  const blocks: BlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    if ((lines[i] ?? "").trim() === "") {
      i += 1;
      continue;
    }
    const matched =
      tryCodeBlock(lines, i) ??
      tryHeading(lines, i, syntax) ??
      tryTable(lines, i, syntax) ??
      tryBlockquote(lines, i, syntax) ??
      tryUnorderedList(lines, i, syntax) ??
      tryOrderedList(lines, i, syntax) ??
      collectParagraph(lines, i, syntax);
    blocks.push(matched.block);
    i = matched.next;
  }
  return blocks;
}
