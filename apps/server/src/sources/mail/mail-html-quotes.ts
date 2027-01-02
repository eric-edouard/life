import { htmlTextOf } from "../../core/html-text";

/** Where a reply's quoted history starts: `On … wrote:`, `Le … a écrit :` (Gmail, Apple Mail), Outlook's `Original Message`. */
const QUOTED = /^(?:On .+ wrote:|Le .+ a écrit ?:|-+ ?Original Message ?-+)$/im;

/**
 * A message's own words, whole: the history it quotes is left out (the thread's earlier messages are read as
 * themselves), a forward kept. ponytail: a reply header wrapped over two lines keeps its quote.
 */
export function ownWordsOf(text: string) {
  const at = text.search(QUOTED);
  return (at < 0 ? text : text.slice(0, at))
    .split("\n")
    .filter((l) => !l.startsWith(">"))
    .join("\n")
    .trim();
}

/** Single-pass HTML token matcher: doctype, `<br>`/`<hr>`, or an opening/closing HTML tag (requiring whitespace or `>` after the tag name so `<head@example.org>` never matches). */
const HTML_TOKEN =
  /<!doctype\s+html\b(?:[^<>"']|"[^"]*"|'[^']*')*>|<(?:br|hr)\s*\/?>|<(?<close>\/?)(?<tag>html|head|style|body|table|div|p|span|tr|td|th|ul|ol|li|section|article|a|h[1-6]|strong|b|em|i|u|small|code|pre|blockquote|font|center)\b(?:\s(?:[^<>"']|"[^"]*"|'[^']*')*)?>/giu;

/** Multiline HTML opening or closing tags (`<div\n>`, `</div\n>`, `<div\n class="x"\n>`), joined before `>` quote filtering so tag closes are not misread as quotes. */
const MULTILINE_TAG =
  /<(?<name>\/?[a-z][a-z0-9:-]*)(?<attrs>(?:[ \t](?:[^<>"']|"[^"]*"|'[^']*')*)?\r?\n(?:[^<>"']|"[^"]*"|'[^']*')*)>/giu;

/** Matches real HTML attributes inside an opening tag (`name="val"`, `name='val'`, or `name=val`), never `data-class` or text inside quoted values. */
const HTML_ATTR =
  /(?<=\s)(?<name>[a-z][a-z0-9:-]*)\s*=\s*(?:"(?<dq>[^"]*)"|'(?<sq>[^']*)'|(?<uq>[^\s"'=<>`]+))/giu;

/** Quote-aware candidate HTML opening tags that may carry a quote attribute (`div` with attrs, or any `blockquote`). */
const HTML_QUOTE_START =
  /<(?:div\s(?:[^<>"']|"[^"]*"|'[^']*')*|blockquote(?:\s(?:[^<>"']|"[^"]*"|'[^']*')*)?)>/iu;

const DIV_PREFIX_LEN: number = "<div".length;
const BLOCKQUOTE_PREFIX_LEN: number = "<blockquote".length;
const GMAIL_QUOTE_CLASS = /(?:^|\s)gmail_quote(?:\s|$)/iu;

const isQuoteAttrMatch = (m: RegExpExecArray, isDiv: boolean): boolean => {
  const name = m.groups?.name?.toLowerCase();
  const val = m.groups?.dq ?? m.groups?.sq ?? m.groups?.uq ?? "";
  return (
    (name === "class" && GMAIL_QUOTE_CLASS.test(val)) ||
    (!isDiv && name === "type" && val.toLowerCase() === "cite")
  );
};

const hasQuoteAttr = (openTag: string): boolean => {
  const isDiv = openTag.toLowerCase().startsWith("<div");
  const attrs = openTag.slice(
    isDiv ? DIV_PREFIX_LEN : BLOCKQUOTE_PREFIX_LEN,
    -1
  );
  const scanner = new RegExp(HTML_ATTR.source, "giu");
  for (let m = scanner.exec(attrs); m !== null; m = scanner.exec(attrs)) {
    if (isQuoteAttrMatch(m, isDiv)) {
      return true;
    }
  }
  return false;
};

const hasMarkedQuoteTag = (html: string): boolean => {
  const finder = new RegExp(HTML_QUOTE_START.source, "giu");
  for (let m = finder.exec(html); m !== null; m = finder.exec(html)) {
    const [openTag] = m;
    if (hasQuoteAttr(openTag)) {
      return true;
    }
  }
  return false;
};

/** Rendered forward header line (English or French, Gmail or Apple Mail). */
const FORWARDED_LINE =
  /^(?:-{2,}\s*(?:Forwarded message|Message transf[eé]r[eé])\s*-{2,}|Begin forwarded message\s*:|D[eé]but du message r[eé]exp[eé]di[eé]\s*:)$/iu;

const SKIP_BLOCK_TAG = /^<(?<tag>style|script|head)\b/iu;
const BLOCK_END_TAG = /^<(?:br|\/p|\/div|\/tr|\/li|\/h\d)\b/iu;
const MAX_VISIBLE_PEEK = 256;

const normalizeSpaces = (text: string): string =>
  text
    .replaceAll(/[ \t\u00A0]+/gu, " ")
    .replaceAll(/\s*\n\s*/gu, "\n")
    .trim();

const stripBangQuotes = (text: string): string =>
  text
    .split("\n")
    .filter((l) => !l.trimStart().startsWith(">"))
    .join("\n");

const dropTrailingAttribution = (text: string): string => {
  const lines = text.split("\n");
  const last = lines.at(-1) ?? "";
  return QUOTED.test(last) ? lines.slice(0, -1).join("\n") : text;
};

const joinMultilineTags = (text: string): string =>
  text.replace(
    MULTILINE_TAG,
    (_m, name: string, attrs: string) =>
      `<${name}${attrs.replaceAll(/\s*\r?\n\s*/gu, " ").trimEnd()}>`
  );

type LineKind = "forward" | "none" | "reply";

const lineKindOf = (line: string): LineKind => {
  if (QUOTED.test(line)) {
    return "reply";
  }
  return FORWARDED_LINE.test(line) ? "forward" : "none";
};

const lastLineOf = (text: string): string => {
  const at = text.lastIndexOf("\n");
  return (at === -1 ? text : text.slice(at + 1)).trim();
};

const containerEndOf = (
  html: string,
  tag: string,
  afterOpen: number
): number => {
  const step = new RegExp(
    `<(?<close>/?)${tag}\\b(?:[^<>"']|"[^"]*"|'[^']*')*>`,
    "giu"
  );
  step.lastIndex = afterOpen;
  let depth = 1;
  for (let match = step.exec(html); match !== null; match = step.exec(html)) {
    const [token] = match;
    if (!token.endsWith("/>")) {
      depth += match.groups?.close === "/" ? -1 : 1;
    }
    if (depth === 0) {
      return step.lastIndex;
    }
  }
  return html.length;
};

const tagEndOf = (html: string, at: number): number => {
  let quote = "";
  for (let i: number = at + 1; i < html.length; i += 1) {
    const ch = html[i] ?? "";
    if (quote.length > 0) {
      quote = ch === quote ? "" : quote;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i;
    }
  }
  return -1;
};

const skipTagAt = (
  html: string,
  at: number,
  hasVisible: boolean
): { isBlockEnd: boolean; next: number; stop: boolean } => {
  const gt = tagEndOf(html, at);
  if (gt === -1) {
    return { isBlockEnd: false, next: html.length, stop: true };
  }
  const tag = html.slice(at, gt + 1);
  const isBlockEnd = BLOCK_END_TAG.test(tag);
  if (hasVisible && isBlockEnd) {
    return { isBlockEnd: true, next: gt + 1, stop: true };
  }
  const skipped = SKIP_BLOCK_TAG.exec(tag)?.groups?.tag;
  const next =
    skipped !== undefined && skipped !== ""
      ? containerEndOf(html, skipped, gt + 1)
      : gt + 1;
  return { isBlockEnd, next, stop: false };
};

const renderedLineOf = (raw: string): string =>
  normalizeSpaces(htmlTextOf(raw).replaceAll("\n", " "));

const stepFirstLine = (
  html: string,
  at: number,
  buf: string
): { buf: string; next: number; stop: boolean } => {
  if (html[at] === "<") {
    const hasVisible = buf.length > 0;
    const skipped = skipTagAt(html, at, hasVisible);
    const nextBuf = !skipped.stop && hasVisible ? `${buf} ` : buf;
    return { buf: nextBuf, next: skipped.next, stop: skipped.stop };
  }
  const lt = html.indexOf("<", at);
  const end = lt === -1 ? html.length : lt;
  const text = renderedLineOf(html.slice(at, end));
  return { buf: text.length > 0 ? buf + text : buf, next: end, stop: false };
};

/** First non-empty rendered line starting at `start`, decoding incrementally so repeated blank spans stay strictly O(n). */
const firstLineAfter = (
  html: string,
  start: number
): { end: number; line: string } => {
  let state = { buf: "", next: start, stop: false };
  while (
    !state.stop &&
    state.next < html.length &&
    state.buf.length < MAX_VISIBLE_PEEK
  ) {
    state = stepFirstLine(html, state.next, state.buf);
  }
  return { end: state.next, line: normalizeSpaces(state.buf) };
};

const BLOCK_OPEN_OR_END =
  /<(?:\/?(?:div|p|tr|li|h\d)|br)\b(?:[^<>"']|"[^"]*"|'[^']*')*>/giu;

const blockSpansOf = (rawBefore: string): [number, number][] => {
  const scanner = new RegExp(BLOCK_OPEN_OR_END.source, "giu");
  const spans: [number, number][] = [];
  let start = 0;
  for (
    let m = scanner.exec(rawBefore);
    m !== null;
    m = scanner.exec(rawBefore)
  ) {
    spans.push([start, m.index]);
    start = m.index + m[0].length;
  }
  spans.push([start, rawBefore.length]);
  return spans;
};

/** Last rendered block line inside `rawBefore` (collapsing raw HTML newlines inside the same block element). */
const lastBlockOf = (
  rawBefore: string
): { line: string; prefixEnd: number } => {
  const spans = blockSpansOf(rawBefore);
  for (let i: number = spans.length - 1; i >= 0; i -= 1) {
    const [start, end] = spans[i] ?? [0, 0];
    const line = renderedLineOf(rawBefore.slice(start, end));
    if (line.length > 0) {
      return { line, prefixEnd: start };
    }
  }
  return { line: "", prefixEnd: rawBefore.length };
};

const beforeSegmentOf = (
  rawBefore: string,
  prevKind: LineKind
): { before: string; kind: LineKind; withoutReplyAttr: string } => {
  const before = normalizeSpaces(htmlTextOf(rawBefore));
  if (before.length === 0) {
    return { before, kind: prevKind, withoutReplyAttr: before };
  }
  const direct = lineKindOf(lastLineOf(before));
  if (direct !== "none") {
    return {
      before,
      kind: direct,
      withoutReplyAttr:
        direct === "reply" ? dropTrailingAttribution(before) : before,
    };
  }
  const block = lastBlockOf(rawBefore);
  const kind = lineKindOf(block.line);
  return {
    before,
    kind,
    withoutReplyAttr:
      kind === "reply"
        ? normalizeSpaces(htmlTextOf(rawBefore.slice(0, block.prefixEnd)))
        : before,
  };
};

interface QuoteScanState {
  peeked?: { end: number; line: string };
  pos: number;
  prevKind: LineKind;
}

const firstLineCached = (
  clean: string,
  afterOpen: number,
  peeked: QuoteScanState["peeked"]
): { end: number; line: string } =>
  peeked !== undefined && afterOpen <= peeked.end
    ? peeked
    : firstLineAfter(clean, afterOpen);

const decideQuote = (
  clean: string,
  state: QuoteScanState,
  info: {
    afterOpen: number;
    isDiv: boolean;
    isMarked: boolean;
    kind: LineKind;
  }
): { isKept: boolean; peeked: QuoteScanState["peeked"] } => {
  const peeked =
    info.isMarked && info.kind === "none"
      ? firstLineCached(clean, info.afterOpen, state.peeked)
      : state.peeked;
  const isKept =
    info.kind !== "reply" &&
    (!info.isMarked ||
      info.kind === "forward" ||
      (peeked !== undefined && FORWARDED_LINE.test(peeked.line)));
  return { isKept, peeked: isKept ? peeked : undefined };
};

const isQuoteCandidate = (openTag: string): boolean =>
  !openTag.toLowerCase().startsWith("<div") || hasQuoteAttr(openTag);

const stepHtmlQuote = (
  clean: string,
  state: QuoteScanState,
  m: RegExpExecArray
): { next: QuoteScanState; part: string } => {
  const [openTag] = m;
  const isDiv = openTag.toLowerCase().startsWith("<div");
  const seg = beforeSegmentOf(clean.slice(state.pos, m.index), state.prevKind);
  const afterOpen = m.index + openTag.length;
  const { isKept, peeked } = decideQuote(clean, state, {
    afterOpen,
    isDiv,
    isMarked: isDiv || hasQuoteAttr(openTag),
    kind: seg.kind,
  });
  return {
    next: {
      peeked,
      pos: isKept
        ? afterOpen
        : containerEndOf(clean, isDiv ? "div" : "blockquote", afterOpen),
      prevKind: isKept && seg.kind !== "forward" ? seg.kind : "none",
    },
    part: isKept ? seg.before : seg.withoutReplyAttr,
  };
};

const nextQuoteMatch = (
  finder: RegExp,
  clean: string
): RegExpExecArray | null => {
  let m = finder.exec(clean);
  while (m !== null && !isQuoteCandidate(m[0])) {
    m = finder.exec(clean);
  }
  return m;
};

/** Single-pass O(n) HTML-to-text conversion: strips reply quote containers (plus sibling attributions) while keeping forwards and nested content. */
const htmlSegmentsToText = (clean: string): string => {
  const finder = new RegExp(HTML_QUOTE_START.source, "giu");
  const parts: string[] = [];
  let state: QuoteScanState = { pos: 0, prevKind: "none" };
  for (
    let m = nextQuoteMatch(finder, clean);
    m !== null;
    m = nextQuoteMatch(finder, clean)
  ) {
    const step = stepHtmlQuote(clean, state, m);
    parts.push(step.part);
    state = step.next;
    finder.lastIndex = state.pos;
  }
  parts.push(normalizeSpaces(htmlTextOf(clean.slice(state.pos))));
  return normalizeSpaces(parts.filter(Boolean).join("\n"));
};

/** Converts HTML mail to its own words: strips comments, `>` lines, and reply quote containers (plus sibling attributions) while keeping forwards. */
const htmlToOwnWords = (html: string): string => {
  const clean = stripBangQuotes(
    joinMultilineTags(html).replaceAll(/<!--[\s\S]*?-->/gu, " ")
  );
  return ownWordsOf(htmlSegmentsToText(clean));
};

const recordOwnToken = (
  m: RegExpExecArray,
  opened: Set<string>,
  paragraphs: number
): { isHtml: boolean; paragraphs: number } => {
  const tag = m.groups?.tag?.toLowerCase();
  if (tag === undefined) {
    return { isHtml: true, paragraphs };
  }
  if (m.groups?.close === "/") {
    return { isHtml: opened.has(tag), paragraphs };
  }
  opened.add(tag);
  const next = paragraphs + (tag === "p" ? 1 : 0);
  return { isHtml: next >= 2, paragraphs: next };
};

/** Single-pass O(n) scan of `own` for HTML evidence; returns `true` if HTML is confirmed, else the set of unclosed tags opened in `own`. */
const scanOwnHtml = (own: string): Set<string> | true => {
  const scanner = new RegExp(HTML_TOKEN.source, "giu");
  const opened = new Set<string>();
  let paragraphs = 0;
  for (let m = scanner.exec(own); m !== null; m = scanner.exec(own)) {
    const { isHtml, paragraphs: next } = recordOwnToken(m, opened, paragraphs);
    if (isHtml) {
      return true;
    }
    paragraphs = next;
  }
  return opened;
};

/** Single-pass check for a closing tag in `rest` matching any unclosed tag opened in `own`. */
const hasClosingIn = (rest: string, opened: ReadonlySet<string>): boolean => {
  const scanner = new RegExp(HTML_TOKEN.source, "giu");
  for (let m = scanner.exec(rest); m !== null; m = scanner.exec(rest)) {
    const tag = m.groups?.tag?.toLowerCase();
    if (tag !== undefined && m.groups?.close === "/" && opened.has(tag)) {
      return true;
    }
  }
  return false;
};

const isHtmlMail = (text: string): boolean => {
  const noBang = normalizeSpaces(
    stripBangQuotes(
      joinMultilineTags(text).replaceAll(/<!--[\s\S]*?-->/gu, " ")
    )
  );
  const own = ownWordsOf(noBang);
  if (hasMarkedQuoteTag(own)) {
    return true;
  }
  const scanned = scanOwnHtml(own);
  if (scanned === true) {
    return true;
  }
  return scanned.size > 0 && hasClosingIn(noBang.slice(own.length), scanned);
};

/**
 * Normalizes a mail body into its own words: strips HTML when `isHtml` is true or when the unquoted body contains
 * HTML markup (`HTML_MAIL`), collapses spaces/blank lines, and drops quoted reply history (plain-text and HTML).
 */
export const mailWordsOf = (text: string, isHtml?: boolean): string => {
  if (isHtml === true || (isHtml === undefined && isHtmlMail(text))) {
    return htmlToOwnWords(text);
  }
  return ownWordsOf(normalizeSpaces(text));
};
