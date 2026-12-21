// Atomic quoted-span detection and masking (double, guillemet, curly/straight single quotes)
// that preserves embedded contractions (`Don't`, `Don’t`) and plural possessives (`clients’`).

const DOUBLE_OR_OPEN_QUOTE_RE = /["“”«»‘]/u;
const LETTER_CHAR_RE = /\p{L}/u;
const WORD_CHAR_RE = /[\p{L}\d]/u;
const POSSESSIVE_FOLLOW_RE = /[\s,]/u;
const OPEN_PUNCT_RE = /[\s([{:;,-]/u;
const QUOTE_PLACEHOLDER_RE = /\uE000(?<idx>\d+)\uE001/gu;
const STEP_ONE = 1;

const DOUBLE_QUOTE_CLOSE: Readonly<Record<string, string>> = {
  '"': '"',
  "«": "»",
  "“": "”",
};

const isLetterChar = (ch: string | undefined): boolean =>
  ch !== undefined && LETTER_CHAR_RE.test(ch);

const isWordChar = (ch: string | undefined): boolean =>
  ch !== undefined && WORD_CHAR_RE.test(ch);

const isContractionQuote = (text: string, index: number): boolean =>
  isLetterChar(text[index - STEP_ONE]) && isLetterChar(text[index + STEP_ONE]);

const isOpeningStraightQuote = (text: string, index: number): boolean => {
  const prev = text[index - STEP_ONE];
  return (
    (prev === undefined || OPEN_PUNCT_RE.test(prev)) &&
    isWordChar(text[index + STEP_ONE])
  );
};

/** Whether a single-quoted span has a later closing quote before any new opening single quote. */
const hasLaterSingleClose = (
  text: string,
  from: number,
  close: "'" | "’"
): boolean => {
  for (let j: number = from; j < text.length; j += STEP_ONE) {
    const ch = text[j];
    if (close === "’" && ch === "‘") {
      return false;
    }
    if (ch === close && !isContractionQuote(text, j)) {
      return !(close === "'" && isOpeningStraightQuote(text, j));
    }
  }
  return false;
};

const isPluralPossessiveQuote = (
  text: string,
  index: number,
  close: "'" | "’"
): boolean => {
  const prev = text[index - STEP_ONE];
  const next = text[index + STEP_ONE];
  return (
    (prev === "s" || prev === "S") &&
    next !== undefined &&
    POSSESSIVE_FOLLOW_RE.test(next) &&
    hasLaterSingleClose(text, index + STEP_ONE, close)
  );
};

/** Finds the end index (exclusive) of a single-quoted span, preserving contractions and plural possessives. */
const findSingleQuoteEnd = (
  text: string,
  start: number,
  close: "'" | "’"
): number => {
  for (let i: number = start + STEP_ONE; i < text.length; i += STEP_ONE) {
    if (
      text[i] === close &&
      !isContractionQuote(text, i) &&
      !isPluralPossessiveQuote(text, i, close)
    ) {
      return i + STEP_ONE;
    }
  }
  return text.length;
};

/** Returns the exclusive end index if a quoted span begins at `index`, otherwise `undefined`. */
const quotedSpanEndAt = (text: string, index: number): number | undefined => {
  const ch = text[index] ?? "";
  const doubleClose = DOUBLE_QUOTE_CLOSE[ch];
  if (doubleClose !== undefined) {
    const endIdx = text.indexOf(doubleClose, index + STEP_ONE);
    return endIdx === -1 ? text.length : endIdx + STEP_ONE;
  }
  if (ch === "‘" || (ch === "'" && !isLetterChar(text[index - STEP_ONE]))) {
    return findSingleQuoteEnd(text, index, ch === "‘" ? "’" : "'");
  }
  return undefined;
};

/** Finds atomic quoted spans (double, guillemet, curly/straight single) while ignoring contractions and possessives. */
const findQuotedSpans = (text: string): { end: number; start: number }[] => {
  const spans: { end: number; start: number }[] = [];
  let i = 0;
  while (i < text.length) {
    const end = quotedSpanEndAt(text, i);
    if (end === undefined) {
      i += STEP_ONE;
    } else {
      spans.push({ end, start: i });
      i = end;
    }
  }
  return spans;
};

/** Replaces every atomic quoted span using `render(slice, index)`. */
const mapQuotedSpans = (
  text: string,
  render: (slice: string, index: number) => string
): string => {
  const spans = findQuotedSpans(text);
  if (spans.length === 0) {
    return text;
  }
  const parts: string[] = [];
  let cursor = 0;
  for (const [idx, span] of spans.entries()) {
    parts.push(
      text.slice(cursor, span.start),
      render(text.slice(span.start, span.end), idx)
    );
    cursor = span.end;
  }
  parts.push(text.slice(cursor));
  return parts.join("");
};

/** Whether `text` contains any quote delimiter or atomic quoted span (ignoring contractions/possessives). */
const hasQuotedSpan = (text: string): boolean =>
  DOUBLE_OR_OPEN_QUOTE_RE.test(text) || findQuotedSpans(text).length > 0;

/** Replaces every atomic quoted span with a single space. */
const stripQuotedSpans = (text: string): string =>
  mapQuotedSpans(text, () => " ");

/** Masks quoted spans before clause splitting so multi-sentence quotations stay attached to their enclosing warning. */
const maskQuotedSpans = (
  evidence: string
): { masked: string; quotes: string[] } => {
  const quotes: string[] = [];
  const masked = mapQuotedSpans(evidence, (slice, idx) => {
    quotes.push(slice);
    return `\uE000${idx}\uE001`;
  });
  return { masked, quotes };
};

/** Restores masked quoted spans inside a split clause. */
const restoreQuotedSpans = (
  clause: string,
  quotes: readonly string[]
): string =>
  clause.replace(
    QUOTE_PLACEHOLDER_RE,
    (full: string, idx: string): string => quotes[Number(idx)] ?? full
  );

export { hasQuotedSpan, maskQuotedSpans, restoreQuotedSpans, stripQuotedSpans };
