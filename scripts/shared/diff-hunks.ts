// Shared pick-trailer parsing and `--unified=0` diff hunk splicing helpers used by both doors and gates.

export const PICK_TRAILER = "Picked-from-main";
/** Optional trailer when a pick is scoped to specific repo-relative file paths of the main commit. */
export const PICK_PATHS_TRAILER = "Picked-paths";
/** Optional trailer when a pick is scoped to specific 1-indexed `--unified=0` hunks of modified text files. */
export const PICK_HUNKS_TRAILER = "Picked-hunks";

export const INVALID_PICK_PATH = /^(?:\/)|(?:\/$)|(?:\/\/)|[,\r\n\t\0\\]/u;
export const POSITIVE_INT_TOKEN = /^[1-9][0-9]*$/u;
export const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u;
export const REGULAR_FILE_MODES = new Set(["100644", "100755"]);
export const NEWLINE_BYTE = 0x0a;
export const MAX_ASCII_CONTROL = 0x1f;
export const ASCII_DEL = 0x7f;
export const UTF_BOM = 0xfeff;

export const hasInvalidTrailerChar = (value: string): boolean => {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= MAX_ASCII_CONTROL || code === ASCII_DEL || code === UTF_BOM) {
      return true;
    }
  }
  return false;
};

export const stripAsciiSpaces = (value: string): string =>
  value.replaceAll(/^ +| +$/gu, "");

/** Pinned diff flags so hunk numbering is identical across TS/Python regardless of local `.gitconfig` or `.gitattributes`. */
export const HUNK_DIFF_ARGS = [
  "-c",
  "diff.algorithm=myers",
  "-c",
  "diff.interHunkContext=0",
  "-c",
  "diff.indentHeuristic=true",
  "-c",
  "diff.noprefix=false",
  "-c",
  "core.quotePath=false",
  "--literal-pathspecs",
  "diff",
  "--text",
  "--diff-algorithm=myers",
  "--inter-hunk-context=0",
  "--indent-heuristic",
  "--unified=0",
  "--no-ext-diff",
  "--no-textconv",
  "--no-renames",
  "--no-color",
  "--src-prefix=a/",
  "--dst-prefix=b/",
] as const;

export const compareUtf8 = (a: string, b: string): number =>
  Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));

export const isValidPickPath = (path: string): boolean =>
  path.length > 0 &&
  !INVALID_PICK_PATH.test(path) &&
  !path
    .split("/")
    .some((seg: string): boolean => seg === "" || seg === "." || seg === "..");

export const isValidHunkPickPath = (path: string): boolean =>
  isValidPickPath(path) && !path.includes("#");

export const canonicalPickPaths = (paths: string[]): string[] =>
  [...new Set(paths)].toSorted(compareUtf8);

export const canonicalPickHunks = (
  hunks: Record<string, number[]>
): [string, number[]][] =>
  Object.entries(hunks)
    .map(([path, nums]): [string, number[]] => [
      path,
      [...new Set(nums)].toSorted((a: number, b: number): number => a - b),
    ])
    .toSorted(([a], [b]): number => compareUtf8(a, b));

export const formatPickHunks = (hunks: [string, number[]][]): string =>
  hunks.map(([path, nums]): string => `${path}#${nums.join("+")}`).join(", ");

export const parsePickPaths = (
  rawTrailer: string
): string[] | false | undefined => {
  if (rawTrailer === "") {
    return undefined;
  }
  if (hasInvalidTrailerChar(rawTrailer)) {
    return false;
  }
  const prefix = `${PICK_PATHS_TRAILER.toLowerCase()}:`;
  if (!rawTrailer.toLowerCase().startsWith(prefix)) {
    return false;
  }
  const value = stripAsciiSpaces(rawTrailer.slice(prefix.length));
  if (value === "") {
    return false;
  }
  const paths = value.split(",").map(stripAsciiSpaces);
  if (
    paths.length === 0 ||
    paths.some((p: string): boolean => !isValidPickPath(p))
  ) {
    return false;
  }
  const canonical = canonicalPickPaths(paths);
  if (
    canonical.length !== paths.length ||
    canonical.some((p: string, i: number): boolean => p !== paths[i])
  ) {
    return false;
  }
  return paths;
};

export const parsePickHunks = (
  rawTrailer: string
): [string, number[]][] | false | undefined => {
  if (rawTrailer === "") {
    return undefined;
  }
  if (hasInvalidTrailerChar(rawTrailer)) {
    return false;
  }
  const prefix = `${PICK_HUNKS_TRAILER.toLowerCase()}:`;
  if (!rawTrailer.toLowerCase().startsWith(prefix)) {
    return false;
  }
  const value = stripAsciiSpaces(rawTrailer.slice(prefix.length));
  if (value === "") {
    return false;
  }
  const entries: [string, number[]][] = [];
  for (const part of value.split(",")) {
    const trimmed = stripAsciiSpaces(part);
    const hash = trimmed.lastIndexOf("#");
    if (hash <= 0 || hash === trimmed.length - 1) {
      return false;
    }
    const path = trimmed.slice(0, hash);
    if (!isValidHunkPickPath(path)) {
      return false;
    }
    const nums: number[] = [];
    for (const token of trimmed.slice(hash + 1).split("+")) {
      if (!POSITIVE_INT_TOKEN.test(token)) {
        return false;
      }
      const n = Number(token);
      if (
        !Number.isSafeInteger(n) ||
        (nums.length > 0 && n <= (nums.at(-1) ?? 0))
      ) {
        return false;
      }
      nums.push(n);
    }
    entries.push([path, nums]);
  }
  if (entries.length === 0) {
    return false;
  }
  const paths = entries.map(([p]): string => p);
  const canonicalPaths = canonicalPickPaths(paths);
  if (
    canonicalPaths.length !== paths.length ||
    canonicalPaths.some((p: string, i: number): boolean => p !== paths[i])
  ) {
    return false;
  }
  return entries;
};

/** Splits raw bytes on `\n` (0x0a) only, matching Git's line definition (preserving `\r\n`, bare `\r`, and missing final LF). */
export const splitLinesKeepEnds = (buf: Buffer): Buffer[] => {
  const lines: Buffer[] = [];
  let pos = 0;
  while (pos < buf.length) {
    const nl = buf.indexOf(NEWLINE_BYTE, pos);
    if (nl === -1) {
      lines.push(buf.subarray(pos));
      break;
    }
    lines.push(buf.subarray(pos, nl + 1));
    pos = nl + 1;
  }
  return lines;
};

export interface DiffHunk {
  newCount: number;
  newStart: number;
  oldCount: number;
  oldStart: number;
}

export const parseDiffHunks = (diffBuf: Buffer): DiffHunk[] | undefined => {
  const lines = splitLinesKeepEnds(diffBuf).map((line: Buffer): string =>
    line.toString("latin1")
  );
  let sawMinus = false;
  let sawPlus = false;
  const hunks: DiffHunk[] = [];
  for (const line of lines) {
    if (!sawPlus) {
      if (line.startsWith("--- a/")) {
        sawMinus = true;
      } else if (sawMinus && line.startsWith("+++ b/")) {
        sawPlus = true;
      }
      continue;
    }
    const match = HUNK_HEADER.exec(line);
    if (match === null) {
      continue;
    }
    hunks.push({
      newCount: match[4] === undefined ? 1 : Number(match[4]),
      newStart: Number(match[3]),
      oldCount: match[2] === undefined ? 1 : Number(match[2]),
      oldStart: Number(match[1]),
    });
  }
  return sawPlus && hunks.length > 0 ? hunks : undefined;
};

/** Splices exact 1-indexed `--unified=0` hunks from `fixBuf` into `parentBuf` with zero line-shift ambiguity. */
export const spliceSelectedHunks = (
  parentBuf: Buffer,
  fixBuf: Buffer,
  diffBuf: Buffer,
  selected: number[]
): Buffer | undefined => {
  if (parentBuf.includes(0) || fixBuf.includes(0) || selected.length === 0) {
    return undefined;
  }
  const hunks = parseDiffHunks(diffBuf);
  if (hunks === undefined) {
    return undefined;
  }
  const parentLines = splitLinesKeepEnds(parentBuf);
  const fixLines = splitLinesKeepEnds(fixBuf);
  const out: Buffer[] = [];
  let cursor = 0;
  let prevIdx = 0;
  for (const idx of selected) {
    if (!Number.isSafeInteger(idx) || idx <= prevIdx || idx > hunks.length) {
      return undefined;
    }
    prevIdx = idx;
    const hunk = hunks[idx - 1];
    if (hunk === undefined) {
      return undefined;
    }
    const oldFrom = hunk.oldCount === 0 ? hunk.oldStart : hunk.oldStart - 1;
    const oldTo = oldFrom + hunk.oldCount;
    const newFrom = hunk.newCount === 0 ? hunk.newStart : hunk.newStart - 1;
    const newTo = newFrom + hunk.newCount;
    if (
      oldFrom < cursor ||
      oldTo > parentLines.length ||
      newFrom < 0 ||
      newTo > fixLines.length
    ) {
      return undefined;
    }
    for (let i = cursor; i < oldFrom; i += 1) {
      const line = parentLines[i];
      if (line !== undefined) {
        out.push(line);
      }
    }
    for (let i = newFrom; i < newTo; i += 1) {
      const line = fixLines[i];
      if (line !== undefined) {
        out.push(line);
      }
    }
    cursor = oldTo;
  }
  for (let i = cursor; i < parentLines.length; i += 1) {
    const line = parentLines[i];
    if (line !== undefined) {
      out.push(line);
    }
  }
  return Buffer.concat(out);
};
