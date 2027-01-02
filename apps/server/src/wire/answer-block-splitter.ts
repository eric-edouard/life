import { VISUAL_HTML_MAX_BYTES } from "./answer-block-constants";

/** A fenced block as written: its kind and the JSON between its fences. */
export interface FencedBlock {
  json: string;
  kind: string;
}

/** A blockquote's marks at a line's start ("> ", "> > "): a fence inside one is a fence too. */
const QUOTE = /^(?: {0,3}>\s?)*/;
/** A fence opening a `life:` block, its quote marks gone: up to 3 spaces, three or more backticks or tildes, then `life:<kind>` and anything after. */
const OPEN = /^ {0,3}(`{3,}|~{3,})\s*life:(\S*)/;
/** A line that may still become a fence's opening: empty, up to 3 spaces, or fence characters after them, quoted or not. */
const MAY_OPEN = /^(?: {0,3}>\s?)* {0,3}(?:[`~]|$)/;
/** A `life:` fence's marker anywhere in a line: never shown as words. */
const LIFE_FENCE = /(`{3,}|~{3,})\s*life:/;
/** Where a line's words may start a marker: from its first fence character on, they wait for the line's end. */
const FENCE_CHAR = /[`~]/;
/** Standalone pre-fence signal emitted before a `life:visual` fence so buffered-fence models trigger the loading canvas early. */
const VISUAL_LOADING_MARKER = "life:visual:loading";
const isVisualLoadingLine = (raw: string): boolean =>
  raw.replace(QUOTE, "").trim() === VISUAL_LOADING_MARKER;
const mayBeVisualLoadingLine = (raw: string): boolean => {
  const stripped = raw.replace(QUOTE, "").replace(/^[ \t]+/, "");
  if (stripped.length === 0) {
    return true;
  }
  if (VISUAL_LOADING_MARKER.startsWith(stripped)) {
    return true;
  }
  return (
    stripped.startsWith(VISUAL_LOADING_MARKER) &&
    /^[ \t\r]*$/.test(stripped.slice(VISUAL_LOADING_MARKER.length))
  );
};

/**
 * Incrementally extracts the decoded `"html"` string property from a streaming `life:visual` JSON object.
 * Tracks JSON nesting so only top-level `"html"` is read, buffers split escapes across chunks, and caps at
 * `VISUAL_HTML_MAX_BYTES`.
 */
function visualHtmlExtractor() {
  let cursor = 0;
  let depth = 0;
  let state:
    | "scan"
    | "key"
    | "after_key"
    | "expect_html"
    | "in_html"
    | "in_other_string"
    | "done" = "scan";
  let keyBuf = "";
  let keyEsc = false;
  let otherEsc = false;
  let htmlEsc = false;
  let unicodeBuf: string | null = null;
  let emittedBytes = 0;

  return (raw: string): string => {
    if (state === "done" || cursor >= raw.length) {
      return "";
    }
    let out = "";
    const emit = (ch: string) => {
      const bytes = Buffer.byteLength(ch, "utf8");
      if (emittedBytes + bytes > VISUAL_HTML_MAX_BYTES) {
        state = "done";
        return;
      }
      emittedBytes += bytes;
      out += ch;
    };
    while (cursor < raw.length && state !== "done") {
      const ch = raw[cursor] ?? "";
      cursor += 1;
      if (state === "in_html") {
        if (unicodeBuf !== null) {
          unicodeBuf += ch;
          if (unicodeBuf.length === 4) {
            if (/^[0-9a-fA-F]{4}$/.test(unicodeBuf)) {
              emit(String.fromCharCode(Number.parseInt(unicodeBuf, 16)));
            }
            unicodeBuf = null;
          }
          continue;
        }
        if (htmlEsc) {
          htmlEsc = false;
          switch (ch) {
            case '"':
            case "\\":
            case "/":
              emit(ch);
              break;
            case "b":
              emit("\b");
              break;
            case "f":
              emit("\f");
              break;
            case "n":
              emit("\n");
              break;
            case "r":
              emit("\r");
              break;
            case "t":
              emit("\t");
              break;
            case "u":
              unicodeBuf = "";
              break;
            default:
              emit(ch);
          }
          continue;
        }
        if (ch === "\\") {
          htmlEsc = true;
          continue;
        }
        if (ch === '"') {
          state = "done";
          break;
        }
        emit(ch);
        continue;
      }
      if (state === "in_other_string") {
        if (otherEsc) {
          otherEsc = false;
        } else if (ch === "\\") {
          otherEsc = true;
        } else if (ch === '"') {
          state = "scan";
        }
        continue;
      }
      if (state === "key") {
        if (keyEsc) {
          keyEsc = false;
          keyBuf += ch;
        } else if (ch === "\\") {
          keyEsc = true;
        } else if (ch === '"') {
          state = "after_key";
        } else {
          keyBuf += ch;
        }
        continue;
      }
      if (state === "after_key") {
        if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
          continue;
        }
        if (ch === ":") {
          state = keyBuf === "html" ? "expect_html" : "scan";
        } else {
          state = "scan";
        }
        continue;
      }
      if (state === "expect_html") {
        if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
          continue;
        }
        state = ch === '"' ? "in_html" : "done";
        continue;
      }
      // state === "scan"
      if (ch === "{") {
        depth += 1;
      } else if (ch === "}") {
        depth = Math.max(0, depth - 1);
      } else if (ch === '"') {
        if (depth === 1) {
          keyBuf = "";
          keyEsc = false;
          state = "key";
        } else {
          otherEsc = false;
          state = "in_other_string";
        }
      }
    }
    return out;
  };
}

/**
 * Splits a stream of Markdown into its words and its fenced blocks as they come: `words` hears the text outside a
 * `life:` fence (a line that may open one is held until it ends), `block` each fence once it closes. `end` flushes; a
 * fence never closed is handed to `block` with `isOpen` (a miss).
 */
export function blockSplitter(on: {
  block: (f: FencedBlock, isOpen?: true) => void;
  delta?: (kind: string, html: string) => void;
  opening?: (kind: string) => void;
  words: (text: string) => void;
}) {
  let line = "";
  let isLineStart = true;
  let pendingVisualLoading = false;
  let visualLoadingNotified = false;
  let closedVisualInChunk = false;
  let fence: {
    body: string[];
    close: RegExp;
    htmlExtractor?: (raw: string) => string;
    kind: string;
    notified: boolean;
  } | null = null;
  /** A line of words, unless it holds a `life:` fence's marker (a block never passes unchecked). */
  const words = (text: string) => {
    if (text && !LIFE_FENCE.test(text)) {
      on.words(text);
    }
  };
  const take = (whole: string) => {
    if (fence) {
      const unquoted = whole.replace(QUOTE, "");
      if (fence.close.test(unquoted)) {
        const closedKind = fence.kind;
        on.block({ json: fence.body.join("\n"), kind: closedKind });
        fence = null;
        if (closedKind === "visual") {
          pendingVisualLoading = false;
          visualLoadingNotified = false;
          closedVisualInChunk = true;
        }
      } else {
        fence.body.push(unquoted);
      }
      return;
    }
    if (isVisualLoadingLine(whole)) {
      pendingVisualLoading = true;
      return;
    }
    const open = OPEN.exec(whole.replace(QUOTE, ""));
    if (open) {
      const [, marks = "```", kind = ""] = open;
      // Closed by the same character, at least as many, alone on its line.
      const close = new RegExp(`^ {0,3}\\${marks[0]}{${marks.length},}\\s*$`);
      fence = {
        body: [],
        close,
        htmlExtractor:
          kind === "visual" && on.delta ? visualHtmlExtractor() : undefined,
        kind,
        notified: false,
      };
    } else {
      words(`${whole}\n`);
    }
  };
  const flushOpening = () => {
    // Fire `opening` only when a fence or pre-fence visual marker remains genuinely open after this chunk
    // (never for a buffered complete block, including one whose closing fence sits at EOF without a trailing newline).
    if (fence) {
      const trailing = line.replace(QUOTE, "");
      if (fence.close.test(trailing)) {
        return;
      }
      if (!fence.notified) {
        fence.notified = true;
        if (fence.kind !== "visual" || !visualLoadingNotified) {
          if (fence.kind === "visual") {
            visualLoadingNotified = true;
            pendingVisualLoading = false;
          }
          on.opening?.(fence.kind);
        }
      }
      if (fence.htmlExtractor) {
        const raw =
          fence.body.length > 0
            ? trailing
              ? `${fence.body.join("\n")}\n${trailing}`
              : fence.body.join("\n")
            : trailing;
        const delta = fence.htmlExtractor(raw);
        if (delta) {
          on.delta?.(fence.kind, delta);
        }
      }
      return;
    }
    if (
      pendingVisualLoading &&
      !visualLoadingNotified &&
      !closedVisualInChunk
    ) {
      visualLoadingNotified = true;
      pendingVisualLoading = false;
      on.opening?.("visual");
    }
  };
  return {
    end() {
      if (fence && line) {
        // The reply's last line, a closing fence with no newline after it, is still pending.
        take(line);
        line = "";
      }
      if (fence) {
        on.block({ json: fence.body.join("\n"), kind: fence.kind }, true);
      } else if (line && !isVisualLoadingLine(line)) {
        words(line);
      }
      line = "";
      fence = null;
      isLineStart = true;
      pendingVisualLoading = false;
      visualLoadingNotified = false;
      closedVisualInChunk = false;
    },
    push(chunk: string) {
      closedVisualInChunk = false;
      const parts = chunk.split("\n");
      const rest = parts.pop() ?? "";
      for (const part of parts) {
        if (fence || isLineStart) {
          take(line + part);
        } else {
          words(`${line}${part}\n`);
        }
        line = "";
        isLineStart = true;
      }
      const all = line + rest;
      if (
        fence ||
        (isLineStart && (MAY_OPEN.test(all) || mayBeVisualLoadingLine(all)))
      ) {
        line = all;
        flushOpening();
        return;
      }
      // Mid-line words stream up to a fence character; from it, the line waits for its end, so a marker split across
      // chunks is still seen whole.
      const at = all.search(FENCE_CHAR);
      words(at < 0 ? all : all.slice(0, at));
      line = at < 0 ? "" : all.slice(at);
      isLineStart = false;
      flushOpening();
    },
  };
}
