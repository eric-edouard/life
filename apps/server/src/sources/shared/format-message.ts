import type { FormattingFeature } from "./chat-contract";
import { FENCE_OPEN, parseMessageBlocks } from "./format-message-blocks";
import {
  findBalancedParen,
  findInlineCodeSpan,
  findMatchingBracket,
  plainOfInlines,
  rawUrlSpans,
} from "./format-message-inline";
import type {
  BlockNode,
  FormattingSyntax,
  InlineNode,
} from "./format-message-inline";
import {
  enforceNonEmpty,
  escapeHtml,
  renderBlocksBody,
  renderBlocksHtml,
  renderBlocksNative,
  renderBlocksPlain,
} from "./format-message-render";
import type { HtmlState } from "./format-message-render";

// Pure, spec-exact messaging formatter shared across Matrix bridges, Gmail, draft normalization, mention validation,
// and preview rendering. Mirrors the same block + inline grammar as iOS (`ChatFormattedText.swift`) and Android
// (`ChatFormatting.kt`), verified against `fixtures/messaging-formatting-cases.json`.

export type { FormattingSyntax } from "./format-message-inline";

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

const MENTION_WORD_CHAR = /[\p{L}\p{N}_]/u;

function mapBlockInlines(
  b: BlockNode,
  transform: (nodes: InlineNode[]) => InlineNode[]
): BlockNode {
  switch (b.kind) {
    case "code_block":
      return b;
    case "heading":
      return { ...b, children: transform(b.children) };
    case "paragraph":
    case "blockquote":
      return { ...b, lines: b.lines.map(transform) };
    case "list":
      return {
        ...b,
        items: b.items.map((item) => ({
          ...item,
          children: transform(item.children),
        })),
      };
    case "table":
      return {
        ...b,
        headers: b.headers.map(transform),
        rows: b.rows.map((r) => r.map(transform)),
      };
    default:
      return b;
  }
}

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
      if (m === undefined) {
        break;
      }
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

  return {
    blocks: blocks.map((b) => mapBlockInlines(b, walkInlines)),
    matchedIndices,
  };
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

/** Plain-text degradation of Markdown/WhatsApp text, preserving non-empty input. */
export function formatPlainText(
  text: string,
  syntax: FormattingSyntax = "markdown"
): string {
  const blocks = parseMessageBlocks(text, syntax);
  return enforceNonEmpty(text, renderBlocksPlain(blocks));
}

function fencedCodeSpansOf(text: string): [number, number][] {
  const excluded: [number, number][] = [];
  let lineStart = 0;
  let openFence: string | undefined;
  let fenceStart = -1;
  while (lineStart <= text.length) {
    const nl = text.indexOf("\n", lineStart);
    const lineEnd = nl === -1 ? text.length : nl;
    const rawLine = text.slice(lineStart, lineEnd).replace(/\r$/, "");
    if (openFence === undefined) {
      const m = FENCE_OPEN.exec(rawLine);
      if (m !== null) {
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
    if (nl === -1) {
      break;
    }
    lineStart = nl + 1;
  }
  return excluded;
}

function markdownLinkEndAt(
  text: string,
  bracketStart: number,
  isImage: boolean
): number {
  const cb = findMatchingBracket(text, bracketStart);
  const minClose = bracketStart + (isImage ? 0 : 1);
  if (cb <= minClose || text[cb + 1] !== "(") {
    return -1;
  }
  const cp = findBalancedParen(text, cb + 1);
  return cp > cb + 2 ? cp + 1 : -1;
}

function inlineExcludedSpansOf(
  text: string,
  fencedSpans: readonly [number, number][]
): [number, number][] {
  const isInsideFenced = (idx: number) =>
    fencedSpans.some(([s, e]) => idx >= s && idx < e);
  const excluded: [number, number][] = [];
  let i = 0;
  while (i < text.length) {
    if (isInsideFenced(i)) {
      i += 1;
      continue;
    }
    if (text[i] === "\\" && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (text[i] === "`") {
      const span = findInlineCodeSpan(text, i);
      if (span !== undefined && span.close > i + span.ticks) {
        excluded.push([i, span.close + span.ticks]);
        i = span.close + span.ticks;
        continue;
      }
    }
    const isImage = text[i] === "!" && text[i + 1] === "[";
    const bracketAt = isImage ? i + 1 : text[i] === "[" ? i : -1;
    if (bracketAt !== -1) {
      const end = markdownLinkEndAt(text, bracketAt, isImage);
      if (end !== -1) {
        excluded.push([i, end]);
        i = end;
        continue;
      }
    }
    i += 1;
  }
  return excluded;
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
  const fenced = fencedCodeSpansOf(text);
  const excluded: [number, number][] = [
    ...fenced,
    ...inlineExcludedSpansOf(text, fenced),
    ...rawUrlSpans(text),
  ];
  const overlapsExcluded = (start: number, end: number) =>
    excluded.some(([s, e]) => start < e && end > s);

  const found: { end: number; index: number; start: number }[] = [];
  let pos = 0;
  for (let idx = 0; idx < mentions.length; idx += 1) {
    const m = mentions[idx];
    if (m === undefined) {
      break;
    }
    const tag = `@${m.name}`;
    let at = text.indexOf(tag, pos);
    while (
      at !== -1 &&
      (MENTION_WORD_CHAR.test(text[at + tag.length] ?? "") ||
        overlapsExcluded(at, at + tag.length))
    ) {
      at = text.indexOf(tag, at + 1);
    }
    if (at === -1) {
      break;
    }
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
  mentions !== undefined &&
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
  });

function protectMentionCodeInBlock(
  b: BlockNode,
  supported: ReadonlySet<FormattingFeature>,
  mentions: readonly { name: string }[]
): BlockNode {
  if (
    b.kind === "code_block" &&
    !supported.has("code_block") &&
    codeProtectsMention(b.code, mentions)
  ) {
    return { kind: "paragraph", lines: [[{ kind: "text", text: b.raw }]] };
  }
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
  return mapBlockInlines(b, keepInline);
}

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
  const safeBlocks =
    mentions !== undefined && mentions.length > 0
      ? blocks.map((b) => protectMentionCodeInBlock(b, supported, mentions))
      : blocks;
  if (formatting === undefined || formatting.length === 0) {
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
      .filter((u): u is string => u !== undefined && u.length > 0);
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
    .filter((u): u is string => u !== undefined && u.length > 0);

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
  if (formatting === undefined || !formatting.includes("inline_link")) {
    return text;
  }
  const blocks = parseMessageBlocks(text, syntax);
  const supported = new Set(formatting.filter((f) => f !== "inline_link"));
  return enforceNonEmpty(text, renderBlocksNative(blocks, supported, syntax));
}
