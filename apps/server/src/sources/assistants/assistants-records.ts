import { closeSync, fstatSync, openSync } from "node:fs";
import { basename } from "node:path";
import { StringDecoder } from "node:string_decoder";

import { readBytes } from "../../core/file-lines";
import { shapeKeysOf, shapeOf } from "../../core/shape-report";

// Only frame the outer array. JSON.parse still validates each complete conversation, including nested arrays.
// Numbered files were joined with flatMap: one conversation or an array per file.
const PART = /^conversations-\d+\.json$/;
const BLOCK = 65_536;
/** Far more than any conversation holds: past it, a record that never closes would fill the memory. */
const MOST_CHARS = 256 * 1024 ** 2;
const SPACE = /^[\t\n\r ]*$/u;
const invalid = (): never => {
  throw shapeOf("assistant-export");
};

const chunks = function* chunks(
  path: string,
  copy?: (bytes: Buffer) => void
): Generator<string> {
  const fd = openSync(path, "r");
  try {
    const { size } = fstatSync(fd);
    const decoder = new StringDecoder("utf8");
    for (let at = 0; at < size; at += BLOCK) {
      const bytes = readBytes(fd, at, Math.min(size, at + BLOCK));
      copy?.(bytes);
      yield decoder.write(bytes);
    }
    yield decoder.end();
  } finally {
    closeSync(fd);
  }
};

interface Frame {
  depth: number;
  escaped: boolean;
  /** Characters in `parts`. */
  held: number;
  parts: string[];
  quoted: boolean;
  state: State;
}

const advance = (frame: Frame, char: string): void => {
  if (frame.escaped) {
    frame.escaped = false;
  } else if (frame.quoted && char === "\\") {
    frame.escaped = true;
  } else if (char === '"') {
    frame.quoted = !frame.quoted;
  } else if (!frame.quoted) {
    if (char === "{") {
      frame.depth += 1;
    } else if (char === "}") {
      frame.depth -= 1;
    }
  }
};

type State = "part" | "start" | "first" | "next" | "separator" | "done";
const outside = (state: State, char: string): State => {
  if (SPACE.test(char)) {
    return state;
  }
  switch (char) {
    case "[":
      return state === "start" || state === "part" ? "first" : invalid();
    case ",":
      return state === "separator" ? "next" : invalid();
    case "]":
      return state === "first" || state === "separator" ? "done" : invalid();
    case "{":
      if (state === "part") {
        return "done";
      }
      return state === "first" || state === "next" ? "separator" : invalid();
    default:
      return invalid();
  }
};

const isRecordEnd = (frame: Frame, char: string): boolean => {
  if (frame.depth === 0) {
    frame.state = outside(frame.state, char);
    if (char !== "{") {
      return false;
    }
  }
  advance(frame, char);
  return frame.depth === 0;
};

const recordsIn = function* recordsIn(
  chunk: string,
  frame: Frame,
  most: number
): Generator {
  let start = 0;
  for (let i = 0; i < chunk.length; i += 1) {
    const char = chunk.charAt(i);
    if (isRecordEnd(frame, char)) {
      frame.parts.push(chunk.slice(start, i + 1));
      frame.held = 0;
      yield JSON.parse(frame.parts.splice(0).join(""));
    }
    start = frame.depth === 0 ? i + 1 : start;
  }
  if (frame.depth > 0) {
    frame.parts.push(chunk.slice(start));
    frame.held += chunk.length - start;
    if (frame.held > most) {
      invalid();
    }
  }
};

const objectKeysOf = (chunk: string): string[] => {
  try {
    return shapeKeysOf(JSON.parse(chunk));
  } catch {
    // A partial or malformed object is still the wrong root shape.
    return [];
  }
};

const readAssistantRecords = function* readAssistantRecords(
  path: string,
  copy?: (bytes: Buffer) => void,
  most = MOST_CHARS
): Generator {
  const frame: Frame = {
    depth: 0,
    escaped: false,
    held: 0,
    quoted: false,
    parts: [],
    state: PART.test(basename(path)) ? "part" : "start",
  };
  for (const chunk of chunks(path, copy)) {
    // Keep structural diagnostics for an unexpected object without collecting an unbounded invalid export.
    if (frame.state === "start" && chunk.trimStart().startsWith("{")) {
      throw shapeOf("assistant-export", { keys: objectKeysOf(chunk) });
    }
    yield* recordsIn(chunk, frame, most);
  }
  if (frame.state !== "done" || frame.depth !== 0) {
    invalid();
  }
};

export { PART, readAssistantRecords };
